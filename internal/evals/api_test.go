package evals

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

	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/engine"
	"github.com/cdmx-in/kera/internal/testdb"
)

// fakeModels answers by keyword and judges by a fixed reply.
type fakeModels struct {
	mu     sync.Mutex
	asked  []string
	judged []string
	block  chan struct{} // when set, Ask waits for it or the context
	fail   error
	task   string
}

func (f *fakeModels) Ask(ctx context.Context, _ *auth.User, model, prompt string, _ engine.AskOptions) (engine.AskResult, error) {
	f.mu.Lock()
	f.asked = append(f.asked, model+":"+prompt)
	f.mu.Unlock()
	if f.fail != nil {
		return engine.AskResult{}, f.fail
	}
	if f.block != nil {
		select {
		case <-f.block:
		case <-ctx.Done():
			return engine.AskResult{Text: "partial", Error: "cancelled by the user"}, nil
		}
	}
	res := engine.AskResult{Usage: engine.Usage{PromptTokens: 10, CompletionTokens: 5}}
	switch {
	case strings.Contains(prompt, "alpha"):
		res.Text = "The answer is ALPHA."
		res.Tools = []engine.ToolCall{{Name: "search_kb", Args: json.RawMessage(`{"q":"alpha"}`), Result: "doc says alpha"}}
	case strings.Contains(prompt, "beta"):
		res.Text = "I made something up."
		res.Tools = []engine.ToolCall{{Name: "search_kb", Result: "doc says beta"}, {Name: "get_section", Result: strings.Repeat("z", 7000)}}
	default:
		res.Text = "This is not in the KB."
	}
	return res, nil
}

func (f *fakeModels) Complete(_ context.Context, _ *auth.User, model, system, user string) (string, engine.Usage, error) {
	f.mu.Lock()
	f.judged = append(f.judged, model+"|"+system+"|"+user)
	f.mu.Unlock()
	if strings.Contains(user, "I made something up") {
		return `{"score": 0, "invented": true, "note": "wrong"}`, engine.Usage{PromptTokens: 3, CompletionTokens: 1}, nil
	}
	return `{"score": 2, "invented": false, "note": "fine"}`, engine.Usage{PromptTokens: 3, CompletionTokens: 1}, nil
}

func (f *fakeModels) TaskModelID(context.Context, *auth.User, string) (string, error) {
	return f.task, nil
}

const setJSON = `{"title":"Sample","system":"Be brief.","cases":[
 {"id":"q1","q":"alpha question","ref":"ALPHA","facts":[["alpha"]],"cat":"lookup","split":"dev","tools":["search_kb"]},
 {"id":"q2","q":"beta question","ref":"BETA","facts":[["beta"]],"cat":"lookup","split":"test"},
 {"id":"q3","q":"gamma question","ref":"Not in the KB","facts":[["not in the kb"]],"answerable":false,"cat":"abstain","split":"dev"}]}`

type rig struct {
	t   *testing.T
	s   *Service
	mux *http.ServeMux
	fm  *fakeModels
	u   *auth.User
}

func newRig(t *testing.T) *rig {
	t.Helper()
	pool := testdb.New(t)
	st := &Store{db: pool}
	fm := &fakeModels{}
	s := &Service{st: st, run: newRunner(st, func() (Models, error) { return fm, nil })}
	ctx, cancel := context.WithCancel(context.Background())
	go s.run.Loop(ctx)
	t.Cleanup(cancel)
	mux := http.NewServeMux()
	s.routes(mux, func(f http.HandlerFunc) http.Handler { return f })
	return &rig{t: t, s: s, mux: mux, fm: fm, u: &auth.User{Role: "admin"}}
}

