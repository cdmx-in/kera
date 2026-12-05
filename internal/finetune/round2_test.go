package finetune

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

// A test set whose questions cannot be scored is refused at create, naming the question; an assistant must be a real,
// visible assistant.
func TestCreateChecksWhatTheEvaluationNeeds(t *testing.T) {
	g := newRig(t)
	g.sql(`INSERT INTO eval_set (id, name, cases) VALUES ('nofacts', 'No facts', '[{"id":"d1","q":"dev q","ref":"r","facts":[["k"]],"answerable":true,"split":"dev"},
		{"id":"t1","q":"fine q","ref":"r","facts":[["k"]],"answerable":true,"split":"test"},{"id":"t2","q":"bad q","ref":"r","facts":[],"answerable":true,"split":"test"}]')`)
	code, b := g.do("POST", "/api/v1/finetune/jobs", body(map[string]any{"eval_set_id": "nofacts"}))
	if code != 400 || !strings.Contains(string(b), `"field":"eval_set_id"`) || !strings.Contains(string(b), "t2") || strings.Contains(string(b), "t1") {
		t.Fatalf("%d %s", code, b)
	}
	// a plain base model, a model that is not there, and a hidden assistant
	g.sql(`INSERT INTO model (id, name) VALUES ('plain', 'Plain')`)
	g.fm.local["plain"] = true
	g.refused(map[string]any{"assistant_id": "plain"}, "assistant_id")
	g.refused(map[string]any{"assistant_id": "basellm"}, "assistant_id")
	g.sql(`INSERT INTO model (id, base_model_id, name, hidden) VALUES ('secret-assistant', 'basellm', 'Hidden', true)`)
	g.fm.local["secret-assistant"] = true
	g.refused(map[string]any{"assistant_id": "secret-assistant"}, "assistant_id")
	if g.count(`SELECT count(*) FROM finetune_job`) != 0 {
		t.Fatal("a job was made")
	}
	// the refusals are audited with a reason code, not text
	if n := g.count(`SELECT count(*) FROM audit_event WHERE action = 'finetune.create' AND outcome = 'failed' AND meta->>'reason' = 'assistant_id'`); n != 3 {
		t.Fatalf("%d failed-create events", n)
	}
	if n := g.count(`SELECT count(*) FROM audit_event WHERE action = 'finetune.create' AND outcome = 'failed' AND meta::text LIKE '%assistant is%'`); n != 0 {
		t.Fatal("free text in the audit meta")
	}
}

// For private data the assistant's own model must be local: the baseline and tuned runs send the test questions to it.
func TestPrivateJobNeedsALocalAssistant(t *testing.T) {
	g := newRig(t)
	g.distill("priv", "private", 4, 1)
	g.sql(`INSERT INTO model (id, base_model_id, name) VALUES ('cloud-assist', 'hosted', 'Hosted')`)
	g.refused(map[string]any{"distill_job_id": "priv", "override": OverridePhrase, "assistant_id": "cloud-assist"}, "assistant_id")
	// public data may use it, and a local assistant works for private data
	c := g.create(map[string]any{"assistant_id": "cloud-assist"})
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/cancel", "", nil)
	g.create(map[string]any{"distill_job_id": "priv", "override": OverridePhrase})
}

// The token events name the job, never the token.
func TestTokenAuditNamesTheJob(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	var n struct{ Token string }
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/token", "", &n)
	row := g.str(`SELECT to_jsonb(a)::text FROM audit_event a WHERE action = 'finetune.token'`)
	if g.str(`SELECT target_id || '/' || target_label FROM audit_event WHERE action = 'finetune.token'`) != c.ID+"/My tune" || strings.Contains(row, n.Token) || strings.Contains(row, c.Token) {
		t.Fatalf("%s", row)
	}
}

// Events that are not train events leave the step counters alone, even with zeros in them (what a real trainer sends).
func TestUploadEventsWithZerosDoNotResetTheCounters(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	for _, e := range []string{
		`{"phase":"train","step":40,"total_steps":40,"loss":0.9,"eta_seconds":0}`,
		`{"phase":"merge","step":0,"total_steps":0,"loss":null,"eta_seconds":null,"message":"merging"}`,
		`{"phase":"export","step":0,"total_steps":0,"message":"converting"}`,
		`{"phase":"upload","step":0,"total_steps":0,"message":"uploading"}`,
	} {
		g.advance(time.Second)
		if code, b := g.tr("POST", tp(c.ID, "/events"), c.Token, []byte(e), nil); code != http.StatusNoContent {
			t.Fatalf("%d %s", code, b)
		}
	}
	if j := g.get(c.ID); j.Step != 40 || j.TotalSteps != 40 || j.Loss == nil || *j.Loss != 0.9 || j.Phase != "upload" {
		t.Fatalf("%+v", j)
	}
}
