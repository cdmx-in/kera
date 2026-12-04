package distill

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cdmx-in/kera/internal/audit"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/engine"
	"github.com/cdmx-in/kera/internal/testdb"
)

// fakeModels answers "A: <question>", grades by a fixed rule and knows which models are local.
type fakeModels struct {
	mu     sync.Mutex
	asked  []string // prompts, in the order they were asked
	judged int
	fail   map[string]error // prompt -> error
	block  chan struct{}    // when set, Ask waits for it or the context
	tokens int              // prompt tokens of each answer
	local  map[string]bool  // model id -> local; unknown ids are not models
}

func (f *fakeModels) Ask(ctx context.Context, _ *auth.User, _, prompt string, _ engine.AskOptions) (engine.AskResult, error) {
	f.mu.Lock()
	f.asked = append(f.asked, prompt)
	err, block, tokens := f.fail[prompt], f.block, f.tokens
	f.mu.Unlock()
	if err != nil {
		return engine.AskResult{}, err
	}
	if block != nil {
		select {
		case <-block:
		case <-ctx.Done():
			return engine.AskResult{Text: "partial", Error: "cancelled by the user"}, nil
		}
	}
	if tokens == 0 {
		tokens = 10
	}
	return engine.AskResult{Text: "A: " + prompt, Usage: engine.Usage{PromptTokens: tokens, CompletionTokens: 5}}, nil
}

func (f *fakeModels) Complete(_ context.Context, _ *auth.User, _, _, user string) (string, engine.Usage, error) {
	f.mu.Lock()
	f.judged++
	f.mu.Unlock()
	score := 2
	if strings.Contains(user, "Reference answer (ground truth): WRONG") {
		score = 0
	}
	b, _ := json.Marshal(map[string]any{"score": score, "invented": false, "note": "x"})
	return string(b), engine.Usage{PromptTokens: 3, CompletionTokens: 1}, nil
}

func (f *fakeModels) Local(_ context.Context, _ *auth.User, model string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	l, ok := f.local[model]
	if !ok {
		return false, errors.New("model not found")
	}
	return l, nil
}

func (f *fakeModels) askedCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.asked)
}

type rig struct {
	t    *testing.T
	pool *pgxpool.Pool
	s    *Service
	mux  *http.ServeMux
	fm   *fakeModels
	u    *auth.User
}

func newRig(t *testing.T) *rig {
	t.Helper()
	pool := testdb.New(t)
	fm := &fakeModels{local: map[string]bool{"local": true, "local2": true, "cloud": false}, fail: map[string]error{}}
	ctx, cancel := context.WithCancel(context.Background())
	s, err := New(ctx, pool, func() (Models, error) { return fm, nil })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(cancel)
	mux := http.NewServeMux()
	s.routes(mux, func(h http.Handler) http.Handler { return h })
	return &rig{t: t, pool: pool, s: s, mux: mux, fm: fm, u: &auth.User{Role: "admin"}}
}

func (g *rig) do(method, path, body string) (int, []byte) {
	g.t.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r = r.WithContext(g.ctx())
	w := httptest.NewRecorder()
	g.mux.ServeHTTP(w, r)
	return w.Code, w.Body.Bytes()
}

// ctx is a request context: the admin, and an audit log to write to.
func (g *rig) ctx() context.Context {
	return audit.With(auth.WithUser(context.Background(), g.u), g.pool, audit.KindSystem, "test")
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

// refused expects a 400 that names field.
func (g *rig) refused(body, field string) {
	g.t.Helper()
	code, b := g.do("POST", "/api/v1/distill/jobs", body)
	if code != http.StatusBadRequest || !strings.Contains(string(b), `"field":"`+field+`"`) {
		g.t.Fatalf("want 400 on %s, got %d %s", field, code, b)
	}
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

// set stores an eval set; cases are {q, ref, split}.
func (g *rig) set(id string, cases ...[3]string) {
	g.t.Helper()
	var out []map[string]any
	for i, c := range cases {
		m := map[string]any{"id": "q" + string(rune('a'+i)), "q": c[0], "ref": c[1], "facts": [][]string{}, "answerable": true}
		if c[2] != "" {
			m["split"] = c[2]
		}
		out = append(out, m)
	}
	b, _ := json.Marshal(out)
	g.sql(`INSERT INTO eval_set (id, name, cases) VALUES ($1, $1, $2)`, id, b)
}

func (g *rig) job(body string) Job {
	g.t.Helper()
	var j Job
	g.ok("POST", "/api/v1/distill/jobs", body, &j)
	return j
}

func (g *rig) get(id string) Job {
	g.t.Helper()
	var j Job
	g.ok("GET", "/api/v1/distill/jobs/"+id, "", &j)
	return j
}

func (g *rig) wait(id string, want ...string) Job {
	g.t.Helper()
	for end := time.Now().Add(15 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		j := g.get(id)
		for _, w := range want {
			if j.Status == w {
				return j
			}
		}
	}
	g.t.Fatalf("job %s never reached %v (is %s)", id, want, g.get(id).Status)
	return Job{}
}

func (g *rig) examples(id, query string) []Example {
	g.t.Helper()
	var out struct {
		Items []Example `json:"items"`
		Total int       `json:"total"`
	}
	g.ok("GET", "/api/v1/distill/jobs/"+id+"/examples?"+query, "", &out)
	if out.Total != len(out.Items) && !strings.Contains(query, "limit") {
		g.t.Fatalf("total %d, items %d", out.Total, len(out.Items))
	}
	return out.Items
}

func paste(name string, lines ...string) string {
	b, _ := json.Marshal(map[string]any{"name": name, "teacher_model": "local",
		"source": map[string]any{"kind": "paste", "text": strings.Join(lines, "\n")}})
	return string(b)
}