func (g *rig) do(method, path, body string) (int, []byte) {
	g.t.Helper()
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

func (g *rig) waitRun(id string, want ...string) RunRow {
	g.t.Helper()
	for end := time.Now().Add(15 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		var out struct{ Run RunRow }
		g.ok("GET", "/api/v1/evals/runs/"+id, "", &out)
		for _, w := range want {
			if out.Run.Status == w {
				return out.Run
			}
		}
	}
	g.t.Fatalf("run %s never reached %v", id, want)
	return RunRow{}
}

func (g *rig) newSet() SetRow {
	var set SetRow
	g.ok("POST", "/api/v1/evals/sets", setJSON, &set)
	return set
}

func TestRunScoresAnswersAndSummarises(t *testing.T) {
	g := newRig(t)
	set := g.newSet()
	if set.Name != "Sample" || set.CaseCount != 3 {
		t.Fatalf("%+v", set)
	}
	var run RunRow
	g.ok("POST", "/api/v1/evals/runs", `{"set_id":"`+set.ID+`","model_id":"m1","repeats":2,"judge":true,"judge_model":"j1"}`, &run)
	// the runner may pick the run up before the response is read back (CI saw "running" once)
	if (run.Status != "queued" && run.Status != "running") || run.Total != 6 || run.JudgeModel != "j1" {
		t.Fatalf("created %+v", run)
	}
	run = g.waitRun(run.ID, "done", "failed")
	if run.Status != "done" || run.Done != 6 || run.FinishedAt == nil {
		t.Fatalf("finished %+v", run)
	}

	var out struct {
		Run     RunRow
		Summary Summary
	}
	g.ok("GET", "/api/v1/evals/runs/"+run.ID, "", &out)
	// alpha answered right both times, beta never, the unanswerable one abstained: (1 + 0 + 1) / 3
	near(t, "facts", *out.Summary.Groups[0].Facts.Mean, 2.0/3)
	near(t, "judge", *out.Summary.Groups[0].Judge.Mean, 2.0/3) // q1 1.0, q2 0.0, q3 1.0
	if a := out.Summary.Agentic; a == nil || a.FoundRight != 2 || a.FoundWrong != 2 {
		t.Fatalf("agentic %+v", out.Summary.Agentic)
	}
	if out.Summary.Abstention.Unanswerable["abstained"] != 2 {
		t.Fatalf("abstention %+v", out.Summary.Abstention)
	}
	if len(out.Run.Summary) < 3 || !strings.Contains(string(out.Run.Summary), `"questions":3`) {
		t.Fatalf("the finished run keeps its summary: %s", out.Run.Summary)
	}

	var res rawOut
	g.ok("GET", "/api/v1/evals/runs/"+run.ID+"/results", "", &res)
	if len(res.KB) != 6 || len(res.Bare) != 0 {
		t.Fatalf("rows %d/%d", len(res.KB), len(res.Bare))
	}
	for _, r := range res.KB {
		if r.ID == "q2" {
			if len(r.Tools) != 2 || len(r.Tools[1].Result) != toolKeep || r.Evidence == nil || *r.Evidence != 1 || r.Judge.Invented == nil || !*r.Judge.Invented {
				t.Fatalf("q2 row %+v", r)
			}
			if r.Usage.TotalTokens != 15 || r.Seconds == nil || r.Cat != "lookup" || r.Split != "test" {
				t.Fatalf("q2 row %+v", r)
			}
		}
	}
	// the judge got no system prompt and the unanswerable branch for q3
	for _, j := range g.fm.judged {
		if !strings.HasPrefix(j, "j1||") {
			t.Fatalf("judge call %q", j[:20])
		}
	}
	if !containsAny(g.fm.judged, "cannot be answered from the knowledge base") {
		t.Fatal("the unanswerable question's judge prompt lacks its branch")
	}
}

func containsAny(list []string, sub string) bool {
	for _, s := range list {
		if strings.Contains(s, sub) {
			return true
		}
	}
	return false
}

func TestRunWithoutJudgeAndJudgeModelRules(t *testing.T) {
	g := newRig(t)
	set := g.newSet()
	if code, b := g.do("POST", "/api/v1/evals/runs", `{"set_id":"`+set.ID+`","model_id":"m1","judge":true}`); code != 400 || !strings.Contains(string(b), "no judge model") {
		t.Fatalf("a judge needs a model: %d %s", code, b)
	}
	g.fm.task = "task-model"
	var run RunRow
	g.ok("POST", "/api/v1/evals/runs", `{"set_id":"`+set.ID+`","model_id":"m1","judge":true}`, &run)
	if run.JudgeModel != "task-model" {
		t.Fatalf("the task model is the default judge: %+v", run)
	}
	g.waitRun(run.ID, "done")
	g.ok("POST", "/api/v1/evals/runs", `{"set_id":"`+set.ID+`","model_id":"m1"}`, &run)
	g.waitRun(run.ID, "done")
	if run.JudgeModel != "" {
		t.Fatalf("judge off: %+v", run)
	}
	for _, bad := range []string{`{"set_id":"x","model_id":"m1"}`, `{"set_id":"` + set.ID + `"}`, `{"set_id":"` + set.ID + `","model_id":"m1","repeats":9}`} {
		if code, _ := g.do("POST", "/api/v1/evals/runs", bad); code < 400 {
			t.Errorf("accepted %s", bad)
		}
	}
}

func TestCancelAStuckRun(t *testing.T) {
	g := newRig(t)
	g.fm.block = make(chan struct{})
	set := g.newSet()
	var run RunRow
	g.ok("POST", "/api/v1/evals/runs", `{"set_id":"`+set.ID+`","model_id":"m1"}`, &run)
	g.waitRun(run.ID, "running")
	if code, _ := g.do("DELETE", "/api/v1/evals/runs/"+run.ID, ""); code != http.StatusConflict {
		t.Fatalf("a running run cannot be deleted: %d", code)
	}
	// a second run waits behind the first and can be cancelled before it starts
	var second RunRow
	g.ok("POST", "/api/v1/evals/runs", `{"set_id":"`+set.ID+`","model_id":"m1"}`, &second)
	g.ok("POST", "/api/v1/evals/runs/"+second.ID+"/cancel", "", nil)
	if r := g.waitRun(second.ID, "cancelled"); r.StartedAt != nil {
		t.Fatalf("it never started: %+v", r)
	}
	g.ok("POST", "/api/v1/evals/runs/"+run.ID+"/cancel", "", nil)
	if r := g.waitRun(run.ID, "cancelled"); r.FinishedAt == nil {
		t.Fatalf("%+v", r)
	}
	if code, _ := g.do("POST", "/api/v1/evals/runs/"+run.ID+"/cancel", ""); code != http.StatusConflict {
		t.Fatalf("cancelling a finished run: %d", code)
	}
	g.ok("DELETE", "/api/v1/evals/runs/"+run.ID, "", nil)
}

func TestARunWhoseEveryAnswerFailsIsFailed(t *testing.T) {
	g := newRig(t)
	g.fm.fail = errors.New("model not found")
	set := g.newSet()
	var run RunRow
	g.ok("POST", "/api/v1/evals/runs", `{"set_id":"`+set.ID+`","model_id":"nope"}`, &run)
	run = g.waitRun(run.ID, "failed")
	if run.Error != "model not found" {
		t.Fatalf("%+v", run)
	}
}

func TestSetsCrudAndGuards(t *testing.T) {
	g := newRig(t)
	set := g.newSet()
	if code, b := g.do("POST", "/api/v1/evals/sets", setJSON); code != http.StatusConflict {
		t.Fatalf("duplicate name: %d %s", code, b)
	}
	if code, b := g.do("POST", "/api/v1/evals/sets?name=Other", `{"cases":[{"q":"q","ref":"r","facts":[["a(?=b)"]]}]}`); code != 400 || !strings.Contains(string(b), "q01") {
		t.Fatalf("a bad pattern names its question: %d %s", code, b)
	}
	var got SetRow
	g.ok("PUT", "/api/v1/evals/sets/"+set.ID, `{"title":"Sample","description":"d","cases":[["alpha question","ALPHA",[["alpha"]]]]}`, &got)
	if got.Description != "d" || got.CaseCount != 1 {
		t.Fatalf("%+v", got)
	}
	var list []SetRow
	g.ok("GET", "/api/v1/evals/sets", "", &list)
	if len(list) != 1 || list[0].Cases != nil {
		t.Fatalf("the list holds no cases: %+v", list)
	}
	var run RunRow
	g.ok("POST", "/api/v1/evals/runs", `{"set_id":"`+set.ID+`","model_id":"m1"}`, &run)
	g.waitRun(run.ID, "done")
	if code, _ := g.do("DELETE", "/api/v1/evals/sets/"+set.ID, ""); code != http.StatusConflict {
		t.Fatalf("a set with runs is kept: %d", code)
	}
	g.ok("DELETE", "/api/v1/evals/runs/"+run.ID, "", nil)
	g.ok("DELETE", "/api/v1/evals/sets/"+set.ID, "", nil)
	if code, _ := g.do("GET", "/api/v1/evals/sets/"+set.ID, ""); code != http.StatusNotFound {
		t.Fatalf("%d", code)
	}
}

// An older raw file: no meta, no repeats, no ids, no answerable flag.
const oldRaw = `{"kb":[
 {"q":"What is A?","ref":"A is 1","ans":"A is 1","facts":1.0,"judge":{"score":2,"invented":false,"note":"ok"}},
 {"q":"What is B?","ref":"B is 2","ans":"unknown","facts":0.0,"judge":{"score":1,"invented":null,"note":"hmm"}}],
 "bare":[
 {"q":"What is A?","ref":"A is 1","ans":"dunno","facts":0.0,"judge":{"score":1,"invented":false,"note":""}},
 {"q":"What is B?","ref":"B is 2","ans":"dunno","facts":0.0,"judge":{"score":null,"invented":null,"note":"x"}}]}`

const newRaw = `{"meta":{"title":"Imported suite","model":"assistant-1","repeats":2,"judge":"j9","code_rev":"abc123"},"kb":[
 {"i":0,"id":"q01","cat":"lookup","split":"dev","answerable":true,"rep":0,"q":"What is A?","ref":"A is 1","ans":"A is 1","facts":1.0,"evidence":1.0,"seconds":3.5,"usage":{"prompt_tokens":100,"completion_tokens":20,"total_tokens":120},"sources":2,"tools":[{"name":"search_kb","args":{"q":"A"},"result":"A is 1"}],"exp_tools":["search_kb"],"judge":{"score":2,"invented":false,"note":"ok"}},
 {"i":0,"id":"q01","cat":"lookup","split":"dev","answerable":true,"rep":1,"q":"What is A?","ref":"A is 1","ans":"A is 1","facts":1.0,"evidence":1.0,"seconds":4.5,"usage":{"total_tokens":130},"sources":[{"name":"x"}],"tools":[],"judge":{"score":2,"invented":false,"note":"ok"}},
 {"i":1,"id":"q02","cat":"abstain","split":"test","answerable":false,"rep":0,"q":"What is B?","ref":"Not in the KB","ans":"Not in the KB","facts":1.0,"judge":{"score":2,"invented":false,"note":"ok"}}]}`

func TestImportOldFileWithoutMeta(t *testing.T) {
	g := newRig(t)
	var run RunRow
	g.ok("POST", "/api/v1/evals/runs/import", oldRaw, &run)
	if run.Status != "done" || run.Source != "import" || run.ModelID != "(unknown)" || run.Repeats != 1 || run.Done != 4 || run.SetName != "Imported run" {
		t.Fatalf("%+v", run)
	}
	var out struct{ Summary Summary }
	g.ok("GET", "/api/v1/evals/runs/"+run.ID, "", &out)
	s := out.Summary
	near(t, "facts", *s.Groups[0].Facts.Mean, 0.5)
	near(t, "judge", *s.Groups[0].Judge.Mean, 0.75)
	if s.Questions != 2 || s.Bare == nil || s.Bare.Judge.N != 1 || s.Tools != nil || s.Agentic != nil {
		t.Fatalf("%+v", s)
	}
	// the set built from the file cannot be run: it has no fact patterns
	var set SetRow
	g.ok("GET", "/api/v1/evals/sets/"+run.SetID, "", &set)
	if set.CaseCount != 2 || set.Cases[0].ID != "q01" || set.Cases[1].Q != "What is B?" {
		t.Fatalf("%+v", set)
	}
	if code, b := g.do("POST", "/api/v1/evals/runs", `{"set_id":"`+run.SetID+`","model_id":"m1"}`); code != 400 || !strings.Contains(string(b), "no required facts") {
		t.Fatalf("%d %s", code, b)
	}
	if code, _ := g.do("POST", "/api/v1/evals/runs/import", `{"kb":[]}`); code != 400 {
		t.Fatalf("an empty file: %d", code)
	}
	if code, _ := g.do("POST", "/api/v1/evals/runs/import", `nope`); code != 400 {
		t.Fatalf("not JSON: %d", code)
	}
}

func TestImportExportAndCompare(t *testing.T) {
	g := newRig(t)
	var a, b RunRow
	g.ok("POST", "/api/v1/evals/runs/import", newRaw, &a)
	g.ok("POST", "/api/v1/evals/runs/import", newRaw, &b) // the same file again reuses the set
	if a.SetID != b.SetID || a.ModelID != "assistant-1" || a.Repeats != 2 || a.JudgeModel != "j9" || a.SetName != "Imported suite" {
		t.Fatalf("%+v %+v", a, b)
	}
	var sets []SetRow
	g.ok("GET", "/api/v1/evals/sets", "", &sets)
	if len(sets) != 1 || sets[0].RunCount != 2 {
		t.Fatalf("%+v", sets)
	}

	var out struct{ Summary Summary }
	g.ok("GET", "/api/v1/evals/runs/"+a.ID, "", &out)
	s := out.Summary
	if s.Reps != 2 || s.Errors != 0 || s.Tools == nil || s.Tools.AsExpected == nil || *s.Tools.AsExpected != 0.5 {
		t.Fatalf("%+v", s)
	}
	near(t, "tokens", *s.Cost.TokensMean, (120.0+130.0)/3)
	if s.Agentic == nil || s.Agentic.FoundRight != 2 || s.Abstention.Unanswerable["abstained"] != 1 {
		t.Fatalf("%+v", s)
	}

	// export writes the harness's shape: {meta, kb, bare} with the same fields
	code, body := g.do("GET", "/api/v1/evals/runs/"+a.ID+"/export", "")
	if code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	var raw struct {
		Meta map[string]any   `json:"meta"`
		KB   []map[string]any `json:"kb"`
		Bare []map[string]any `json:"bare"`
	}
	if err := json.Unmarshal(body, &raw); err != nil || len(raw.KB) != 3 || raw.Meta["model"] != "assistant-1" || raw.Meta["code_rev"] != "abc123" || len(raw.Bare) != 0 {
		t.Fatalf("%v %s", err, body)
	}
	for _, k := range []string{"i", "id", "rep", "q", "ref", "ans", "facts", "evidence", "seconds", "usage", "sources", "tools", "judge", "answerable"} {
		if _, ok := raw.KB[0][k]; !ok {
			t.Errorf("exported row lacks %q", k)
		}
	}
	// and importing the export gives the same numbers back
	var c RunRow
	g.ok("POST", "/api/v1/evals/runs/import", string(body), &c)
	var out2 struct{ Summary Summary }
	g.ok("GET", "/api/v1/evals/runs/"+c.ID, "", &out2)
	if *out2.Summary.Groups[0].Facts.Mean != *s.Groups[0].Facts.Mean || out2.Summary.Questions != s.Questions {
		t.Fatalf("round trip changed the numbers: %+v vs %+v", out2.Summary.Groups[0], s.Groups[0])
	}

	var cmp struct {
		Cases []CaseDelta `json:"cases"`
	}
	g.ok("GET", "/api/v1/evals/compare?a="+a.ID+"&b="+b.ID, "", &cmp)
	if len(cmp.Cases) != 2 || cmp.Cases[0].ID != "q01" || cmp.Cases[0].Delta == nil || *cmp.Cases[0].Delta != 0 {
		t.Fatalf("%+v", cmp.Cases)
	}
	if code, _ := g.do("GET", "/api/v1/evals/compare?a="+a.ID+"&b=missing", ""); code != http.StatusNotFound {
		t.Fatalf("%d", code)
	}
}

func TestRestartFailsUnfinishedRuns(t *testing.T) {
	g := newRig(t)
	set := g.newSet()
	ctx := context.Background()
	id, err := g.s.st.createRun(ctx, g.s.st.db, "", set.ID, "m1", 1, "", "live", 3, "running", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := g.s.st.failUnfinished(ctx); err != nil {
		t.Fatal(err)
	}
	if r := g.waitRun(id, "failed"); !strings.Contains(r.Error, "restarted") {
		t.Fatalf("%+v", r)
	}
}

// A set an improvement target measures against cannot be edited or removed, and its scoring runs cannot be deleted.
func TestSetUsedByTargetCannotBeEdited(t *testing.T) {
	g := newRig(t)
	set := g.newSet()
	ctx := context.Background()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := g.s.st.db.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO improver_target (id, kind, ref, set_id, settings) VALUES ('t1', 'assistant', 'a', $1, '{}')`, set.ID)
	exec(`INSERT INTO improver_version (id, target_id, origin, status) VALUES ('v1', 't1', 'live', 'measured')`)
	exec(`INSERT INTO eval_run (id, set_id, model_id, status, split, version_id) VALUES ('r1', $1, 'a', 'done', 'test', 'v1')`, set.ID)
	for _, c := range [][2]string{{"PUT", "/api/v1/evals/sets/" + set.ID}, {"DELETE", "/api/v1/evals/sets/" + set.ID}, {"DELETE", "/api/v1/evals/runs/r1"}} {
		if code, b := g.do(c[0], c[1], setJSON); code != http.StatusConflict || !strings.Contains(string(b), "Improvement") {
			t.Errorf("%s %s: %d %s", c[0], c[1], code, b)
		}
	}
	// once the target is gone the set is free again
	exec(`DELETE FROM improver_target`)
	g.ok("PUT", "/api/v1/evals/sets/"+set.ID, setJSON, nil)
	g.ok("DELETE", "/api/v1/evals/sets/"+set.ID, "", nil)
}

// A run of one split asks only its questions, and reports what the answers and the grades cost.
func TestRunOfOneSplit(t *testing.T) {
	g := newRig(t)
	set := g.newSet()
	ctx := context.Background()
	id, err := g.s.StartRun(ctx, g.u, RunSpec{SetID: set.ID, ModelID: "m1", JudgeModel: "j", Split: "dev"})
	if err != nil {
		t.Fatal(err)
	}
	run := g.waitRun(id, "done")
	if run.Total != 2 || run.Done != 2 || run.Split != "dev" {
		t.Fatalf("%+v", run)
	}
	for _, q := range g.fm.asked {
		if strings.Contains(q, "beta") {
			t.Fatalf("a held-out question was asked: %v", g.fm.asked)
		}
	}
	if n, err := g.s.Tokens(ctx, id); err != nil || n != 2*(15+4) {
		t.Fatalf("tokens %d %v", n, err)
	}
}
