package finetune

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cdmx-in/kera/internal/audit"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/engine"
	"github.com/cdmx-in/kera/internal/evals"
	"github.com/cdmx-in/kera/internal/models"
	"github.com/cdmx-in/kera/internal/testdb"
)

// fakeModels is the chat engine as a fine-tune sees it: which models are local, and the task model.
type fakeModels struct {
	local map[string]bool // unknown ids are not models
	task  string
}

func (f *fakeModels) Local(_ context.Context, _ *auth.User, model string) (bool, error) {
	l, ok := f.local[model]
	if !ok {
		return false, errors.New("model not found")
	}
	return l, nil
}

func (f *fakeModels) TaskModelID(context.Context, *auth.User, string) (string, error) {
	return f.task, nil
}

// evalFake is the chat engine as the evals runner sees it. In mode "better" the tuned model answers well and the
// assistant as it is answers badly; "worse" is the other way round; "same" has both answer well.
type evalFake struct {
	mu       sync.Mutex
	mode     string
	variants []models.Variant // one per answer asked with a variant
	plain    int              // answers asked without one
	block    chan struct{}    // when set, an answer waits for it or its context
	failAsk  bool             // every answer is an error
}

func (f *evalFake) Ask(ctx context.Context, _ *auth.User, _, prompt string, o engine.AskOptions) (engine.AskResult, error) {
	f.mu.Lock()
	block := f.block
	f.mu.Unlock()
	if block != nil {
		select {
		case <-block:
		case <-ctx.Done():
			return engine.AskResult{Text: "partial", Error: "cancelled by the user"}, nil
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.failAsk {
		return engine.AskResult{}, errors.New("the model server is down")
	}
	tuned := o.Variant != nil
	if tuned {
		f.variants = append(f.variants, *o.Variant)
	} else {
		f.plain++
	}
	good := f.mode == "same" || (f.mode == "better") == tuned
	text := "BAD " + prompt
	if good {
		text = "GOOD ok " + prompt
	}
	return engine.AskResult{Text: text, Usage: engine.Usage{PromptTokens: 10, CompletionTokens: 5}}, nil
}

func (f *evalFake) Complete(_ context.Context, _ *auth.User, _, _, user string) (string, engine.Usage, error) {
	score := 1
	switch {
	case strings.Contains(user, "Candidate answer: GOOD"):
		score = 2
	case strings.Contains(user, "Candidate answer: BAD"):
		score = 0
	}
	b, _ := json.Marshal(map[string]any{"score": score, "invented": false, "note": "x"})
	return string(b), engine.Usage{PromptTokens: 3, CompletionTokens: 1}, nil
}

func (f *evalFake) TaskModelID(context.Context, *auth.User, string) (string, error) {
	return "judge-local", nil
}

// fakeOllama is an Ollama server that remembers what it was asked.
type fakeOllama struct {
	t      *testing.T
	srv    *httptest.Server
	pool   *pgxpool.Pool
	mu     sync.Mutex
	models []string
	log    []string // "pull:<model>", "blob", "create:<name>", in order
	blobs  map[string][]byte
	create map[string]any // the last real create body
	// hiddenAtCreate is what the model row of the model being created looked like when the create arrived
	hiddenAtCreate string
	adapters       bool   // whether /api/create takes adapters
	failCreate     string // an error for /api/create to answer with
	pulls          int
	dropCreate     bool // /api/create closes the connection without an answer
	broken         bool // /api/tags and /api/delete answer 500
	failPull       bool // /api/pull answers with an error
	createThenDrop bool // /api/create makes the model, then closes the connection without an answer
	breakOnCreate  bool // once /api/create has been asked, the server is broken
}

func newFakeOllama(t *testing.T, pool *pgxpool.Pool, have ...string) *fakeOllama {
	f := &fakeOllama{t: t, pool: pool, models: have, blobs: map[string][]byte{}}
	f.srv = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeOllama) has(name string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, m := range f.models {
		if m == name || m == name+":latest" {
			return true
		}
	}
	return false
}

func (f *fakeOllama) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	line := func(v any) { b, _ := json.Marshal(v); _, _ = w.Write(append(b, '\n')) }
	switch {
	case (r.URL.Path == "/api/tags" || r.URL.Path == "/api/delete") && f.broken:
		http.Error(w, "down", http.StatusInternalServerError)
	case r.URL.Path == "/api/tags":
		var ms []map[string]string
		for _, m := range f.models {
			ms = append(ms, map[string]string{"name": m, "model": m})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"models": ms})
	case r.URL.Path == "/api/show":
		_ = json.NewEncoder(w).Encode(map[string]any{"template": "TEMPLATE {{ .Prompt }}", "system": "SYSTEM", "parameters": "temperature 0.5\nstop \"<end>\""})
	case r.URL.Path == "/api/pull":
		var in map[string]any
		_ = json.NewDecoder(r.Body).Decode(&in)
		name, _ := in["model"].(string)
		f.log = append(f.log, "pull:"+name)
		if f.failPull {
			line(map[string]any{"error": "pull model manifest: file does not exist"})
			return
		}
		f.pulls++
		f.models = append(f.models, name)
		line(map[string]any{"status": "pulling x", "completed": 1, "total": 2})
		line(map[string]any{"status": "success"})
	case strings.HasPrefix(r.URL.Path, "/api/blobs/"):
		digest := strings.TrimPrefix(r.URL.Path, "/api/blobs/")
		if r.Method == http.MethodHead {
			if _, ok := f.blobs[digest]; !ok {
				w.WriteHeader(http.StatusNotFound)
			}
			return
		}
		b, _ := io.ReadAll(r.Body)
		sum := sha256.Sum256(b)
		if "sha256:"+hex.EncodeToString(sum[:]) != digest {
			http.Error(w, `{"error":"digest mismatch"}`, http.StatusBadRequest)
			return
		}
		f.blobs[digest] = b
		f.log = append(f.log, "blob")
		w.WriteHeader(http.StatusCreated)
	case r.URL.Path == "/api/create":
		var in map[string]any
		_ = json.NewDecoder(r.Body).Decode(&in)
		name, _ := in["model"].(string)
		if _, has := in["adapters"]; has && !f.adapters {
			http.Error(w, `{"error":"LoRA adapters are no longer supported"}`, http.StatusBadRequest)
			return
		}
		if name == "kera-probe-never-created" {
			http.Error(w, `{"error":"pull model manifest: file does not exist"}`, http.StatusNotFound)
			return
		}
		var hidden *bool
		err := f.pool.QueryRow(context.Background(), `SELECT hidden FROM model WHERE id = $1`, name+":latest").Scan(&hidden)
		f.hiddenAtCreate = "missing"
		if err == nil && hidden != nil {
			f.hiddenAtCreate = strconv.FormatBool(*hidden)
		}
		f.log = append(f.log, "create:"+name)
		f.create = in
		if f.breakOnCreate {
			f.broken = true
		}
		if f.createThenDrop {
			f.models = append(f.models, name+":latest")
		}
		if f.dropCreate || f.createThenDrop {
			if hj, ok := w.(http.Hijacker); ok {
				c, _, _ := hj.Hijack()
				_ = c.Close()
			}
			return
		}
		if f.failCreate != "" {
			line(map[string]any{"error": f.failCreate})
			return
		}
		f.models = append(f.models, name+":latest")
		line(map[string]any{"status": "creating new layer"})
		line(map[string]any{"status": "success"})
	case r.URL.Path == "/api/delete":
		var in map[string]any
		_ = json.NewDecoder(r.Body).Decode(&in)
		name, _ := in["model"].(string)
		f.log = append(f.log, "delete:"+name)
		keep := f.models[:0]
		for _, m := range f.models {
			if m != name && m != name+":latest" {
				keep = append(keep, m)
			}
		}
		f.models = keep
	default:
		f.t.Errorf("unexpected Ollama call %s %s", r.Method, r.URL.Path)
		http.NotFound(w, r)
	}
}

