package finetune

import (
	"bytes"
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/evals"
)

// A refused chunk for want of disk space tells the page, and the next chunk that is taken clears it.
func TestDiskFullSaysSoOnTheJob(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	full := bytes.Repeat([]byte("a"), 1024)
	hdr := map[string]string{"X-Artifact-Kind": "gguf", "X-Total-Chunks": "2", "X-Chunk-Sha256": sum(full)}
	g.s.reserve = 0
	g.s.freeSpace = func(string) (uint64, error) { return 1, nil }
	if code, _ := g.tr("PUT", tp(c.ID, "/artifact/0"), c.Token, full, hdr); code != http.StatusInsufficientStorage {
		t.Fatal(code)
	}
	if j := g.get(c.ID); j.Message != diskMessage || !strings.Contains(j.Message, "out of disk space") || j.Status != "waiting" {
		t.Fatalf("%+v", j)
	}
	g.s.freeSpace = func(string) (uint64, error) { return 1 << 40, nil }
	if code, _ := g.tr("PUT", tp(c.ID, "/artifact/0"), c.Token, full, hdr); code != http.StatusNoContent {
		t.Fatal(code)
	}
	if j := g.get(c.ID); j.Message != "" {
		t.Fatalf("the hint stayed: %q", j.Message)
	}
}

// racer cancels the job while its evaluation is being started.
type racer struct {
	Evaluator
	once sync.Once
	hit  func()
}

func (r *racer) StartRun(ctx context.Context, u *auth.User, in evals.RunSpec) (string, error) {
	r.once.Do(r.hit)
	return r.Evaluator.StartRun(ctx, u, in)
}

// A cancel in the middle of starting the evaluation leaves no run queued or running, and a run the job did not know of is
// found by its tag.
func TestCancelLeavesNoRunBehind(t *testing.T) {
	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	g.ef.block = make(chan struct{})
	c := g.create(nil)
	hit := make(chan struct{})
	g.s.Evals = &racer{Evaluator: g.s.Evals, hit: func() {
		g.s.stopWork(c.ID)
		g.sql(`UPDATE finetune_job SET status = 'cancelled' WHERE id = $1`, c.ID)
		close(hit)
	}}
	g.upload(c.ID, c.Token, "gguf", gguf())
	// The job's work ends when its evaluation is over; only then is there something to check. (An earlier version of this test
	// looked after a fixed 5 s, which on a loaded machine could be before the evaluation had even started, or in the few
	// milliseconds between the run being created and the job cancelling it.)
	select {
	case <-hit:
	case <-time.After(60 * time.Second):
		t.Fatal("the evaluation never started")
	}
	g.s.wait(60 * time.Second)
	if g.count(`SELECT count(*) FROM eval_run`) == 0 {
		t.Fatal("no run was made: the test did not reach what it tests")
	}
	if n := g.count(`SELECT count(*) FROM eval_run WHERE status IN ('queued', 'running')`); n != 0 {
		t.Fatalf("%d runs went on: %s", n, g.str(`SELECT string_agg(id || ' ' || status || ' meta=' || meta::text, ' | ') FROM eval_run`))
	}
	if g.count(`SELECT count(*) FROM eval_run WHERE meta->>'finetune_job' = $1`, c.ID) != g.count(`SELECT count(*) FROM eval_run`) {
		t.Fatal("a run was left without its tag")
	}
	// the cancel route itself finds queued runs of the job by the tag, even before the job holds their ids
	g2 := newRig(t)
	c2 := g2.create(nil)
	g2.sql(`INSERT INTO eval_run (id, set_id, model_id, status, meta) VALUES ('stray', 'es1', 'assist', 'queued', $1::jsonb)`, `{"finetune_job":"`+c2.ID+`"}`)
	g2.ok("POST", "/api/v1/finetune/jobs/"+c2.ID+"/cancel", "", nil)
	if g2.str(`SELECT status FROM eval_run WHERE id = 'stray'`) != "cancelled" {
		t.Fatal("the cancel left a queued run")
	}
	g2.sql(`INSERT INTO eval_run (id, set_id, model_id, status, meta) VALUES ('stray2', 'es1', 'assist', 'queued', $1::jsonb)`, `{"finetune_job":"`+c2.ID+`"}`)
	g2.ok("DELETE", "/api/v1/finetune/jobs/"+c2.ID, "", nil)
	if g2.str(`SELECT status FROM eval_run WHERE id = 'stray2'`) != "cancelled" {
		t.Fatal("the delete left a queued run")
	}
}

// Deploy twice says why; and the messages are whole sentences.
func TestSecondDeployAndWholeSentences(t *testing.T) {
	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	c := g.create(nil)
	g.upload(c.ID, c.Token, "gguf", gguf())
	g.wait(c.ID, "ready", "failed")
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/deploy", "", nil)
	code, b := g.do("POST", "/api/v1/finetune/jobs/"+c.ID+"/deploy", "")
	if code != http.StatusConflict || !strings.Contains(string(b), "This model is already deployed.") {
		t.Fatalf("%d %s", code, b)
	}
	// a refusal ends in a full stop, so a hint after it reads as its own sentence
	g.sql(`UPDATE finetune_job SET status = 'cancelled'`)
	g.sql(`UPDATE eval_set SET cases = '[{"id":"d","q":"x","ref":"r","facts":[["k"]],"answerable":true,"split":"dev"}]' WHERE id = 'es1'`)
	for _, body := range []string{body(nil), body(map[string]any{"name": ""}), body(map[string]any{"student": "x"})} {
		code, b := g.do("POST", "/api/v1/finetune/jobs", body)
		var m struct{ Detail string }
		if code != 400 || !strings.HasSuffix(strings.TrimSpace(string(b)), "}") {
			t.Fatalf("%d %s", code, b)
		}
		if err := jsonUnmarshal(b, &m); err != nil || !strings.HasSuffix(m.Detail, ".") {
			t.Fatalf("not a whole sentence: %q", m.Detail)
		}
	}
	for in, want := range map[string]string{"no stop": "no stop.", "done.": "done.", "why?": "why?", "  trimmed  ": "trimmed."} {
		if sentence(in) != want {
			t.Errorf("%q -> %q", in, sentence(in))
		}
	}
}
