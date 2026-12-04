package distill

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/secret"
	"github.com/cdmx-in/kera/internal/settings"
)

func TestRunAnswersAndJudges(t *testing.T) {
	g := newRig(t)
	g.set("s1", [3]string{"What is alpha?", "alpha", "dev"}, [3]string{"What is gamma?", "WRONG", "dev"}, [3]string{"What is beta?", "beta", "test"})
	j := g.job(`{"name":"j","teacher_model":"local","judge_model":"local","source":{"kind":"set","set_id":"s1"}}`)
	if j.Status != "draft" || j.Total != 2 || j.Locality != "private" || j.Source.SetName != "s1" || j.Settings.Parallel != 4 || j.Settings.ValPercent != 10 {
		t.Fatalf("%+v", j)
	}
	if n := g.examples(j.ID, ""); len(n) != 2 || n[0].Answer != "" {
		t.Fatalf("rows are made at create time, only the dev questions: %+v", n)
	}
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/start", "", nil)
	j = g.wait(j.ID, "review", "failed")
	if j.Status != "review" || j.Done != 2 || j.Counts.Pending != 1 || j.Counts.Dropped != 1 || j.Tokens != 2*15+2*4 {
		t.Fatalf("%+v", j)
	}
	ex := g.examples(j.ID, "")
	// the judged-wrong answer is dropped at once (drop_below 1), the right one waits for a person
	if ex[0].Answer != "A: What is alpha?" || ex[0].Status != "pending" || *ex[0].JudgeScore != 2 || ex[1].Status != "dropped" || *ex[1].JudgeScore != 0 {
		t.Fatalf("%+v", ex)
	}
	for _, m := range g.fm.asked {
		if strings.Contains(m, "beta") {
			t.Fatal("a test question was asked")
		}
	}
}

func TestNoJudgeWithoutReference(t *testing.T) {
	g := newRig(t)
	j := g.job(`{"name":"j","teacher_model":"local","judge_model":"local","source":{"kind":"paste","text":"one\ntwo"}}`)
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/start", "", nil)
	j = g.wait(j.ID, "review", "failed")
	if j.Status != "review" || g.fm.judged != 0 || j.Counts.Pending != 2 {
		t.Fatalf("%+v judged %d", j, g.fm.judged)
	}
}

func TestCancel(t *testing.T) {
	g := newRig(t)
	g.fm.block = make(chan struct{})
	j := g.job(paste("j", "one", "two"))
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/start", "", nil)
	for end := time.Now().Add(5 * time.Second); g.fm.askedCount() == 0 && time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
	}
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/cancel", "", nil)
	j = g.wait(j.ID, "cancelled", "failed")
	if j.Status != "cancelled" || j.Done != 0 {
		t.Fatalf("%+v", j)
	}
	// a cancelled job resumes
	g.fm.mu.Lock()
	g.fm.block = nil
	g.fm.mu.Unlock()
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/start", "", nil)
	if j = g.wait(j.ID, "review", "failed"); j.Status != "review" || j.Done != 2 {
		t.Fatalf("%+v", j)
	}
}

func TestResumeSkipsPaidRows(t *testing.T) {
	g := newRig(t)
	g.fm.fail["b"] = errors.New("provider said no")
	j := g.job(`{"name":"j","teacher_model":"local","settings":{"parallel":1},"source":{"kind":"paste","text":"a\nb\nc"}}`)
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/start", "", nil)
	j = g.wait(j.ID, "review", "failed")
	if j.Status != "failed" || j.Done != 2 || !strings.Contains(j.Error, "1 of 3") || !strings.Contains(j.Error, "provider said no") {
		t.Fatalf("%+v", j)
	}
	// an unanswered row cannot be kept
	un := g.examples(j.ID, "")[1]
	if code, b := g.do("PATCH", "/api/v1/distill/examples/"+un.ID, `{"status":"kept"}`); code != http.StatusBadRequest || !strings.Contains(string(b), `"field":"status"`) {
		t.Fatalf("%d %s", code, b)
	}
	g.fm.mu.Lock()
	delete(g.fm.fail, "b")
	g.fm.asked = nil
	g.fm.mu.Unlock()
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/start", "", nil)
	j = g.wait(j.ID, "review", "failed")
	if j.Status != "review" || j.Done != 3 || j.Error != "" {
		t.Fatalf("%+v", j)
	}
	if strings.Join(g.fm.asked, ",") != "b" {
		t.Fatalf("the resume asked %v, want only b", g.fm.asked)
	}
}