type rig struct {
	t      *testing.T
	pool   *pgxpool.Pool
	s      *Service
	mux    *http.ServeMux
	fm     *fakeModels
	ef     *evalFake
	ol     *fakeOllama
	u      *auth.User
	now    time.Time
	nowMu  sync.Mutex
	evCtx  context.CancelFunc
	invals int
	prefix string // the prefix of the Ollama connection
}

func (g *rig) clock() time.Time {
	g.nowMu.Lock()
	defer g.nowMu.Unlock()
	return g.now
}

func (g *rig) advance(d time.Duration) {
	g.nowMu.Lock()
	g.now = g.now.Add(d)
	g.nowMu.Unlock()
}

// newRig is a service on a test database with a fake chat engine, a fake Ollama and a real evals runner. The data is a
// finished distillation job d1 (public, 10 train and 2 val examples kept), an eval set es1 (2 dev and 6 test
// questions) and an assistant "assist".
func newRig(t *testing.T) *rig {
	t.Helper()
	pool := testdb.New(t)
	ctx, cancel := context.WithCancel(context.Background())
	g := &rig{t: t, pool: pool, now: time.Now(), evCtx: cancel,
		fm: &fakeModels{local: map[string]bool{"assist": true, "judge-local": true, "judge-cloud": false, "cloud-assist": false}, task: "judge-cloud"},
		ef: &evalFake{mode: "better"}, u: &auth.User{ID: "admin1", Email: "admin@example.com", Role: "admin"}}
	g.ol = newFakeOllama(t, pool)
	g.sql(`INSERT INTO "user" (id, name, email, role) VALUES ('admin1', 'Admin', 'admin@example.com', 'admin')`)
	ev, err := evals.New(ctx, pool, func() (evals.Models, error) { return g.ef, nil })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(cancel)
	s, err := New(ctx, Deps{DB: pool, DataDir: t.TempDir(), KeraURL: "https://kera.example.com", Evals: ev,
		Models:   func() (Models, error) { return g.fm, nil },
		LoadUser: func(context.Context, string) (*auth.User, error) { return g.u, nil },
		Conn: func(context.Context) (models.Connection, error) {
			return models.Connection{ID: "ollama", Kind: "ollama", BaseURL: g.ol.srv.URL, Enabled: true, Implicit: true, Prefix: g.prefix}, nil
		},
		Invalidate: func() { g.invals++ },
		Setting: func(_ context.Context, key string) string {
			if key == "tasks.model_local" {
				return "judge-local"
			}
			return ""
		}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cancel(); s.wait(5 * time.Second) })
	s.now, s.poll, s.chunkBytes = g.clock, 10*time.Millisecond, 1024
	s.freeSpace = func(string) (uint64, error) { return 1 << 40, nil }
	g.s = s
	g.mux = http.NewServeMux()
	s.routes(g.mux, func(h http.Handler) http.Handler { return h })

	g.sql(`INSERT INTO model (id, base_model_id, name, system_prompt, params) VALUES ('assist', 'basellm', 'Assistant', 'be nice', '{"reasoning_effort":"low"}')`)
	g.distill("d1", "public", 10, 2)
	var cases []map[string]any
	for i, split := range []string{"dev", "dev", "test", "test", "test", "test", "test", "test"} {
		cases = append(cases, map[string]any{"id": "c" + strconv.Itoa(i), "q": "held question " + strconv.Itoa(i), "ref": "reference", "facts": [][]string{{"ok"}}, "answerable": true, "split": split})
	}
	b, _ := json.Marshal(cases)
	g.sql(`INSERT INTO eval_set (id, name, cases) VALUES ('es1', 'Set one', $1)`, b)
	return g
}

