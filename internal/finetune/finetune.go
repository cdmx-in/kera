// Package finetune is Admin > Fine-tuning: a small model is trained (LoRA) on the kept examples of a finished
// distillation job. The training runs in a container the admin starts with one pasted command on any GPU machine; it
// pulls its job from Kera with a per-job token, streams metrics and uploads the result in chunks. Kera registers the
// result in Ollama as a hidden model, evaluates it on the test questions of an eval set inside an assistant, and an
// admin deploys it. Admin-only, except the trainer's own routes, which take the per-job token. docs/finetuning.md
// describes it.
//
// Four guards are requirements, not options: questions that equal a held-out eval question never leave Kera (the
// distillation guard, run again when the job is made and when the trainer fetches the data); private data goes to a
// remote machine only with a typed confirmation, which is audited; nothing is visible to anyone before the evaluation
// and an admin's click (the model row is written hidden before Ollama creates the model); and the trainer's token is
// stored as a hash, expires, and is never logged or audited.
package finetune

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/app"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/engine"
	"github.com/cdmx-in/kera/internal/evals"
	"github.com/cdmx-in/kera/internal/models"
	"github.com/cdmx-in/kera/internal/version"
)

func init() { app.Register("finetune", Mount) }

const (
	minExamples = 200 // below this the wizard warns
	chunkBytes  = 32 << 20
	maxAdapter  = 2 << 30  // bytes of an adapter archive
	maxGGUF     = 20 << 30 // bytes of a merged, quantised model
	maxName     = 200
	// OverridePhrase is what an admin types to send private data to a remote trainer.
	OverridePhrase = "I understand this private data will leave this server"
)

// Models is what a job needs from the chat engine.
type Models interface {
	// Local says whether a chat model runs on this install's own hardware; an error when it is not a usable chat model.
	Local(ctx context.Context, u *auth.User, model string) (bool, error)
	// TaskModelID is the model background tasks use for chats of model (the default judge of its eval runs).
	TaskModelID(ctx context.Context, u *auth.User, model string) (string, error)
}

type engineModels struct{ *engine.Engine }

func (e engineModels) Local(ctx context.Context, u *auth.User, model string) (bool, error) {
	m, err := e.Models.Resolve(ctx, u, model)
	if err != nil {
		return false, err
	}
	if m.Kind != "" {
		return false, errors.New("not a chat model")
	}
	return m.Local, nil
}

// Evaluator is the evals service as far as a fine-tune uses it.
type Evaluator interface {
	StartRun(ctx context.Context, u *auth.User, in evals.RunSpec) (string, error)
	Run(ctx context.Context, id string) (evals.RunRow, error)
	Set(ctx context.Context, id string) (evals.SetRow, error)
	Cancel(ctx context.Context, id string) error
}

// Deps is what a Service is built from; Mount fills it from the app, tests with fakes.
type Deps struct {
	DB         *pgxpool.Pool
	DataDir    string
	KeraURL    string // what a remote trainer connects to
	Models     func() (Models, error)
	Evals      Evaluator
	LoadUser   func(ctx context.Context, id string) (*auth.User, error)
	Conn       func(ctx context.Context) (models.Connection, error) // the Ollama connection
	HTTP       *http.Client                                         // for Ollama; nil = the default client
	Invalidate func()                                               // drop the model registry's discovery cache
	Setting    func(ctx context.Context, key string) string
	// CanPull says why Ollama's base model cannot be downloaded when it is missing from this install; nil assumes it can.
	CanPull func(ctx context.Context, base string) error
}

// Service is the fine-tuning API.
type Service struct {
	Deps
	image string

	// knobs the tests turn
	now         func() time.Time
	poll        time.Duration // how often a running evaluation is looked at
	freeSpace   func(dir string) (uint64, error)
	reserve     uint64 // free disk that must remain after a chunk
	chunkBytes  int64
	maxAdapter  int64
	maxGGUF     int64
	afterHash   func()        // tests: called when the whole-file hash is done
	verifyDelay time.Duration // tests: the verification waits this long before it starts
	copyChunk   func(dst io.Writer, src io.Reader) (int64, error)

	base context.Context
	wg   sync.WaitGroup
	mu   sync.Mutex
	// cancels stops the registering and evaluating of a job; lastEvent throttles a trainer's events
	cancels   map[string]context.CancelFunc
	lastEvent map[string]lastEvent
	verifying map[string]*verification
}

