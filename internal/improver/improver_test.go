package improver

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/secret"
	"github.com/cdmx-in/kera/internal/tools"
)

// provider is a tool server with one tool.
type provider struct {
	readOnly bool
	ran      *sync.Map // set when the tool ran
}

func (provider) ID() string { return "app-server" }
func (p provider) Tools(context.Context, *auth.User) ([]tools.Spec, error) {
	return []tools.Spec{{Name: "app_tool", Description: "test", Parameters: json.RawMessage(`{"type":"object"}`), ReadOnly: p.readOnly}}, nil
}
func (p provider) Execute(context.Context, tools.Call) (tools.Result, error) {
	if p.ran != nil {
		p.ran.Store("ran", true)
	}
	return tools.Result{Content: strings.Repeat("a long tool result\n", 200)}, nil
}

func (g *rig) withApp(p provider) {
	tools.Register(p)
	g.t.Cleanup(func() { tools.Register(noTools{}) })
	g.sql(`UPDATE model SET tools = '{"servers":["app-server"]}' WHERE id = 'helper'`)
}

type noTools struct{ provider }

func (noTools) Tools(context.Context, *auth.User) ([]tools.Spec, error) { return nil, nil }

func TestRoundMeasuresCurrentVersion(t *testing.T) {
	g := newRig(t)
	id := g.target("helper", nil)
	r := g.wait(g.start(id).ID, "done", "failed")
	if r.Status != "done" || r.Spent == 0 || r.Settings.JudgeModel != "judge" || r.Settings.SetID != "set1" || r.FinishedAt == nil {
		t.Fatalf("%+v", r)
	}
	page := g.page(id)
	if len(page.Versions) != 1 || page.Open != nil || page.Set.Dev != 4 || page.Set.Test != 4 || !strings.Contains(page.Rule, "held-out") {
		t.Fatalf("%+v", page)
	}
	v := page.Versions[0]
	// one dev run and two held-out ones; only q-*-1 is answered right
	if v.Dev.Runs != 1 || v.Test.Runs != 2 || *v.Test.Judge != 25 || *v.Test.Facts != 25 || !v.Applied || v.Origin != "live" || v.Verdict != nil {
		t.Fatalf("%+v judge %v", v, v.Test.Judge)
	}
	// the scores are kept: the next round asks nothing
	before := len(g.fake.sent())
	if r = g.wait(g.start(id).ID, "done", "failed"); r.Status != "done" || r.Spent != 0 || len(g.fake.sent()) != before {
		t.Fatalf("%+v, %d new calls", r, len(g.fake.sent())-before)
	}
	// another judge starts them over
	g.settings(id, func(st *Settings) { st.JudgeModel = "other" })
	if v = g.page(id).Versions[0]; v.Test.Runs != 0 {
		t.Fatalf("scores of another judge: %+v", v.Test)
	}
}

