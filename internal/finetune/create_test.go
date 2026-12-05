package finetune

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/secret"
	"github.com/cdmx-in/kera/internal/settings"
)

func TestNewListsStudentsAndPresets(t *testing.T) {
	g := newRig(t)
	var out struct {
		Students      []Student `json:"students"`
		Presets       []Preset  `json:"presets"`
		KeraURL       string    `json:"kera_url"`
		TrainerImage  string    `json:"trainer_image"`
		MinExamples   int       `json:"min_examples"`
		OverridePhase string    `json:"override_phrase"`
	}
	g.ok("GET", "/api/v1/finetune/new", "", &out)
	if len(out.Students) < 2 || len(out.Presets) != 3 || out.KeraURL != "https://kera.example.com" || out.MinExamples != 200 ||
		out.OverridePhase != OverridePhrase || !strings.HasPrefix(out.TrainerImage, "ghcr.io/cdmx-in/kera-trainer:") {
		t.Fatalf("%+v", out)
	}
	for _, s := range out.Students {
		if s.ID == "" || s.HFID == "" || s.OllamaBase == "" || s.ParamsB <= 0 || s.VRAMGB <= 0 || s.Note == "" || s.VRAMGB > 24 {
			t.Errorf("incomplete student %+v", s)
		}
	}
	for _, p := range out.Presets {
		if p.Rank <= 0 || p.Alpha <= 0 || p.Epochs <= 0 || p.LR <= 0 || p.MaxSeqLen <= 0 || p.Label == "" || p.Description == "" {
			t.Errorf("incomplete preset %+v", p)
		}
	}
	if trainerImage("v1.12.0") != "ghcr.io/cdmx-in/kera-trainer:v1.12.0" || !strings.HasSuffix(trainerImage("v1.12.0-3-gabc-dirty"), ":latest") {
		t.Fatal("image tag")
	}
}

// A new job: its counts, its command with the token, and the token stored as a hash only.
func TestCreateJobAndItsToken(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	if c.Status != "waiting" || c.Where != "remote" || c.Locality != "public" || c.Examples.Train != 10 || c.Examples.Val != 2 || c.Blocked != 0 ||
		c.AdapterOnly || c.DistillJobName != "Dataset d1" || c.AssistantID != "assist" || c.EvalSetID != "es1" || c.PrivateRide || c.Trainer.Connected {
		t.Fatalf("%+v", c.Job)
	}
	if len(c.Token) != 64 {
		t.Fatalf("token %q", c.Token)
	}
	want := "docker run --rm --gpus all -e KERA_URL=https://kera.example.com -e KERA_JOB=" + c.ID + " -e KERA_TOKEN=" + c.Token + " " + g.s.image
	if c.Command != want {
		t.Fatalf("command %q", c.Command)
	}
	// only the hash is stored; the job as read again has no token
	if h := g.str(`SELECT token_hash FROM finetune_job WHERE id = $1`, c.ID); h != hashToken(c.Token) || strings.Contains(h, c.Token) {
		t.Fatalf("stored %q", h)
	}
	code, b := g.do("GET", "/api/v1/finetune/jobs/"+c.ID, "")
	if code != 200 || strings.Contains(string(b), c.Token) || strings.Contains(string(b), `"token"`) || strings.Contains(string(b), `"command"`) {
		t.Fatalf("%d %s", code, b)
	}
	code, b = g.do("GET", "/api/v1/finetune/jobs", "")
	if code != 200 || strings.Contains(string(b), c.Token) {
		t.Fatalf("list %d %s", code, b)
	}
	exp := g.str(`SELECT (token_expires_at - now())::text FROM finetune_job WHERE id = $1`, c.ID)
	if !strings.HasPrefix(exp, "23:59:") && !strings.HasPrefix(exp, "1 day") && !strings.HasPrefix(exp, "24:00") {
		t.Fatalf("expires in %s", exp)
	}
}