type lastEvent struct {
	at    time.Time
	phase string
}

var releaseTag = regexp.MustCompile(`^v\d+\.\d+\.\d+$`)

// trainerImage is the image of the running version; a build between releases has no image of its own, so it uses latest.
func trainerImage(v string) string {
	if releaseTag.MatchString(v) {
		return "ghcr.io/cdmx-in/kera-trainer:" + v
	}
	return "ghcr.io/cdmx-in/kera-trainer:latest"
}

// New builds the service. Jobs a restart interrupted are marked failed (a waiting one is still valid, and so is a ready one).
func New(ctx context.Context, d Deps) (*Service, error) {
	s := &Service{Deps: d, image: trainerImage(version.Version), now: time.Now, poll: 2 * time.Second, freeSpace: freeSpace, reserve: 256 << 20,
		copyChunk: io.Copy, chunkBytes: chunkBytes, maxAdapter: maxAdapter, maxGGUF: maxGGUF, base: ctx, cancels: map[string]context.CancelFunc{}, lastEvent: map[string]lastEvent{}, verifying: map[string]*verification{}}
	if s.HTTP == nil {
		s.HTTP = &http.Client{}
	}
	if err := s.sweep(ctx); err != nil {
		return nil, err
	}
	return s, nil
}

const restartMsg = "The server restarted while this fine-tune was in progress. Start a new one: the examples are kept in the distillation job."

// sweep marks the jobs a restart interrupted and removes their staged files.
func (s *Service) sweep(ctx context.Context) error {
	rows, err := s.DB.Query(ctx, `UPDATE finetune_job SET status = 'failed', error = $1, finished_at = now(), updated_at = now()
		WHERE status IN ('training', 'uploading', 'registering', 'evaluating') RETURNING id`, restartMsg)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		s.removeStaged(id)
	}
	return rows.Err()
}

// Mount registers the routes.
func Mount(a *app.App) error {
	ev := evals.For(a) // mounted before us: Go initialises the packages we import first
	if ev == nil {
		return errors.New("finetune: evals is not mounted")
	}
	reg := models.For(a)
	ctx, stop := context.WithCancel(context.Background())
	var s *Service
	// shutdown hooks run while the database is still open: stop the work and let it write its final state
	a.Server.OnShutdown(func() {
		stop()
		if s != nil {
			s.wait(10 * time.Second)
		}
	})
	s, err := New(ctx, Deps{
		DB: a.DB, DataDir: a.Env.DataDir, KeraURL: a.Env.PublicURL, Evals: ev, HTTP: reg.HTTP, Invalidate: func() { reg.Invalidate() },
		Models: func() (Models, error) {
			if e := engine.For(a); e != nil {
				return engineModels{e}, nil
			}
			return nil, errors.New("the chat engine is not available")
		},
		LoadUser: a.Auth.LoadUser,
		Conn:     func(ctx context.Context) (models.Connection, error) { return ollamaConnection(ctx, reg) },
		CanPull:  canPullFromLibrary,
		Setting: func(ctx context.Context, key string) string {
			var v string
			_ = a.Settings.Get(ctx, key, &v)
			return v
		},
	})
	if err != nil {
		stop()
		return err
	}
	s.routes(a.Server, a.Auth.Admin)
	return nil
}

// wait blocks until the background work has returned, or d has passed.
func (s *Service) wait(d time.Duration) {
	done := make(chan struct{})
	go func() { s.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(d):
		slog.Warn("finetune: work was still running at shutdown; the restart sweep will mark it failed")
	}
}

