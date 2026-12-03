package improver

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/chats"
	"github.com/cdmx-in/kera/internal/engine"
	"github.com/cdmx-in/kera/internal/evals"
	"github.com/cdmx-in/kera/internal/files"
	"github.com/cdmx-in/kera/internal/models"
	"github.com/cdmx-in/kera/internal/secret"
	"github.com/cdmx-in/kera/internal/settings"
	"github.com/cdmx-in/kera/internal/testdb"
)

// call is one request the fake model server got.
type call struct {
	Model, System, User, ToolResult string
	Tools                           []string
}

// fake is a model server that speaks the OpenAI and the Ollama chat APIs. By model name: "judge" grades, "improver"
// (or any call that asks for <instructions> or <recipe>) writes proposals, everything else answers the question.
// An assistant whose system prompt says BETTER gets every question right; otherwise only questions ending in "-1".
type fake struct {
	mu      sync.Mutex
	calls   []call
	tokens  int // prompt tokens reported per call
	improve func(system, user string) string
	grade   func(user string) string
	answer  func(c call) (text, tool string)
	block   func(c call) bool // hold the call until its request is cancelled
}

var factRe = regexp.MustCompile(`q-(dev|test)-\d+`)

func (f *fake) respond(c call) (text, tool string) {
	f.mu.Lock()
	f.calls = append(f.calls, c)
	improve, grade, answer := f.improve, f.grade, f.answer
	f.mu.Unlock()
	switch {
	case isImprover(c):
		if improve != nil {
			return improve(c.System, c.User), ""
		}
		if strings.Contains(c.System, "<recipe>") {
			return "<reason>say what was missed</reason><recipe>Add one rule per mistake.</recipe>", ""
		}
		return "<reason>answers were wrong</reason><instructions>You help. BETTER</instructions>", ""
	case c.Model == "judge" || strings.HasPrefix(c.User, "Question: "):
		if grade != nil {
			return grade(c.User), ""
		}
		_, cand, _ := strings.Cut(c.User, "Candidate answer: ")
		cand, _, _ = strings.Cut(cand, "\n")
		if strings.Contains(cand, "RIGHT") {
			return `{"score": 2, "invented": false, "note": "fine"}`, ""
		}
		return `{"score": 0, "invented": false, "note": "wrong"}`, ""
	}
	if answer != nil {
		return answer(c)
	}
	q := factRe.FindString(c.User)
	if strings.Contains(c.System, "BETTER") || strings.HasSuffix(q, "-1") {
		return "RIGHT fact " + q, ""
	}
	return "no idea", ""
}

func isImprover(c call) bool {
	return strings.Contains(c.System, "<instructions>") || strings.Contains(c.System, "<recipe>")
}

// improverCalls are the prompts the improver model got.
func (f *fake) improverCalls() []call {
	var out []call
	for _, c := range f.sent() {
		if isImprover(c) {
			out = append(out, c)
		}
	}
	return out
}

// sent returns the calls made so far.
func (f *fake) sent() []call {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]call(nil), f.calls...)
}