func TestCreateRefusesBadRequests(t *testing.T) {
	g := newRig(t)
	g.refused(map[string]any{"name": " "}, "name")
	g.refused(map[string]any{"student": "gpt"}, "student")
	g.refused(map[string]any{"preset": "max"}, "preset")
	g.refused(map[string]any{"where": "host"}, "where")
	g.refused(map[string]any{"where": "moon"}, "where")
	g.refused(map[string]any{"distill_job_id": "nope"}, "distill_job_id")
	g.refused(map[string]any{"eval_set_id": "nope"}, "eval_set_id")
	g.refused(map[string]any{"assistant_id": "judge-local"}, "assistant_id") // a model, not an assistant
	g.refused(map[string]any{"assistant_id": "nope"}, "assistant_id")
	g.sql(`UPDATE distill_job SET status = 'review' WHERE id = 'd1'`)
	g.refused(nil, "distill_job_id")
	g.sql(`UPDATE distill_job SET status = 'done' WHERE id = 'd1'`)
	// an eval set without a test split cannot judge anything
	g.sql(`INSERT INTO eval_set (id, name, cases) VALUES ('nosplit', 'No split', '[{"id":"a","q":"x?","ref":"r","facts":[["k"]],"answerable":true}]')`)
	g.refused(map[string]any{"eval_set_id": "nosplit"}, "eval_set_id")
	// no judge
	g.fm.task = ""
	g2 := g
	g2.s.Setting = func(context.Context, string) string { return "" }
	g.refused(nil, "assistant_id")
	if n := g.count(`SELECT count(*) FROM finetune_job`); n != 0 {
		t.Fatalf("%d jobs after refusals", n)
	}
}

// Private data goes to a remote trainer only with the typed phrase; it is audited as its own event, without the data.
func TestPrivateDataNeedsTheTypedPhrase(t *testing.T) {
	g := newRig(t)
	g.distill("priv", "private", 5, 1)
	for _, o := range []string{"", "yes", strings.ToLower(OverridePhrase), OverridePhrase + " "} {
		g.refused(map[string]any{"distill_job_id": "priv", "override": o}, "override")
	}
	if g.count(`SELECT count(*) FROM audit_event WHERE action = 'finetune.private_override'`) != 0 {
		t.Fatal("an audit event for a refused override")
	}
	c := g.create(map[string]any{"distill_job_id": "priv", "override": OverridePhrase})
	if !c.PrivateRide || c.Locality != "private" || c.Examples.Train != 5 {
		t.Fatalf("%+v", c.Job)
	}
	if n := g.count(`SELECT count(*) FROM audit_event WHERE action = 'finetune.private_override' AND target_id = $1 AND actor_id = 'admin1'`, c.ID); n != 1 {
		t.Fatalf("%d override events", n)
	}
	if n := g.count(`SELECT count(*) FROM audit_event WHERE action = 'finetune.create' AND target_id = $1 AND (meta->>'private_override')::boolean`, c.ID); n != 1 {
		t.Fatalf("%d create events marked", n)
	}
	// public data needs no phrase and is not flagged
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/cancel", "", nil)
	if p := g.create(map[string]any{"override": "ignored"}); p.PrivateRide {
		t.Fatalf("%+v", p.Job)
	}
	// a private dataset is judged by a local model only
	g.ok("POST", "/api/v1/finetune/jobs/"+g.latest()+"/cancel", "", nil)
	g.s.Setting = func(context.Context, string) string { return "judge-cloud" }
	g.refused(map[string]any{"distill_job_id": "priv", "override": OverridePhrase}, "assistant_id")
}

func (g *rig) latest() string {
	return g.str(`SELECT id FROM finetune_job ORDER BY created_at DESC LIMIT 1`)
}