// ollamaConnection is the connection fine-tuned models are registered on: the one called "ollama" when it is enabled,
// else the first enabled Ollama connection.
func ollamaConnection(ctx context.Context, reg *models.Registry) (models.Connection, error) {
	conns, err := reg.Connections(ctx)
	if err != nil {
		return models.Connection{}, err
	}
	var found *models.Connection
	for i, c := range conns {
		if c.Kind != "ollama" || !c.Enabled || c.KeyError != "" {
			continue
		}
		if c.ID == "ollama" {
			return c, nil
		}
		if found == nil {
			found = &conns[i]
		}
	}
	if found == nil {
		return models.Connection{}, api.Errf(http.StatusBadRequest, "no_ollama", "no Ollama connection is set up: a fine-tuned model is registered in Ollama")
	}
	return *found, nil
}

// routes registers the handlers: the admin ones through admin, the trainer's through the token check.
func (s *Service) routes(h interface {
	Handle(pattern string, handler http.Handler)
}, admin func(http.Handler) http.Handler) {
	for pattern, f := range map[string]func(*http.Request) (int, any, error){
		"GET /api/v1/finetune/new":                 s.newJob,
		"GET /api/v1/finetune/jobs":                s.list,
		"POST /api/v1/finetune/jobs":               s.createJob,
		"GET /api/v1/finetune/jobs/{id}":           s.get,
		"POST /api/v1/finetune/jobs/{id}/token":    s.rotateToken,
		"POST /api/v1/finetune/jobs/{id}/cancel":   s.cancelJob,
		"DELETE /api/v1/finetune/jobs/{id}":        s.deleteJob,
		"GET /api/v1/finetune/jobs/{id}/events":    s.events,
		"POST /api/v1/finetune/jobs/{id}/deploy":   s.deployJob,
		"POST /api/v1/finetune/jobs/{id}/evaluate": s.evaluateJob,
	} {
		h.Handle(pattern, admin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			status, out, err := f(r)
			if err != nil {
				api.Fail(w, r, err)
				return
			}
			api.JSON(w, status, out)
		})))
	}
	const t = "/api/v1/trainer/jobs/{id}"
	for pattern, f := range map[string]trainerHandler{
		"GET " + t + "/spec":             s.trainerSpec,
		"GET " + t + "/dataset":          s.trainerDataset,
		"POST " + t + "/events":          s.trainerEvents,
		"PUT " + t + "/artifact/{index}": s.trainerChunk,
		"POST " + t + "/fail":            s.trainerFail,
	} {
		h.Handle(pattern, s.trainerAuth(f, false))
	}
	// a retry of complete after the answer was lost finds the job already further on, and must still be told ok
	h.Handle("POST "+t+"/artifact/complete", s.trainerAuth(s.trainerComplete, true))
}

// pullCache remembers what canPull said about a base model for ttl, an answer and a failure alike: the wizard asks on every
// load, and the public library should not be asked each time.
type pullCache struct {
	mu    sync.Mutex
	ttl   time.Duration
	now   func() time.Time
	check func(ctx context.Context, base string) error
	seen  map[string]pullAnswer
}

type pullAnswer struct {
	err error
	at  time.Time
}

func (c *pullCache) can(ctx context.Context, base string) error {
	c.mu.Lock()
	a, ok := c.seen[base]
	c.mu.Unlock()
	if ok && c.now().Sub(a.at) < c.ttl {
		return a.err
	}
	err := c.check(ctx, base)
	c.mu.Lock()
	c.seen[base] = pullAnswer{err, c.now()}
	c.mu.Unlock()
	return err
}

var libraryCache = &pullCache{ttl: 10 * time.Minute, now: time.Now, check: askLibrary, seen: map[string]pullAnswer{}}

func canPullFromLibrary(ctx context.Context, base string) error { return libraryCache.can(ctx, base) }

// askLibrary asks the public Ollama library whether it has the model.
// ponytail: this asks from Kera's network, and Ollama may reach the library when Kera cannot (or the other way round); it
// is a guard against the common failure, an offline install, not a promise. Upgrade path: a setting that names the library.
func askLibrary(ctx context.Context, base string) error {
	name, tag, _ := strings.Cut(base, ":")
	if tag == "" {
		tag = "latest"
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, "https://registry.ollama.ai/v2/library/"+name+"/manifests/"+tag, nil)
	if err != nil {
		return err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("the library answered %d", resp.StatusCode)
	}
	return nil
}