// distill stores a finished distillation job with train + val kept examples (and a dropped one, and a kept one with no answer).
func (g *rig) distill(id, locality string, train, val int) {
	g.t.Helper()
	g.sql(`INSERT INTO distill_job (id, name, status, source, locality, settings) VALUES ($1, $2, 'done', 'paste', $3, '{}')`, id, "Dataset "+id, locality)
	pos := 0
	add := func(n int, split string) {
		for i := range n {
			g.sql(`INSERT INTO distill_example (id, job_id, position, question, answer, status, split) VALUES ($1, $2, $3, $4, $5, 'kept', $6)`,
				id+"-"+split+strconv.Itoa(i), id, pos, "SECRET-QUESTION "+id+" "+split+" "+strconv.Itoa(i), "SECRET-ANSWER "+strconv.Itoa(i), split)
			pos++
		}
	}
	add(train, "train")
	add(val, "val")
	g.sql(`INSERT INTO distill_example (id, job_id, position, question, answer, status, split) VALUES ($1, $2, $3, 'dropped question', 'a', 'dropped', '')`, id+"-drop", id, pos)
	g.sql(`INSERT INTO distill_example (id, job_id, position, question, answer, status, split) VALUES ($1, $2, $3, 'unanswered question', '', 'kept', 'train')`, id+"-noans", id, pos+1)
}

