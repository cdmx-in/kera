// Package distill is Admin > Distillation: a teacher model (any model or assistant) answers a list of questions, a
// judge grades the answers that have a reference, a person keeps or drops each one, and the kept ones are exported
// as chat JSONL to train a smaller model on. Admin-only; docs/distillation.md describes it.
//
// Three guards are requirements, not options: questions that equal a held-out eval question never enter a job
// (guard.go); a private job only ever sends its questions to local models (locality.go); and question rows are
// stored first, so a failure or restart keeps every answer paid for (runner.go).
package distill

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/app"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/engine"
)

func init() { app.Register("distill", Mount) }

// Models is what a job needs from the chat engine.
type Models interface {
	Ask(ctx context.Context, u *auth.User, model, prompt string, o engine.AskOptions) (engine.AskResult, error)
	Complete(ctx context.Context, u *auth.User, model, system, user string) (string, engine.Usage, error)
	// Local says whether a chat model runs on this install's own hardware; an error when it is not a usable chat model.
	Local(ctx context.Context, u *auth.User, model string) (bool, error)
}

// engineModels is the chat engine as Models.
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

// Service is the distillation API.
type Service struct {
	st           *Store
	run          *Runner
	defaultJudge func(context.Context) string // the judge the wizard suggests; nil = none
}

// New builds the service and starts its runner, which works until ctx ends. Jobs a restart left queued or running
// are marked failed, with their answers kept.
func New(ctx context.Context, db *pgxpool.Pool, models func() (Models, error)) (*Service, error) {
	st := &Store{db: db}
	if err := st.failUnfinished(ctx); err != nil {
		return nil, err
	}
	s := &Service{st: st, run: newRunner(st, models)}
	go s.run.Loop(ctx)
	return s, nil
}

// Mount registers the admin-only routes and starts the runner.
func Mount(a *app.App) error {
	ctx, stop := context.WithCancel(context.Background())
	var s *Service
	// shutdown hooks run while the database is still open: stop the runner and let it write its job's final status
	a.Server.OnShutdown(func() {
		stop()
		if s != nil {
			s.run.wait(10 * time.Second)
		}
	})
	s, err := New(ctx, a.DB, func() (Models, error) {
		if e := engine.For(a); e != nil {
			return engineModels{e}, nil
		}
		return nil, errors.New("the chat engine is not available")
	})
	if err != nil {
		return err
	}
	s.defaultJudge = func(ctx context.Context) string {
		var id string
		_ = a.Settings.Get(ctx, "tasks.model_local", &id)
		return id
	}
	s.routes(a.Server, a.Auth.Admin)
	return nil
}

// routes registers the handlers; every one goes through admin.
func (s *Service) routes(h interface {
	Handle(pattern string, handler http.Handler)
}, admin func(http.Handler) http.Handler) {
	for pattern, f := range map[string]func(*http.Request) (int, any, error){
		"GET /api/v1/distill/new":                s.newJob,
		"GET /api/v1/distill/jobs":               s.listJobs,
		"POST /api/v1/distill/jobs":              s.createJob,
		"GET /api/v1/distill/jobs/{id}":          s.getJob,
		"DELETE /api/v1/distill/jobs/{id}":       s.deleteJob,
		"POST /api/v1/distill/jobs/{id}/start":   s.startJob,
		"POST /api/v1/distill/jobs/{id}/cancel":  s.cancelJob,
		"POST /api/v1/distill/jobs/{id}/finish":  s.finishJob,
		"GET /api/v1/distill/jobs/{id}/examples": s.listExamples,
		"PATCH /api/v1/distill/examples/{id}":    s.patchExample,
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
	h.Handle("GET /api/v1/distill/jobs/{id}/export", admin(http.HandlerFunc(s.exportJob)))
}