func (f *fake) server(t *testing.T) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/models"):
			fmt.Fprint(w, `{"data":[{"id":"base"},{"id":"other"},{"id":"judge"},{"id":"improver"}]}`)
			return
		case r.URL.Path == "/api/tags":
			fmt.Fprint(w, `{"models":[{"model":"local-base"}]}`)
			return
		case r.URL.Path == "/api/show":
			fmt.Fprint(w, `{"capabilities":["completion","tools"]}`)
			return
		case r.Method != http.MethodPost:
			http.NotFound(w, r)
			return
		}
		var body struct {
			Model    string `json:"model"`
			Messages []struct {
				Role    string `json:"role"`
				Content any    `json:"content"`
			} `json:"messages"`
			Tools []struct {
				Function struct{ Name string } `json:"function"`
			} `json:"tools"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		c := call{Model: body.Model}
		for _, m := range body.Messages {
			s, _ := m.Content.(string)
			switch m.Role {
			case "system":
				c.System += s
			case "user":
				c.User = s
			case "tool":
				c.ToolResult += s
			}
		}
		for _, tl := range body.Tools {
			c.Tools = append(c.Tools, tl.Function.Name)
		}
		f.mu.Lock()
		block, tokens := f.block, f.tokens
		f.mu.Unlock()
		if block != nil && block(c) {
			<-r.Context().Done()
			return
		}
		text, tool := f.respond(c)
		content, _ := json.Marshal(text)
		if r.URL.Path == "/api/chat" {
			fmt.Fprintf(w, `{"message":{"content":%s},"done":false}`+"\n", content)
			fmt.Fprintf(w, `{"message":{},"done":true,"done_reason":"stop","prompt_eval_count":%d,"eval_count":2}`+"\n", tokens)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if tool != "" {
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"c1\",\"function\":{\"name\":%q,\"arguments\":\"{}\"}}]}}]}\n\n", tool)
		} else {
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%s}}]}\n\n", content)
		}
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":%d,\"completion_tokens\":2}}\n\ndata: [DONE]\n\n", tokens)
	}))
	t.Cleanup(srv.Close)
	return srv
}

type rig struct {
	t    *testing.T
	s    *Service
	e    *engine.Engine
	st   *settings.Store
	reg  *models.Registry
	pool *pgxpool.Pool
	mux  *http.ServeMux
	fake *fake
	u    *auth.User
	url  string
}

// cases are four dev and four held-out questions; question n of a split has the fact q-<split>-<n>.
func cases(extra string) string {
	var out []evals.Case
	for _, split := range []string{"dev", "test"} {
		for i := 1; i <= 4; i++ {
			id := fmt.Sprintf("q-%s-%d", split, i)
			ref := "The answer to " + id + "."
			q := "Please tell me about " + id
			if split == "test" && extra != "" {
				q += " " + extra
				ref = extra + " " + ref + " " + extra
			}
			out = append(out, evals.Case{ID: id, Split: split, Q: q, Ref: ref, Facts: [][]string{{id}}, Answerable: true})
		}
	}
	b, _ := json.Marshal(out)
	return string(b)
}

func (g *rig) sql(q string, args ...any) {
	g.t.Helper()
	if _, err := g.pool.Exec(context.Background(), q, args...); err != nil {
		g.t.Fatalf("%s: %v", q, err)
	}
}

func (g *rig) count(q string, args ...any) int {
	g.t.Helper()
	var n int
	if err := g.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		g.t.Fatalf("%s: %v", q, err)
	}
	return n
}

// newBareRig is a database, an engine and the improver, with an admin and no models.
func newBareRig(t *testing.T) *rig {
	t.Helper()
	pool := testdb.New(t)
	keys, err := secret.Derive(strings.Repeat("k", 32))
	if err != nil {
		t.Fatal(err)
	}
	f := &fake{tokens: 10}
	st := settings.New(pool)
	reg := models.New(pool, keys, st, "")
	e := engine.New(pool, keys, st, reg, files.New(pool, st, t.TempDir()), &chats.Store{DB: pool}, "http://kera.test")
	ctx, stop := context.WithCancel(context.Background())
	ev, err := evals.New(ctx, pool, func() (evals.Models, error) { return e, nil })
	if err != nil {
		t.Fatal(err)
	}
	s := newService(pool, reg, func() *engine.Engine { return e }, ev)
	s.poll = 10 * time.Millisecond
	g := &rig{t: t, s: s, e: e, st: st, reg: reg, pool: pool, mux: http.NewServeMux(), fake: f, url: f.server(t).URL,
		u: &auth.User{ID: "u1", Name: "Ada", Email: "ada@example.com", Role: "admin"}}
	g.sql(`INSERT INTO "user" (id, name, email, role) VALUES ('u1', 'Ada', 'ada@example.com', 'admin')`)
	s.routes(g.mux, func(h http.Handler) http.Handler { return h })
	t.Cleanup(func() { // before the database goes
		s.mu.Lock()
		for _, j := range s.jobs {
			j.cancel()
		}
		s.mu.Unlock()
		s.wg.Wait()
		stop()
		e.Wait()
	})
	return g
}

// newRig adds an OpenAI-style connection, the assistant "helper" over "base", the set "set1" and the judge as task model.
func newRig(t *testing.T) *rig {
	t.Helper()
	g := newBareRig(t)
	g.sql(`INSERT INTO connection (id, kind, base_url) VALUES ('fake', 'openai', $1)`, g.url)
	g.sql(`INSERT INTO model (id, name, base_model_id, system_prompt) VALUES ('helper', 'Helper', 'base', 'You help.')`)
	g.sql(`INSERT INTO eval_set (id, name, cases) VALUES ('set1', 'Set one', $1)`, cases(""))
	return g
}

func (g *rig) do(method, path, body string) (int, []byte) {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r = r.WithContext(auth.WithUser(r.Context(), g.u))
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

// target creates a target for an assistant, with its own judge and improver models.
func (g *rig) target(ref string, change func(*Settings)) string {
	g.t.Helper()
	var out struct{ ID string }
	g.ok("POST", "/api/v1/improver/targets", `{"kind":"assistant","ref":"`+ref+`","set_id":"set1"}`, &out)
	g.settings(out.ID, func(st *Settings) {
		st.JudgeModel, st.ImproverModel = "judge", "improver"
		if change != nil {
			change(st)
		}
	})
	return out.ID
}

func (g *rig) settings(id string, change func(*Settings)) {
	g.t.Helper()
	p := g.page(id)
	change(&p.Settings)
	b, _ := json.Marshal(map[string]any{"set_id": p.SetID, "settings": p.Settings})
	g.ok("PUT", "/api/v1/improver/targets/"+id, string(b), nil)
}

func (g *rig) page(id string) TargetPage {
	g.t.Helper()
	var p TargetPage
	g.ok("GET", "/api/v1/improver/targets/"+id, "", &p)
	return p
}

func (g *rig) start(target string) Round {
	g.t.Helper()
	var r Round
	g.ok("POST", "/api/v1/improver/targets/"+target+"/rounds", "", &r)
	return r
}

// wait blocks until the round reaches one of the states and nothing works on it any more.
func (g *rig) wait(roundID string, states ...string) Round {
	g.t.Helper()
	var r Round
	for end := time.Now().Add(60 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		var err error
		if r, err = g.s.round(context.Background(), roundID); err != nil {
			g.t.Fatal(err)
		}
		g.s.mu.Lock()
		working := g.s.jobs[roundID] != nil
		g.s.mu.Unlock()
		if !working && strings.Contains(" "+strings.Join(states, " ")+" ", " "+r.Status+" ") {
			return r
		}
	}
	g.t.Fatalf("round is %s (%s), want %v", r.Status, r.Error, states)
	return r
}

// measure starts a round, waits until the current version is measured and a proposal waits, and stops it there.
func (g *rig) measure(target string) Round {
	g.t.Helper()
	r := g.wait(g.start(target).ID, "awaiting_version", "failed", "stopped")
	if r.Status != "awaiting_version" {
		g.t.Fatalf("%+v", r)
	}
	g.ok("POST", "/api/v1/improver/rounds/"+r.ID+"/stop", "", nil)
	return r
}

// currentVersion is the current version on a target's page; measured ones are those not proposed by the improver.
func currentVersion(p TargetPage) Version {
	for _, v := range p.Versions {
		if v.ID == p.CurrentID {
			return v
		}
	}
	return Version{}
}

func measured(p TargetPage) []Version {
	return slices.DeleteFunc(slices.Clone(p.Versions), func(v Version) bool { return v.Origin == "improver" })
}

// proposed is the version of a round that waits for an admin.
func (g *rig) proposed(roundID string) Version {
	g.t.Helper()
	vs, err := g.s.versionsWhere(context.Background(), `round_id = $1 AND status = 'proposed'`, roundID)
	if err != nil || len(vs) != 1 {
		g.t.Fatalf("%v %+v", err, vs)
	}
	return vs[0]
}

// verdict approves the waiting proposal and returns it once judged.
func (g *rig) verdict(roundID string) (Version, Round) {
	g.t.Helper()
	v := g.proposed(roundID)
	g.ok("POST", "/api/v1/improver/versions/"+v.ID+"/approve", "", nil)
	r := g.wait(roundID, "awaiting_recipe", "done", "failed", "stopped")
	v, err := g.s.version(context.Background(), v.ID)
	if err != nil {
		g.t.Fatal(err)
	}
	return v, r
}

// liveRow is the stored assistant.
func (g *rig) liveRow() string {
	g.t.Helper()
	var out string
	if err := g.pool.QueryRow(context.Background(), `SELECT concat_ws('|', system_prompt, base_model_id, params::text) FROM model WHERE id = 'helper'`).Scan(&out); err != nil {
		g.t.Fatal(err)
	}
	return out
}

// proposes makes the improver answer with these instructions.
func (f *fake) proposes(reason, instructions string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.improve = func(system, _ string) string {
		if strings.Contains(system, "<recipe>") {
			return "<reason>r</reason><recipe>Be brief.</recipe>"
		}
		return "<reason>" + reason + "</reason><instructions>" + instructions + "</instructions>"
	}
}
