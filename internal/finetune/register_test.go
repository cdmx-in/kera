package finetune

import (
	"archive/tar"
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"strings"
	"testing"

	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/models"
	"github.com/cdmx-in/kera/internal/secret"
	"github.com/cdmx-in/kera/internal/settings"
)

// The whole path with a trainer that is a test: the base model is pulled when missing, the model row is hidden BEFORE
// Ollama creates the model, the blob is streamed, an existing model is not overwritten, the staged file is deleted, the
// evaluation runs on the test split with the tuned model as a variant of the assistant, and Deploy un-hides it.
func TestRegisterEvaluateAndDeployTheMergedModel(t *testing.T) {
	var logs bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(old) })

	g := newRig(t)
	g.ol.models = []string{"kera-my-tune-1:latest"} // the name the job would pick first is taken
	c := g.create(nil)
	data := gguf()
	if code, b := g.upload(c.ID, c.Token, "gguf", data); code != http.StatusOK {
		t.Fatalf("%d %s", code, b)
	}
	j := g.wait(c.ID, "ready", "failed")
	if j.Status != "ready" {
		t.Fatalf("%+v", j)
	}

	// Ollama: pulled the missing base, took the blob, then created; the model row was already hidden at that point
	o := g.ol.st()
	if strings.Join(o.log, ",") != "pull:qwen2.5:1.5b,blob,create:kera-my-tune-2" {
		t.Fatalf("calls %v", o.log)
	}
	if o.hidden != "true" {
		t.Fatalf("the model row at create time: %q", o.hidden)
	}
	if j.ModelName != "kera-my-tune-2" || j.AdapterOnly || j.Phase != "evaluate" {
		t.Fatalf("%+v", j)
	}
	digest := "sha256:" + sum(data)
	if !bytes.Equal(o.blobs[digest], data) {
		t.Fatal("the blob is not the uploaded file")
	}
	cr := o.create
	files, _ := cr["files"].(map[string]any)
	if cr["model"] != "kera-my-tune-2" || files["model.gguf"] != digest || cr["from"] != nil || cr["adapters"] != nil ||
		cr["template"] != "TEMPLATE {{ .Prompt }}" || cr["system"] != "SYSTEM" {
		t.Fatalf("create body %v", cr)
	}
	if p, _ := cr["parameters"].(map[string]any); p["temperature"] != 0.5 || len(p["stop"].([]any)) != 1 {
		t.Fatalf("parameters %v", cr["parameters"])
	}
	if len(o.models) != 3 { // the one that was there, untouched, plus the base and the new one
		t.Fatalf("models %v", o.models)
	}
	if exists(g.s.stagingDir(c.ID)) {
		t.Fatal("the staged file was not deleted")
	}

	// the evaluation: two runs on the test questions, one as the assistant is and one with the tuned model in place
	if j.Verdict != "better" || j.Scores.N != 6 || j.Scores.Base == nil || *j.Scores.Base != 0 || *j.Scores.Tuned != 100 || j.Scores.CITuned == nil || j.EvalRunIDs.Base == "" || j.EvalRunIDs.Tuned == "" {
		t.Fatalf("%+v %+v", j.Verdict, j.Scores)
	}
	g.ef.mu.Lock()
	if g.ef.plain != 12 || len(g.ef.variants) != 12 {
		t.Fatalf("asked %d plain and %d with a variant: every test question twice on each side", g.ef.plain, len(g.ef.variants))
	}
	if v := g.ef.variants[0]; v.Model != "kera-my-tune-2:latest" || v.System != "be nice" || v.Effort != "low" {
		t.Fatalf("variant %+v: the tuned model replaces the base model only", v)
	}
	g.ef.mu.Unlock()
	for _, id := range []string{j.EvalRunIDs.Base, j.EvalRunIDs.Tuned} {
		if g.str(`SELECT split || '/' || model_id || '/' || judge_model || '/' || status || '/' || set_id FROM eval_run WHERE id = $1`, id) != "test/assist/judge-cloud/done/es1" {
			t.Fatalf("run %s: %s", id, g.str(`SELECT split || '/' || model_id || '/' || judge_model || '/' || status FROM eval_run WHERE id = $1`, id))
		}
	}

	// hidden: an ordinary user never sees the model, even with base models public; the admin does
	keys, _ := secret.Derive(strings.Repeat("k", 32))
	st := settings.New(g.pool)
	if err := st.Set(context.Background(), "models.base_public", true, false); err != nil {
		t.Fatal(err)
	}
	reg := models.New(g.pool, keys, st, g.ol.srv.URL)
	visible := func(u *auth.User, hidden bool) bool {
		t.Helper()
		reg.Invalidate()
		ms, err := reg.List(context.Background(), u, hidden)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range ms {
			if m.ID == "kera-my-tune-2:latest" {
				return true
			}
		}
		return false
	}
	g.sql(`INSERT INTO "user" (id, name, email, role) VALUES ('u2', 'Bo', 'bo@example.com', 'user')`)
	user := &auth.User{ID: "u2", Role: "user"}
	if visible(user, false) || visible(g.u, false) || !visible(g.u, true) {
		t.Fatal("the tuned model is not hidden before Deploy")
	}
	var dep Job
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/deploy", "", &dep)
	if dep.Status != "deployed" || g.str(`SELECT hidden::text FROM model WHERE id = 'kera-my-tune-2:latest'`) != "false" {
		t.Fatalf("%+v", dep)
	}
	if !visible(g.u, false) {
		t.Fatal("not listed after Deploy")
	}
	if code, _ := g.do("POST", "/api/v1/finetune/jobs/"+c.ID+"/deploy", ""); code != http.StatusConflict {
		t.Fatalf("deployed twice: %d", code)
	}
	// deleting the job leaves the model it made
	g.ok("DELETE", "/api/v1/finetune/jobs/"+c.ID, "", nil)
	if g.count(`SELECT count(*) FROM model WHERE id = 'kera-my-tune-2:latest'`) != 1 {
		t.Fatal("the model went with the job")
	}

	// nothing secret anywhere: not in the audit log, not in the logs
	rows, err := g.pool.Query(context.Background(), `SELECT action, to_jsonb(a)::text FROM audit_event a`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	seen := map[string]bool{}
	for rows.Next() {
		var action, row string
		if err := rows.Scan(&action, &row); err != nil {
			t.Fatal(err)
		}
		seen[action] = true
		for _, bad := range []string{c.Token, "docker run", "KERA_TOKEN", "SECRET-QUESTION", "SECRET-ANSWER", "token_hash"} {
			if strings.Contains(row, bad) {
				t.Errorf("audit row %s carries %q: %s", action, bad, row)
			}
		}
	}
	if !seen["finetune.create"] || !seen["finetune.deploy"] {
		t.Errorf("audit actions %v", seen)
	}
	if strings.Contains(logs.String(), c.Token) {
		t.Error("the token is in the logs")
	}
}