func TestSpendLimitStopsAndCanBeRaised(t *testing.T) {
	g := newRig(t)
	g.fm.tokens = 5995 // 6000 an answer
	j := g.job(`{"name":"j","teacher_model":"local","settings":{"parallel":1,"spend_limit":10000},"source":{"kind":"paste","text":"a\nb\nc"}}`)
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/start", "", nil)
	j = g.wait(j.ID, "review", "failed")
	if j.Status != "failed" || !strings.Contains(j.Error, "spend limit") || j.Done != 2 || g.fm.askedCount() != 2 || j.Tokens != 12000 {
		t.Fatalf("%+v asked %d", j, g.fm.askedCount())
	}
	// nothing to go on with: no limit, the same limit as the tokens spent, or one below the server's minimum
	for _, body := range []string{``, `{"spend_limit":12000}`, `{"spend_limit":5}`} {
		if code, b := g.do("POST", "/api/v1/distill/jobs/"+j.ID+"/start", body); code != http.StatusBadRequest || !strings.Contains(string(b), `"field":"spend_limit"`) {
			t.Fatalf("start %q: %d %s", body, code, b)
		}
	}
	// the limit can be raised when starting again; the paid answers are not asked again
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/start", `{"spend_limit":100000}`, nil)
	j = g.wait(j.ID, "review", "failed")
	if j.Status != "review" || j.Done != 3 || g.fm.askedCount() != 3 || j.Settings.SpendLimit != 100000 {
		t.Fatalf("%+v asked %d", j, g.fm.askedCount())
	}
}

func TestRestartFailsRunningJobsAndKeepsAnswers(t *testing.T) {
	g := newRig(t)
	j := g.job(paste("j", "a", "b"))
	g.sql(`UPDATE distill_job SET status = 'running' WHERE id = $1`, j.ID)
	g.sql(`UPDATE distill_example SET answer = 'kept answer' WHERE job_id = $1 AND position = 0`, j.ID)
	if err := g.s.st.failUnfinished(context.Background()); err != nil {
		t.Fatal(err)
	}
	j = g.get(j.ID)
	if j.Status != "failed" || !strings.Contains(j.Error, "restarted") || g.examples(j.ID, "")[0].Answer != "kept answer" {
		t.Fatalf("%+v", j)
	}
}

func TestOneOpenJob(t *testing.T) {
	g := newRig(t)
	imp := `{"name":"i","source":{"kind":"import","jsonl":"{\"question\":\"q1\",\"answer\":\"a1\"}"}}`
	first := g.job(imp)
	if first.Status != "review" || first.Done != 1 || first.TeacherModel != "" {
		t.Fatalf("%+v", first)
	}
	if code, _ := g.do("POST", "/api/v1/distill/jobs", imp); code != http.StatusConflict {
		t.Fatalf("a second open job: %d", code)
	}
	d := g.job(paste("d", "x")) // a draft is not open
	if code, b := g.do("POST", "/api/v1/distill/jobs/"+d.ID+"/start", ""); code != http.StatusConflict || !strings.Contains(string(b), "open") {
		t.Fatalf("%d %s", code, b)
	}
	if code, _ := g.do("POST", "/api/v1/distill/jobs/"+first.ID+"/start", ""); code != http.StatusConflict {
		t.Fatalf("an import cannot be started: %d", code)
	}
	g.ok("DELETE", "/api/v1/distill/jobs/"+first.ID, "", nil)
	g.ok("POST", "/api/v1/distill/jobs/"+d.ID+"/start", "", nil)
}