func (g *rig) sql(q string, args ...any) {
	g.t.Helper()
	if _, err := g.pool.Exec(context.Background(), q, args...); err != nil {
		g.t.Fatalf("%s: %v", q, err)
	}
}

func (g *rig) count(q string, args ...any) (n int) {
	g.t.Helper()
	if err := g.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		g.t.Fatal(err)
	}
	return n
}

func (g *rig) str(q string, args ...any) (v string) {
	g.t.Helper()
	if err := g.pool.QueryRow(context.Background(), q, args...).Scan(&v); err != nil {
		g.t.Fatal(err)
	}
	return v
}

func (g *rig) ctx() context.Context {
	return audit.With(auth.WithUser(context.Background(), g.u), g.pool, audit.KindSystem, "test")
}

// do is an admin call.
func (g *rig) do(method, path, body string) (int, []byte) {
	g.t.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body)).WithContext(g.ctx())
	w := httptest.NewRecorder()
	g.mux.ServeHTTP(w, r)
	return w.Code, w.Body.Bytes()
}

func (g *rig) ok(method, path, body string, into any) {
	g.t.Helper()
	code, b := g.do(method, path, body)
	if code/100 != 2 {
		g.t.Fatalf("%s %s: %d %s", method, path, code, b)
	}
	if into != nil {
		if err := json.Unmarshal(b, into); err != nil {
			g.t.Fatalf("%s %s: %v: %s", method, path, err, b)
		}
	}
}

type created struct {
	Job
	Token   string `json:"token"`
	Command string `json:"command"`
}

// body is a create request; fields are overridden by key.
func body(over map[string]any) string {
	m := map[string]any{"name": "My tune", "distill_job_id": "d1", "student": "qwen2.5-1.5b", "preset": "quick", "where": "remote", "assistant_id": "assist", "eval_set_id": "es1"}
	for k, v := range over {
		m[k] = v
	}
	b, _ := json.Marshal(m)
	return string(b)
}

func (g *rig) create(over map[string]any) created {
	g.t.Helper()
	var c created
	g.ok("POST", "/api/v1/finetune/jobs", body(over), &c)
	return c
}

// refused expects a 400 that names field.
func (g *rig) refused(over map[string]any, field string) {
	g.t.Helper()
	code, b := g.do("POST", "/api/v1/finetune/jobs", body(over))
	if code != http.StatusBadRequest || !strings.Contains(string(b), `"field":"`+field+`"`) {
		g.t.Fatalf("want 400 on %s, got %d %s", field, code, b)
	}
}

func (g *rig) get(id string) Job {
	g.t.Helper()
	var j Job
	g.ok("GET", "/api/v1/finetune/jobs/"+id, "", &j)
	return j
}

func (g *rig) wait(id string, want ...string) Job {
	g.t.Helper()
	for end := time.Now().Add(20 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		j := g.get(id)
		for _, w := range want {
			if j.Status == w {
				return j
			}
		}
	}
	g.t.Fatalf("job %s never reached %v (is %s: %s)", id, want, g.get(id).Status, g.get(id).Error)
	return Job{}
}