// The leakage guard runs again when the job is made and when the trainer asks for the data.
func TestLeakageGuardRunsAgain(t *testing.T) {
	g := newRig(t)
	// a test question that now equals two kept questions
	g.sql(`UPDATE eval_set SET cases = cases || '[{"id":"late","q":"secret question d1 train 0","ref":"r","facts":[["k"]],"answerable":true,"split":"test"},{"id":"late2","q":"SECRET-QUESTION d1 val 1","ref":"r","facts":[["k"]],"answerable":true,"split":"test"}]'::jsonb WHERE id = 'es1'`)
	c := g.create(nil)
	if c.Blocked != 2 || c.Examples.Train != 9 || c.Examples.Val != 1 {
		t.Fatalf("%+v", c)
	}
	code, b := g.tr("GET", tp(c.ID, "/dataset"), c.Token, nil, nil)
	if code != 200 || strings.Contains(string(b), "train 0") || strings.Contains(string(b), "val 1") || strings.Count(string(b), "\n") != 10 {
		t.Fatalf("%d %d lines\n%s", code, strings.Count(string(b), "\n"), b)
	}
	// one more question becomes held out after the job was made: the trainer is not sent it, and the page's counts follow
	g.sql(`UPDATE eval_set SET cases = cases || '[{"id":"later","q":"SECRET-QUESTION d1 train 3","ref":"r","facts":[["k"]],"answerable":true,"split":"test"}]'::jsonb WHERE id = 'es1'`)
	code, b = g.tr("GET", tp(c.ID, "/dataset"), c.Token, nil, nil)
	if code != 200 || strings.Contains(string(b), "train 3") || strings.Count(string(b), "\n") != 9 {
		t.Fatalf("%d %s", code, b)
	}
	if j := g.get(c.ID); j.Blocked != 3 || j.Examples.Train != 8 || j.Examples.Val != 1 {
		t.Fatalf("%+v", j)
	}
	// every kept question held out: no job
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/cancel", "", nil)
	var cases []map[string]any
	for i := range 10 {
		cases = append(cases, map[string]any{"id": "x" + string(rune('a'+i)), "q": "SECRET-QUESTION d1 train " + string(rune('0'+i)), "ref": "r", "facts": [][]string{{"k"}}, "answerable": true, "split": "test"})
	}
	for i := range 2 {
		cases = append(cases, map[string]any{"id": "v" + string(rune('a'+i)), "q": "SECRET-QUESTION d1 val " + string(rune('0'+i)), "ref": "r", "facts": [][]string{{"k"}}, "answerable": true, "split": "test"})
	}
	raw, _ := json.Marshal(cases)
	g.sql(`UPDATE eval_set SET cases = $1 WHERE id = 'es1'`, raw)
	g.refused(nil, "distill_job_id")
}

func TestOnlyOneOpenJob(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	code, b := g.do("POST", "/api/v1/finetune/jobs", body(nil))
	if code != http.StatusConflict || !strings.Contains(string(b), "another fine-tune is open") {
		t.Fatalf("%d %s", code, b)
	}
	// a job that ended makes room, and so does one whose token ran out unused
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/cancel", "", nil)
	c = g.create(nil)
	g.sql(`UPDATE finetune_job SET token_expires_at = now() - interval '1 minute' WHERE id = $1`, c.ID)
	c2 := g.create(nil)
	if j := g.get(c.ID); j.Status != "failed" || !strings.Contains(j.Error, "token expired") {
		t.Fatalf("%+v", j)
	}
	g.sql(`UPDATE finetune_job SET status = 'ready' WHERE id = $1`, c2.ID) // ready is not open
	g.create(nil)
}