func TestSettingsValidated(t *testing.T) {
	g := newRig(t)
	for field, st := range map[string]string{"spend_limit": `{"spend_limit":5}`, "settings": `{"parallel":9}`} {
		g.refused(`{"name":"j","teacher_model":"local","settings":`+st+`,"source":{"kind":"paste","text":"a"}}`, field)
	}
	g.refused(`{"name":"j","teacher_model":"local","settings":{"drop_below":3},"source":{"kind":"paste","text":"a"}}`, "settings")
	g.refused(`{"name":"j","teacher_model":"local","settings":{"val_percent":51},"source":{"kind":"paste","text":"a"}}`, "settings")
	g.refused(`{"name":"","teacher_model":"local","source":{"kind":"paste","text":"a"}}`, "name")
	g.refused(`{"name":"j","source":{"kind":"paste","text":"a"}}`, "teacher_model")
	g.refused(`{"name":"j","teacher_model":"local","source":{"kind":"paste","text":"  \n "}}`, "source")
	g.refused(`{"name":"j","teacher_model":"local","source":{"kind":"chats"}}`, "source")
	g.refused(`{"name":"j","teacher_model":"local","source":{"kind":"import","jsonl":"{\"question\":\"q\"}"}}`, "source")
	var n struct {
		Settings     Settings `json:"settings"`
		MinExamples  int      `json:"min_examples"`
		MaxQuestions int      `json:"max_questions"`
	}
	g.ok("GET", "/api/v1/distill/new", "", &n)
	if n.Settings != defaultSettings() || n.MinExamples != 200 || n.MaxQuestions != maxQuestions {
		t.Fatalf("%+v", n)
	}
}

func TestLeakageGuardAcrossSources(t *testing.T) {
	g := newRig(t)
	g.set("split", [3]string{"Dev one?", "", "dev"}, [3]string{"What is the held-out beta?", "", "test"})
	g.set("unsplit", [3]string{"How do I reset my password?", "", ""})
	// an unsplit set cannot be a source, and neither can one without test questions
	g.refused(`{"name":"j","teacher_model":"local","source":{"kind":"set","set_id":"unsplit"}}`, "source")
	g.set("devonly", [3]string{"Only dev?", "", "dev"})
	g.refused(`{"name":"j","teacher_model":"local","source":{"kind":"set","set_id":"devonly"}}`, "source")
	g.refused(`{"name":"j","teacher_model":"local","source":{"kind":"set","set_id":"nope"}}`, "source")

	// paste: a test question, an unsplit question (with other case and punctuation), a paraphrase, a clean one
	var out struct {
		Job
		Removed int `json:"removed"`
	}
	g.ok("POST", "/api/v1/distill/jobs", paste("p", "what is the HELD-OUT beta", "how do i reset my password", "How can I reset a password?", "Something else entirely"), &out)
	if out.Removed != 2 || out.Total != 2 || out.Flagged != 1 {
		t.Fatalf("%+v", out)
	}
	ex := g.examples(out.ID, "flagged=1")
	if len(ex) != 1 || ex[0].Question != "How can I reset a password?" || len(ex[0].Flags) != 1 || ex[0].Flags[0] != FlagNearTest {
		t.Fatalf("%+v", ex)
	}
	if n := len(g.examples(out.ID, "")); n != 2 {
		t.Fatalf("%d rows", n)
	}
	g.ok("DELETE", "/api/v1/distill/jobs/"+out.ID, "", nil)

	// a set source: only dev cases, and a dev case equal to a test case elsewhere is removed too
	g.set("other", [3]string{"Dev two?", "", "dev"}, [3]string{"What is the held-out beta?", "", "dev"}, [3]string{"Test two?", "", "test"})
	g.ok("POST", "/api/v1/distill/jobs", `{"name":"s","teacher_model":"local","source":{"kind":"set","set_id":"other"}}`, &out)
	if out.Removed != 1 || out.Total != 1 {
		t.Fatalf("%+v", out)
	}
	g.ok("DELETE", "/api/v1/distill/jobs/"+out.ID, "", nil)

	// an import is checked the same way, and a job whose questions are all held out is refused
	g.ok("POST", "/api/v1/distill/jobs", `{"name":"i","source":{"kind":"import","jsonl":"{\"question\":\"What is the held-out beta?\",\"answer\":\"x\"}\n{\"question\":\"Fine?\",\"answer\":\"y\"}"}}`, &out)
	if out.Removed != 1 || out.Total != 1 || out.Status != "review" {
		t.Fatalf("%+v", out)
	}
	g.ok("DELETE", "/api/v1/distill/jobs/"+out.ID, "", nil)
	g.refused(`{"name":"i","source":{"kind":"import","jsonl":"{\"question\":\"what is the held out beta\",\"answer\":\"x\"}"}}`, "source")

	// the guard is a function the fine-tuning module can call
	gd, err := LoadGuard(context.Background(), g.pool)
	if err != nil {
		t.Fatal(err)
	}
	for q, want := range map[string]Verdict{"Dev one?": {}, "TEST two?": {Blocked: true}, "reset my password how do I": {Near: true}, "": {}} {
		if got := gd.Check(q); got != want {
			t.Errorf("%q: %+v, want %+v", q, got, want)
		}
	}
}