func TestScoresAverageWholeSetRuns(t *testing.T) {
	g := newRig(t)
	id := g.target("helper", nil)
	g.wait(g.start(id).ID, "done")
	v := g.page(id).CurrentID
	score := func() Scores {
		s, err := g.s.scores(context.Background(), v, "test", "set1", "helper", "judge")
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	if s := score(); s.Runs != 2 || *s.Judge != 25 {
		t.Fatalf("%+v", s)
	}
	g.sql(`INSERT INTO eval_set (id, name, cases) SELECT 'set2', 'Set two', cases FROM eval_set WHERE id = 'set1'`)
	// none of these counts: unfinished, another set, model, judge or split, or older than the set's last edit
	for i, change := range []string{"status = 'cancelled'", "set_id = 'set2'", "model_id = 'x'", "judge_model = 'x'", "split = 'dev'", "created_at = now() - interval '1 day'"} {
		g.sql(`INSERT INTO eval_run (id, set_id, model_id, judge_model, status, split, version_id, summary)
			VALUES ($1, 'set1', 'helper', 'judge', 'done', 'test', $2, '{"groups":[{"name":"all","judge":{"n":4,"mean":1}}]}')`, fmt.Sprint("x", i), v)
		g.sql(`UPDATE eval_run SET `+change+` WHERE id = $1`, fmt.Sprint("x", i))
	}
	if s := score(); s.Runs != 2 || *s.Judge != 25 {
		t.Fatalf("a run that must not count did: %+v", s)
	}
	g.sql(`UPDATE eval_set SET updated_at = now() WHERE id = 'set1'`)
	if s := score(); s.Runs != 0 {
		t.Fatalf("scores must start over after the set changed: %+v", s)
	}
}

func TestRoundImportsOutsideChangeAndAdvises(t *testing.T) {
	g := newRig(t)
	id := g.target("helper", nil)
	g.sql(`UPDATE model SET system_prompt = 'You help. BETTER' WHERE id = 'helper'`)
	g.reg.Invalidate()
	g.wait(g.start(id).ID, "done") // the target was created before the change: version 0 has no scores to compare with
	page := g.page(id)
	if len(page.Versions) != 2 || page.Versions[0].Origin != "outside" || page.CurrentID != page.Versions[0].ID || !page.Versions[0].Applied ||
		page.Versions[1].Applied || page.Versions[0].Verdict != nil {
		t.Fatalf("%+v", page.Versions)
	}
	// a change back, now that the better version has scores: the rule would roll it back, but nothing is reverted
	g.sql(`UPDATE model SET system_prompt = 'You help less.' WHERE id = 'helper'`)
	g.wait(g.start(id).ID, "done")
	page = g.page(id)
	v := page.Versions[0]
	if v.Verdict == nil || v.Verdict.Keep || v.Verdict.Code != codeWorse || v.Status != "measured" || page.CurrentID != v.ID {
		t.Fatalf("%+v %+v", v, v.Verdict)
	}
	if n := g.count(`SELECT count(*) FROM model WHERE system_prompt = 'You help less.'`); n != 1 {
		t.Fatal("a person's change must stay")
	}
}

func TestRoundUsesSettingsAtStart(t *testing.T) {
	g := newRig(t)
	release := make(chan struct{})
	g.fake.block = nil
	g.fake.grade = func(string) string {
		<-release
		return `{"score": 2, "invented": false, "note": "ok"}`
	}
	id := g.target("helper", nil)
	round := g.start(id)
	g.settings(id, func(st *Settings) { st.JudgeModel, st.SpendLimit = "other", 20_000 })
	close(release)
	r := g.wait(round.ID, "done", "failed", "stopped")
	if r.Status != "done" || r.Settings.JudgeModel != "judge" || r.Settings.SpendLimit != 3_000_000 {
		t.Fatalf("%+v", r)
	}
	if n := g.count(`SELECT count(*) FROM eval_run WHERE judge_model = 'judge'`); n != 3 {
		t.Fatalf("%d runs with the judge of the start", n)
	}
}

func TestSpendingLimitStopsRound(t *testing.T) {
	g := newRig(t)
	g.fake.tokens = 6000
	// the first answers come back; one question never does, so the run is still going when the limit is reached
	g.fake.block = func(c call) bool { return c.Model == "base" && strings.Contains(c.User, "q-dev-4") }
	id := g.target("helper", func(st *Settings) { st.SpendLimit = 10_000 })
	r := g.wait(g.start(id).ID, "stopped", "done", "failed")
	if r.Status != "stopped" || r.Error != "spending_limit" || r.Spent < 10_000 {
		t.Fatalf("%+v", r)
	}
	deadline := time.Now().Add(10 * time.Second)
	for g.count(`SELECT count(*) FROM eval_run WHERE status = 'cancelled'`) != 1 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if n := g.count(`SELECT count(*) FROM eval_run WHERE status = 'cancelled'`); n != 1 || g.count(`SELECT count(*) FROM eval_run`) != 1 {
		t.Fatalf("the one run must be cancelled: %d", n)
	}
	time.Sleep(200 * time.Millisecond) // answers in flight when it was cancelled have arrived
	calls := len(g.fake.sent())
	time.Sleep(200 * time.Millisecond)
	if got := len(g.fake.sent()); got != calls {
		t.Fatalf("%d model calls after the stop", got-calls)
	}
}

func TestStopAndRestartEndAWorkingRound(t *testing.T) {
	g := newRig(t)
	g.fake.block = func(c call) bool { return c.Model == "base" }
	id := g.target("helper", nil)
	r := g.start(id)
	if code, b := g.do("DELETE", "/api/v1/improver/targets/"+id, ""); code != http.StatusConflict {
		t.Fatalf("a target with an open round was deleted: %d %s", code, b)
	}
	g.ok("POST", "/api/v1/improver/rounds/"+r.ID+"/stop", "", nil)
	g.wait(r.ID, "stopped")
	if code, _ := g.do("POST", "/api/v1/improver/rounds/"+r.ID+"/stop", ""); code != http.StatusConflict {
		t.Fatalf("stopping twice: %d", code)
	}
	r = g.start(id)
	if err := g.s.failInterrupted(context.Background()); err != nil { // what Mount does after a restart
		t.Fatal(err)
	}
	got, err := g.s.round(context.Background(), r.ID)
	if err != nil || got.Status != "failed" || !strings.Contains(got.Error, "restarted") {
		t.Fatalf("%+v %v", got, err)
	}
	g.s.interrupt(r.ID)
	g.s.wg.Wait()
	g.ok("DELETE", "/api/v1/improver/targets/"+id, "", nil)
	if n := g.count(`SELECT (SELECT count(*) FROM improver_version) + (SELECT count(*) FROM eval_run WHERE version_id IS NOT NULL)`); n != 0 {
		t.Fatalf("%d rows left after the target", n)
	}
}

func TestOneOpenRoundUnderConcurrentStarts(t *testing.T) {
	g := newRig(t)
	g.fake.block = func(c call) bool { return c.Model == "base" }
	g.sql(`INSERT INTO model (id, base_model_id, system_prompt) VALUES ('second', 'base', 'x')`)
	targets := []string{g.target("helper", nil), g.target("second", nil)}
	codes := make(chan int, 10)
	var wg sync.WaitGroup
	for i := range 10 {
		wg.Go(func() {
			code, _ := g.do("POST", "/api/v1/improver/targets/"+targets[i%2]+"/rounds", "")
			codes <- code
		})
	}
	wg.Wait()
	close(codes)
	got := map[int]int{}
	for c := range codes {
		got[c]++
	}
	if got[http.StatusCreated] != 1 || got[http.StatusConflict] != 9 {
		t.Fatalf("answers %v", got)
	}
	if n := g.count(`SELECT count(*) FROM improver_round`); n != 1 {
		t.Fatalf("%d rounds", n)
	}
}

func TestImproverRoutesAdminOnly(t *testing.T) {
	g := newRig(t)
	keys, err := secret.Derive(strings.Repeat("k", 32))
	if err != nil {
		t.Fatal(err)
	}
	g.sql(`INSERT INTO "user" (id, name, email, role) VALUES ('u2', 'Bo', 'bo@example.com', 'user')`)
	mux := &recorder{ServeMux: http.NewServeMux()}
	g.s.routes(mux, auth.New(g.pool, keys, g.st, false).Admin)
	if len(mux.patterns) < 7 {
		t.Fatalf("routes %v", mux.patterns)
	}
	token := func(id string) string {
		tok, err := auth.IssueSession(keys, id, 0, time.Hour)
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	for _, pattern := range mux.patterns {
		method, path, _ := strings.Cut(pattern, " ")
		path = strings.ReplaceAll(path, "{id}", "x")
		for who, want := range map[string]int{"": 401, token("u2"): 403, token("u1"): 0} {
			r := httptest.NewRequest(method, path, strings.NewReader(`{}`))
			if who != "" {
				r.Header.Set("Authorization", "Bearer "+who)
			}
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, r)
			switch {
			case want != 0 && w.Code != want:
				t.Errorf("%s: %d, want %d", pattern, w.Code, want)
			case want == 0 && (w.Code == 401 || w.Code == 403):
				t.Errorf("%s refused an admin: %d", pattern, w.Code)
			}
		}
	}
}

type recorder struct {
	*http.ServeMux
	patterns []string
}

func (r *recorder) Handle(pattern string, h http.Handler) {
	r.patterns = append(r.patterns, pattern)
	r.ServeMux.Handle(pattern, h)
}

func TestTargetWithWriteToolIsNotRun(t *testing.T) {
	g := newRig(t)
	g.withApp(provider{})
	id := g.target("helper", nil)
	code, b := g.do("POST", "/api/v1/improver/targets/"+id+"/rounds", "")
	if code != http.StatusConflict || !strings.Contains(string(b), "not_evaluable") || !strings.Contains(string(b), "app-server/app_tool") {
		t.Fatalf("%d %s", code, b)
	}
	if n := g.count(`SELECT (SELECT count(*) FROM improver_round) + (SELECT count(*) FROM eval_run)`); n != 0 {
		t.Fatalf("something ran: %d", n)
	}
}

// Everything a run of an assistant could leave behind.
const traces = `SELECT (SELECT count(*) FROM chat) + (SELECT count(*) FROM message) + (SELECT count(*) FROM file) + (SELECT count(*) FROM memory)
	+ (SELECT count(*) FROM scheduled_task) + (SELECT count(*) FROM pipeline_run) + (SELECT count(*) FROM knowledge_file)`

func TestEvaluationHasNoSideEffects(t *testing.T) {
	g := newRig(t)
	ran := &sync.Map{}
	g.withApp(provider{readOnly: true, ran: ran})
	g.sql(`INSERT INTO config (key, value) VALUES ('tools.spill_chars', '10'), ('chat.memory.enable', 'true')`)
	g.sql(`UPDATE "user" SET settings = '{"ui":{"memory":true}}' WHERE id = 'u1'`)
	g.fake.answer = func(c call) (string, string) { // the model tries the app's tool and one that writes
		if c.ToolResult == "" {
			return "", "app_tool"
		}
		return "RIGHT fact " + factRe.FindString(c.User), ""
	}
	before := g.count(traces)
	r := g.wait(g.start(g.target("helper", nil)).ID, "done", "failed")
	if r.Status != "done" {
		t.Fatalf("%+v", r)
	}
	if _, ok := ran.Load("ran"); !ok {
		t.Fatal("the read-only tool should have run")
	}
	if got := g.count(traces); got != before {
		t.Fatalf("evaluating left %d rows behind", got-before)
	}
	for _, c := range g.fake.sent() {
		if strings.Contains(c.System, "test run") {
			t.Fatalf("the answer is scored, so the prompt must read as a person's would: %q", c.System)
		}
		for _, name := range c.Tools {
			if strings.Contains(name, "memor") || name == "ask_user" {
				t.Fatalf("offered %s", name)
			}
		}
	}
}

func TestRoundOnFreshInstallWithOllama(t *testing.T) {
	g := newBareRig(t)
	g.sql(`INSERT INTO connection (id, kind, base_url) VALUES ('ollama', 'ollama', $1)`, g.url)
	g.sql(`INSERT INTO model (id, name, base_model_id, system_prompt) VALUES ('helper', 'Helper', 'local-base', 'You help.')`)
	g.sql(`INSERT INTO eval_set (id, name, cases) VALUES ('set1', 'Set one', $1)`, cases(""))
	var out struct{ ID string }
	g.ok("POST", "/api/v1/improver/targets", `{"kind":"assistant","ref":"helper","set_id":"set1"}`, &out)
	r := g.wait(g.start(out.ID).ID, "done", "awaiting_version", "failed")
	if r.Status == "failed" || r.Settings.JudgeModel != "local-base" || r.Settings.ImproverModel != "local-base" {
		t.Fatalf("%+v", r)
	}
	if v := g.page(out.ID).Versions; v[len(v)-1].Test.Runs != 2 {
		t.Fatalf("%+v", v)
	}
}

func TestLocalTargetStaysLocal(t *testing.T) {
	g := newRig(t)
	g.sql(`INSERT INTO connection (id, kind, base_url) VALUES ('loc', 'ollama', $1)`, g.url)
	g.sql(`INSERT INTO model (id, base_model_id, system_prompt) VALUES ('private', 'local-base', 'x')`)
	g.reg.Invalidate()
	var out struct{ ID string }
	g.ok("POST", "/api/v1/improver/targets", `{"kind":"assistant","ref":"private","set_id":"set1"}`, &out)
	hosted := g.target("helper", nil)
	for _, c := range []struct {
		target string
		change func(*Settings)
	}{
		{out.ID, func(st *Settings) { st.ModelsAllowed = []string{"local-base", "other"} }},
		{out.ID, func(st *Settings) { st.JudgeModel = "judge" }},
		{out.ID, func(st *Settings) { st.ImproverModel = "improver" }},
		{hosted, func(st *Settings) { st.ModelsAllowed = []string{"base", "local-base"} }}, // judge and improver are hosted
	} {
		page := g.page(c.target)
		c.change(&page.Settings)
		b, _ := json.Marshal(map[string]any{"set_id": page.SetID, "settings": page.Settings})
		if code, body := g.do("PUT", "/api/v1/improver/targets/"+c.target, string(b)); code != http.StatusBadRequest || !strings.Contains(string(body), "local") {
			t.Errorf("accepted %s: %d %s", b, code, body)
		}
	}
	// a task model on a hosted server cannot sneak in as the default for a hosted target that allows a local model
	g.sql(`UPDATE improver_target SET settings = jsonb_set(jsonb_set(settings, '{models_allowed}', '["base","local-base"]'), '{judge_model}', '""') WHERE id = $1`, hosted)
	g.sql(`INSERT INTO config (key, value) VALUES ('tasks.model_external', '"judge"')`)
	if code, b := g.do("POST", "/api/v1/improver/targets/"+hosted+"/rounds", ""); code != http.StatusBadRequest {
		t.Fatalf("%d %s", code, b)
	}
}