// An adapter is preferred when this Ollama takes one and the model family allows it: from + adapters, no merge.
func TestRegisterAnAdapter(t *testing.T) {
	g := newRig(t)
	g.ol.setAdapters(true)
	g.ol.models = []string{"mistral:7b"}
	c := g.create(map[string]any{"student": "mistral-7b-v0.3"})
	if !c.AdapterOnly {
		t.Fatal("not adapter-only on an Ollama that takes adapters")
	}
	var tarball bytes.Buffer
	tw := tar.NewWriter(&tarball)
	for name, body := range map[string]string{"adapter/adapter_config.json": `{"r":8}`, "adapter/adapter_model.safetensors": strings.Repeat("w", 2500), "adapter/README.md": "ignored", "../evil.safetensors": "no"} {
		_ = tw.WriteHeader(&tar.Header{Name: name, Mode: 0o600, Size: int64(len(body)), Typeflag: tar.TypeReg})
		_, _ = tw.Write([]byte(body))
	}
	_ = tw.Close()
	// the answer depends on how fast the job gets to failing: ok if the poll comes first, bad_artifact if it comes after
	if code, b := g.upload(c.ID, c.Token, "adapter", tarball.Bytes()); code != http.StatusOK && !(code == http.StatusUnprocessableEntity && strings.Contains(string(b), `"error":"bad_artifact"`)) {
		t.Fatalf("%d %s", code, b)
	}
	// the archive with a path that climbs out is refused as a whole
	if j := g.wait(c.ID, "ready", "failed"); j.Status != "failed" || !strings.Contains(j.Error, "leaves its directory") {
		t.Fatalf("%+v", j)
	}
	if o := g.ol.st(); g.count(`SELECT count(*) FROM model WHERE id LIKE 'kera-%'`) != 0 || len(o.log) != 0 {
		t.Fatalf("a refused archive reached Ollama or the model table: %v", o.log)
	}
	g.ol.reset()

	g.sql(`UPDATE finetune_job SET model_name = ''`)
	c = g.create(map[string]any{"student": "mistral-7b-v0.3", "name": "Adapter tune"})
	tarball.Reset()
	tw = tar.NewWriter(&tarball)
	for _, f := range []struct{ name, body string }{{"adapter_config.json", `{"r":8}`}, {"sub/adapter_model.safetensors", strings.Repeat("w", 2500)}, {"README.md", "ignored"}} {
		_ = tw.WriteHeader(&tar.Header{Name: f.name, Mode: 0o600, Size: int64(len(f.body)), Typeflag: tar.TypeReg})
		_, _ = tw.Write([]byte(f.body))
	}
	_ = tw.Close()
	g.upload(c.ID, c.Token, "adapter", tarball.Bytes())
	j := g.wait(c.ID, "ready", "failed")
	if j.Status != "ready" || !j.AdapterOnly || j.ModelName != "kera-adapter-tune-1" {
		t.Fatalf("%+v", j)
	}
	o := g.ol.st()
	ad, _ := o.create["adapters"].(map[string]any)
	if o.pulls != 0 || o.create["from"] != "mistral:7b" || o.create["files"] != nil || len(ad) != 2 || ad["adapter_config.json"] == nil || ad["adapter_model.safetensors"] == nil {
		t.Fatalf("pulls %d, body %v", o.pulls, o.create)
	}
	if strings.Join(o.log, ",") != "blob,blob,create:kera-adapter-tune-1" || o.hidden != "true" {
		t.Fatalf("%v hidden=%s", o.log, o.hidden)
	}
	// an Ollama that no longer takes adapters gets the merged model instead
	g.sql(`UPDATE finetune_job SET status = 'cancelled'`)
	g.ol.setAdapters(false)
	if c := g.create(map[string]any{"student": "mistral-7b-v0.3"}); c.AdapterOnly {
		t.Fatal("adapter-only on an Ollama that refuses adapters")
	}
	g.sql(`UPDATE finetune_job SET status = 'cancelled'`)
}