func TestLocality(t *testing.T) {
	g := newRig(t)
	body := func(teacher, judge, declared string) string {
		b, _ := json.Marshal(map[string]any{"name": "j", "teacher_model": teacher, "judge_model": judge,
			"source": map[string]any{"kind": "paste", "text": "a", "declared": declared}})
		return string(b)
	}
	g.refused(body("cloud", "", ""), "teacher_model")
	g.refused(body("cloud", "", "private"), "teacher_model")
	g.refused(body("local", "cloud", ""), "judge_model")
	g.refused(body("nope", "", ""), "teacher_model")
	g.refused(body("local", "nope", "public"), "judge_model")
	if n := g.count(`SELECT count(*) FROM distill_job`); n != 0 {
		t.Fatalf("%d jobs after refusals", n)
	}
	// the admin may declare the questions public; the server records it
	j := g.job(body("cloud", "cloud", "public"))
	if j.Locality != "public" {
		t.Fatalf("%+v", j)
	}
	g.ok("DELETE", "/api/v1/distill/jobs/"+j.ID, "", nil)
	if j = g.job(body("local", "local2", "")); j.Locality != "private" {
		t.Fatalf("%+v", j)
	}
	// a model that has since moved to a hosted connection stops a private job from starting
	g.fm.mu.Lock()
	g.fm.local["local"] = false
	g.fm.mu.Unlock()
	if code, b := g.do("POST", "/api/v1/distill/jobs/"+j.ID+"/start", ""); code != http.StatusBadRequest || !strings.Contains(string(b), `"field":"teacher_model"`) {
		t.Fatalf("%d %s", code, b)
	}
	if g.fm.askedCount() != 0 {
		t.Fatal("a hosted model was asked about private questions")
	}
	// the client cannot set the locality of a job
	g.refused(`{"name":"j","teacher_model":"cloud","locality":"public","source":{"kind":"paste","text":"a"}}`, "teacher_model")
}