// A restart fails what was running; a job still waiting for its trainer, and a ready one, stay as they are.
func TestRestartSweep(t *testing.T) {
	g := newRig(t)
	for _, st := range []string{"training", "uploading", "registering", "evaluating"} {
		c := g.create(nil)
		g.sql(`UPDATE finetune_job SET status = $2 WHERE id = $1`, c.ID, st)
		g.s.removeStaged(c.ID)
		dir := g.s.stagingDir(c.ID)
		g.sql(`UPDATE finetune_job SET message = 'x' WHERE id = $1`, c.ID)
		if err := mkfile(dir + "/artifact.bin"); err != nil {
			t.Fatal(err)
		}
		if _, err := New(context.Background(), g.s.Deps); err != nil {
			t.Fatal(err)
		}
		j := g.get(c.ID)
		if j.Status != "failed" || !strings.Contains(j.Error, "restarted") {
			t.Fatalf("%s -> %+v", st, j)
		}
		if exists(dir) {
			t.Fatalf("%s: the staged file stayed", st)
		}
	}
	for _, st := range []string{"waiting", "ready", "deployed"} {
		c := g.create(nil)
		g.sql(`UPDATE finetune_job SET status = $2 WHERE id = $1`, c.ID, st)
		if _, err := New(context.Background(), g.s.Deps); err != nil {
			t.Fatal(err)
		}
		if j := g.get(c.ID); j.Status != st || j.Error != "" {
			t.Fatalf("%s -> %+v", st, j)
		}
		g.sql(`UPDATE finetune_job SET status = 'cancelled' WHERE id = $1`, c.ID)
	}
}

func TestCancelDeleteAndEvents(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	if code, _ := g.do("DELETE", "/api/v1/finetune/jobs/"+c.ID, ""); code != http.StatusConflict {
		t.Fatalf("an open job was deleted: %d", code)
	}
	if code, _ := g.do("POST", "/api/v1/finetune/jobs/"+c.ID+"/deploy", ""); code != http.StatusConflict {
		t.Fatalf("deploy of a waiting job: %d", code)
	}
	var j Job
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/cancel", "", &j)
	if j.Status != "cancelled" {
		t.Fatalf("%+v", j)
	}
	if code, _ := g.do("POST", "/api/v1/finetune/jobs/"+c.ID+"/cancel", ""); code != http.StatusConflict {
		t.Fatalf("cancel twice: %d", code)
	}
	if code, _ := g.do("POST", "/api/v1/finetune/jobs/"+c.ID+"/token", ""); code != http.StatusConflict {
		t.Fatalf("a new command for a cancelled job: %d", code)
	}
	g.ok("DELETE", "/api/v1/finetune/jobs/"+c.ID, "", nil)
	if code, _ := g.do("GET", "/api/v1/finetune/jobs/"+c.ID, ""); code != http.StatusNotFound {
		t.Fatalf("%d", code)
	}
	if code, _ := g.do("GET", "/api/v1/finetune/jobs/"+c.ID+"/events", ""); code != http.StatusNotFound {
		t.Fatalf("%d", code)
	}
}

// Every admin route refuses a visitor and a user who is not an admin, and a trainer route is not opened by a session.
func TestRoutesAreAdminOnlyAndTrainerRoutesTakeOnlyTheirToken(t *testing.T) {
	g := newRig(t)
	keys, err := secret.Derive(strings.Repeat("k", 32))
	if err != nil {
		t.Fatal(err)
	}
	g.sql(`INSERT INTO "user" (id, name, email, role) VALUES ('u2', 'Bo', 'bo@example.com', 'user')`)
	mux := http.NewServeMux()
	var patterns []string
	g.s.routes(recorder{mux, &patterns}, auth.New(g.pool, keys, settings.New(g.pool), false).Admin)
	var admin, trainer int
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
		path = strings.ReplaceAll(path, "{index}", "0")
		isTrainer := strings.HasPrefix(path, "/api/v1/trainer/")
		if isTrainer {
			trainer++
		} else {
			admin++
		}
		for who, want := range map[string]int{"": 401, token("u2"): 403, token("admin1"): 0} {
			if isTrainer {
				want = 401 // nobody's session is a trainer token
			}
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
	if admin != 10 || trainer != 6 {
		t.Fatalf("%d admin routes, %d trainer routes: %v", admin, trainer, patterns)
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