// Ollama says no: the job fails with its words, the half-made row goes, the staged file goes.
func TestRegistrationFailureCleansUp(t *testing.T) {
	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	g.ol.failWith("unsupported architecture")
	c := g.create(nil)
	g.upload(c.ID, c.Token, "gguf", gguf())
	j := g.wait(c.ID, "ready", "failed")
	if j.Status != "failed" || !strings.Contains(j.Error, "unsupported architecture") {
		t.Fatalf("%+v", j)
	}
	if g.count(`SELECT count(*) FROM model WHERE id LIKE 'kera-%'`) != 0 || exists(g.s.stagingDir(c.ID)) {
		t.Fatal("a failed registration left a model row or the staged file")
	}
	if o := g.ol.st(); o.hidden != "true" || o.pulls != 0 {
		t.Fatalf("hidden=%s pulls=%d", o.hidden, o.pulls)
	}
	// a file that is not a GGUF never reaches Ollama
	g.ol.reset()
	g.sql(`UPDATE finetune_job SET model_name = ''`)
	c = g.create(nil)
	g.upload(c.ID, c.Token, "gguf", []byte("this is not a model file at all"))
	j = g.wait(c.ID, "ready", "failed")
	if o := g.ol.st(); j.Status != "failed" || !strings.Contains(j.Error, "not a GGUF") || len(o.log) != 0 {
		t.Fatalf("%+v %v", j, o.log)
	}
}