func TestReviewFinishAndExport(t *testing.T) {
	g := newRig(t)
	j := g.job(`{"name":"gold","settings":{"val_percent":0},"source":{"kind":"import","declared":"public","jsonl":"{\"question\":\"What is 1?\",\"answer\":\"One.\"}\n\n{\"question\":\"What is 2?\",\"answer\":\"Two <b> & \\\"2\\\".\",\"reference\":\"2\"}\n{\"question\":\"What is 3?\",\"answer\":\"Three.\"}"}}`)
	if j.Locality != "public" || j.Total != 3 || j.Counts.Pending != 3 {
		t.Fatalf("%+v", j)
	}
	if code, b := g.do("POST", "/api/v1/distill/jobs/"+j.ID+"/finish", ""); code != http.StatusBadRequest || !strings.Contains(string(b), "nothing_kept") {
		t.Fatalf("0 kept: %d %s", code, b)
	}
	ex := g.examples(j.ID, "")
	patch := func(i int, body string) Example {
		var e Example
		g.ok("PATCH", "/api/v1/distill/examples/"+ex[i].ID, body, &e)
		return e
	}
	patch(0, `{"status":"kept"}`)
	if e := patch(1, `{"status":"kept","answer":"Two."}`); !e.Edited || e.Answer != "Two." {
		t.Fatalf("%+v", e)
	}
	if e := patch(0, `{"answer":"One."}`); e.Edited {
		t.Fatalf("the same text is not an edit: %+v", e)
	}
	patch(2, `{"status":"dropped"}`)
	if code, _ := g.do("PATCH", "/api/v1/distill/examples/"+ex[0].ID, `{"status":"maybe"}`); code != http.StatusBadRequest {
		t.Fatalf("bad status: %d", code)
	}
	if code, _ := g.do("PATCH", "/api/v1/distill/examples/"+ex[0].ID, `{"answer":" "}`); code != http.StatusBadRequest {
		t.Fatalf("empty answer: %d", code)
	}
	if kept := g.examples(j.ID, "status=kept"); len(kept) != 2 {
		t.Fatalf("%+v", kept)
	}

	golden := `{"messages":[{"role":"user","content":"What is 1?"},{"role":"assistant","content":"One."}],"split":"train"}` + "\n" +
		`{"messages":[{"role":"user","content":"What is 2?"},{"role":"assistant","content":"Two."}],"split":"train"}` + "\n"
	export := func() string {
		r := httptest.NewRequest("GET", "/api/v1/distill/jobs/"+j.ID+"/export", nil)
		r = r.WithContext(g.ctx())
		w := httptest.NewRecorder()
		g.mux.ServeHTTP(w, r)
		if w.Code != 200 || w.Header().Get("Content-Type") != "application/x-ndjson" || !strings.Contains(w.Header().Get("Content-Disposition"), "attachment") {
			t.Fatalf("%d %v", w.Code, w.Header())
		}
		return w.Body.String()
	}
	if got := export(); got != golden { // allowed in review
		t.Fatalf("export\n%s\nwant\n%s", got, golden)
	}

	var done Job
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/finish", "", &done)
	if done.Status != "done" {
		t.Fatalf("%+v", done)
	}
	for _, e := range g.examples(j.ID, "status=kept") {
		if e.Split != "train" {
			t.Fatalf("split %+v", e)
		}
	}
	if g.examples(j.ID, "status=dropped")[0].Split != "" {
		t.Fatal("a dropped example got a split")
	}
	if got := export(); got != golden {
		t.Fatalf("export after finish\n%s", got)
	}
	if code, _ := g.do("PATCH", "/api/v1/distill/examples/"+ex[0].ID, `{"status":"dropped"}`); code != http.StatusConflict {
		t.Fatalf("a finished job is frozen: %d", code)
	}
	if code, _ := g.do("POST", "/api/v1/distill/jobs/"+j.ID+"/finish", ""); code != http.StatusConflict {
		t.Fatalf("finish twice: %d", code)
	}

	// the export is audited with counts and the job's name, never with any text
	var meta, target string
	if err := g.pool.QueryRow(context.Background(), `SELECT meta::text, target_label FROM audit_event WHERE action = 'distill.export' ORDER BY at LIMIT 1`).Scan(&meta, &target); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(meta, `"examples": 2`) || !strings.Contains(meta, `"train": 2`) || target != "gold" {
		t.Fatalf("%s %s", meta, target)
	}
	var all string
	if err := g.pool.QueryRow(context.Background(), `SELECT COALESCE(string_agg(meta::text || target_label, ' '), '') FROM audit_event`).Scan(&all); err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"What is", "One.", "Two.", "Three"} {
		if strings.Contains(all, text) {
			t.Fatalf("the audit log holds message text %q: %s", text, all)
		}
	}
}