// tr is a call as the trainer, with this token.
func (g *rig) tr(method, path, token string, body []byte, headers map[string]string) (int, []byte) {
	g.t.Helper()
	r := httptest.NewRequest(method, path, bytes.NewReader(body))
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	g.mux.ServeHTTP(w, r)
	return w.Code, w.Body.Bytes()
}

func tp(id, rest string) string { return "/api/v1/trainer/jobs/" + id + rest }

func sum(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// chunk sends one chunk of data, with the headers a trainer sends.
func (g *rig) chunk(id, token, kind string, idx, total int, data []byte) (int, []byte) {
	g.t.Helper()
	return g.tr("PUT", tp(id, "/artifact/"+strconv.Itoa(idx)), token, data, map[string]string{
		"X-Artifact-Kind": kind, "X-Total-Chunks": strconv.Itoa(total), "X-Chunk-Sha256": sum(data)})
}

func (g *rig) complete(id, token, kind string, total int, whole []byte) (int, []byte) {
	g.t.Helper()
	b, _ := json.Marshal(map[string]any{"kind": kind, "total_chunks": total, "sha256": sum(whole)})
	return g.tr("POST", tp(id, "/artifact/complete"), token, b, nil)
}

// upload plays a trainer: it sends data in chunks of the service's size, then completes.
func (g *rig) upload(id, token, kind string, data []byte) (code int, out []byte) {
	g.t.Helper()
	cs := int(g.s.chunkBytes)
	total := (len(data) + cs - 1) / cs
	for i := range total {
		if c, b := g.chunk(id, token, kind, i, total, data[i*cs:min(len(data), (i+1)*cs)]); c != http.StatusNoContent {
			g.t.Fatalf("chunk %d: %d %s", i, c, b)
		}
	}
	return g.completeWait(id, token, kind, total, data)
}

// completeWait asks complete until verification is over, as the trainer does.
func (g *rig) completeWait(id, token, kind string, total int, whole []byte) (int, []byte) {
	g.t.Helper()
	for end := time.Now().Add(20 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		if code, b := g.complete(id, token, kind, total, whole); code != http.StatusAccepted {
			return code, b
		}
	}
	g.t.Fatal("verification never ended")
	return 0, nil
}

// gguf is a fake merged model: the magic and bytes that are not a multiple of the chunk size.
func gguf() []byte { return append([]byte("GGUF"), bytes.Repeat([]byte("weights-"), 400)...) }

func mkfile(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, []byte("x"), 0o600)
}

func exists(path string) bool { _, err := os.Stat(path); return err == nil }

// olState is what the fake Ollama has seen, copied so a test can read it while the service goes on.
type olState struct {
	log, models []string
	create      map[string]any
	hidden      string
	blobs       map[string][]byte
	pulls       int
}

func (f *fakeOllama) st() olState {
	f.mu.Lock()
	defer f.mu.Unlock()
	return olState{log: append([]string(nil), f.log...), models: append([]string(nil), f.models...), create: f.create, hidden: f.hiddenAtCreate, blobs: f.blobs, pulls: f.pulls}
}

func (f *fakeOllama) reset() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.log, f.create, f.hiddenAtCreate, f.pulls, f.failCreate = nil, nil, "", 0, ""
}

func (f *fakeOllama) setAdapters(v bool) {
	f.mu.Lock()
	f.adapters = v
	f.mu.Unlock()
}

func (f *fakeOllama) failWith(msg string) {
	f.mu.Lock()
	f.failCreate = msg
	f.mu.Unlock()
}

func (f *fakeOllama) set(fn func(f *fakeOllama)) {
	f.mu.Lock()
	fn(f)
	f.mu.Unlock()
}

func jsonUnmarshal(b []byte, v any) error { return json.Unmarshal(b, v) }

// until waits for a state, not for a time: it checks every 10 ms and fails after a minute, which only a real hang reaches.
func (g *rig) until(what string, ok func() bool) {
	g.t.Helper()
	for end := time.Now().Add(time.Minute); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		if ok() {
			return
		}
	}
	g.t.Fatalf("never happened: %s", what)
}