// Cancelling while the tuned model is being tested stops the runs and keeps the job cancelled.
func TestCancelWhileEvaluating(t *testing.T) {
	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	g.ef.block = make(chan struct{})
	c := g.create(nil)
	g.upload(c.ID, c.Token, "gguf", gguf())
	j := g.wait(c.ID, "evaluating", "failed")
	if j.Status != "evaluating" {
		t.Fatalf("%+v", j)
	}
	g.until("both runs are on their way", func() bool {
		return g.count(`SELECT count(*) FROM eval_run WHERE status = 'running'`) == 1 && g.count(`SELECT count(*) FROM eval_run`) == 2
	})
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/cancel", "", nil)
	g.until("the runs stop", func() bool {
		return g.count(`SELECT count(*) FROM eval_run WHERE status IN ('queued', 'running')`) == 0
	})
	if n := g.count(`SELECT count(*) FROM eval_run WHERE status IN ('queued', 'running')`); n != 0 {
		t.Fatalf("%d runs went on (job: %+v): %s", n, g.get(c.ID), g.str(`SELECT string_agg(status || ' ' || done::text || '/' || total::text, ', ') FROM eval_run`))
	}
	if j := g.get(c.ID); j.Status != "cancelled" || j.Verdict != "" {
		t.Fatalf("%+v", j)
	}
}

// A private dataset is judged by a local model, a public one by the task model of the assistant.
func TestJudgeFollowsTheDataLocality(t *testing.T) {
	g := newRig(t)
	g.distill("priv", "private", 4, 1)
	c := g.create(map[string]any{"distill_job_id": "priv", "override": OverridePhrase})
	if got := g.str(`SELECT judge_model FROM finetune_job WHERE id = $1`, c.ID); got != "judge-local" {
		t.Fatalf("private: %q", got)
	}
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/cancel", "", nil)
	c = g.create(nil)
	if got := g.str(`SELECT judge_model FROM finetune_job WHERE id = $1`, c.ID); got != "judge-cloud" {
		t.Fatalf("public: %q", got)
	}
	// the judge is looked at again when the evaluation starts: a private job whose judge went hosted stops there
	g.ol.models = []string{"qwen2.5:1.5b"}
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/cancel", "", nil)
	c = g.create(map[string]any{"distill_job_id": "priv", "override": OverridePhrase})
	g.fm.local["judge-local"] = false
	g.upload(c.ID, c.Token, "gguf", gguf())
	if j := g.wait(c.ID, "ready", "failed"); j.Status != "failed" || !strings.Contains(j.Error, "not a local model") {
		t.Fatalf("%+v", j)
	}
}

// With a connection that lists the models it offers, the new name is added, or nothing could find it; the row names the connection.
func TestHideWritesTheRowAndTheAllowlist(t *testing.T) {
	g := newRig(t)
	g.sql(`INSERT INTO connection (id, kind, base_url, prefix, model_ids) VALUES ('local', 'ollama', 'http://x', 'ol', '{"qwen"}')`)
	conn := models.Connection{ID: "local", Kind: "ollama", Prefix: "ol", ModelIDs: []string{"qwen"}}
	if err := g.s.hide(context.Background(), conn, "ol.kera-x-1:latest", rec{Name: "X"}); err != nil {
		t.Fatal(err)
	}
	if g.str(`SELECT connection_id || '/' || hidden::text || '/' || active::text FROM model WHERE id = 'ol.kera-x-1:latest'`) != "local/true/true" ||
		g.str(`SELECT array_to_string(model_ids, ',') FROM connection WHERE id = 'local'`) != "qwen,kera-x-1:latest" {
		t.Fatal("row or allowlist")
	}
	// a name that is taken is not overwritten
	if err := g.s.hide(context.Background(), conn, "ol.kera-x-1:latest", rec{Name: "X"}); err == nil {
		t.Fatal("an existing row was overwritten")
	}
	if modelIDOf(conn, "n") != "ol.n:latest" || modelIDOf(conn, "n:2") != "ol.n:2" || slug("  Hello, World! ") != "hello-world" || slug("???") != "model" || len(slug(strings.Repeat("a", 60))) != 24 {
		t.Fatal("names")
	}
}