func TestSplitIsDeterministicAndFollowsTheShare(t *testing.T) {
	g := newRig(t)
	var lines []string
	for i := range 40 {
		lines = append(lines, `{"question":"Question number `+string(rune('a'+i%26))+string(rune('a'+i/26))+`?","answer":"x"}`)
	}
	j := g.job(`{"name":"j","settings":{"val_percent":50},"source":{"kind":"import","jsonl":` + string(must(json.Marshal(strings.Join(lines, "\n")))) + `}}`)
	for _, e := range g.examples(j.ID, "") {
		g.ok("PATCH", "/api/v1/distill/examples/"+e.ID, `{"status":"kept"}`, nil)
	}
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/finish", "", nil)
	val := 0
	for _, e := range g.examples(j.ID, "") {
		if e.Split != splitOf(e.ID, 50) {
			t.Fatalf("%+v", e)
		}
		if e.Split == "val" {
			val++
		}
	}
	if val < 5 || val > 35 {
		t.Fatalf("%d of 40 in val", val)
	}
	if splitOf("x", 0) != "train" || splitOf("x", 50) != splitOf("x", 50) {
		t.Fatal("split")
	}
}

func must(b []byte, err error) []byte {
	if err != nil {
		panic(err)
	}
	return b
}

func TestExportLeavesOutQuestionsHeldOutSinceThen(t *testing.T) {
	g := newRig(t)
	j := g.job(`{"name":"j","source":{"kind":"import","jsonl":"{\"question\":\"Fine?\",\"answer\":\"a\"}\n{\"question\":\"Later held out?\",\"answer\":\"b\"}"}}`)
	for _, e := range g.examples(j.ID, "") {
		g.ok("PATCH", "/api/v1/distill/examples/"+e.ID, `{"status":"kept"}`, nil)
	}
	g.set("late", [3]string{"Later held out?", "", "test"}, [3]string{"x?", "", "dev"})
	r := httptest.NewRequest("GET", "/api/v1/distill/jobs/"+j.ID+"/export", nil)
	w := httptest.NewRecorder()
	g.mux.ServeHTTP(w, r.WithContext(g.ctx()))
	if strings.Count(w.Body.String(), "\n") != 1 || strings.Contains(w.Body.String(), "Later") {
		t.Fatalf("%s", w.Body.String())
	}
}

func TestRoutesAreAdminOnly(t *testing.T) {
	g := newRig(t)
	keys, err := secret.Derive(strings.Repeat("k", 32))
	if err != nil {
		t.Fatal(err)
	}
	g.sql(`INSERT INTO "user" (id, name, email, role) VALUES ('a1', 'Al', 'al@example.com', 'admin'), ('u2', 'Bo', 'bo@example.com', 'user')`)
	mux := http.NewServeMux()
	var patterns []string
	g.s.routes(recorder{mux, &patterns}, auth.New(g.pool, keys, settings.New(g.pool), false).Admin)
	if len(patterns) != 11 {
		t.Fatalf("routes %v", patterns)
	}
	token := func(id string) string {
		tok, err := auth.IssueSession(keys, id, 0, time.Hour)
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	for _, pattern := range patterns {
		method, path, _ := strings.Cut(pattern, " ")
		path = strings.ReplaceAll(path, "{id}", "x")
		for who, want := range map[string]int{"": 401, token("u2"): 403, token("a1"): 0} {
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
	// the happy path as a signed-in admin
	r := httptest.NewRequest("POST", "/api/v1/distill/jobs", strings.NewReader(`{"name":"j","source":{"kind":"import","jsonl":"{\"question\":\"q\",\"answer\":\"a\"}"}}`))
	r.Header.Set("Authorization", "Bearer "+token("a1"))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != http.StatusCreated {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
}

type recorder struct {
	*http.ServeMux
	patterns *[]string
}

func (r recorder) Handle(pattern string, h http.Handler) {
	*r.patterns = append(*r.patterns, pattern)
	r.ServeMux.Handle(pattern, h)
}
