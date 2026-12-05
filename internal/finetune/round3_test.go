package finetune

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

// countingBody counts what a server reads of it.
type countingBody struct {
	r io.Reader
	n atomic.Int64
}

func (c *countingBody) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n.Add(int64(n))
	return n, err
}

// Somebody without the token makes the server read none of a big body; the trainer, refused, has it read and thrown away.
func TestOnlyTheTrainerHasItsRefusedBodyDrained(t *testing.T) {
	g := newRig(t)
	g.s.chunkBytes = 1 << 20
	c := g.create(nil)
	put := func(token string) (*countingBody, *httptest.ResponseRecorder) {
		b := &countingBody{r: bytes.NewReader(bytes.Repeat([]byte("q"), 1<<20))}
		r := httptest.NewRequest("PUT", tp(c.ID, "/artifact/0"), b)
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("X-Artifact-Kind", "gguf")
		r.Header.Set("X-Total-Chunks", "2")
		r.Header.Set("X-Chunk-Sha256", sum([]byte("x")))
		w := httptest.NewRecorder()
		g.mux.ServeHTTP(w, r)
		return b, w
	}
	b, w := put("nobody")
	if w.Code != 401 || b.n.Load() > 4096 || w.Header().Get("Connection") != "close" {
		t.Fatalf("%d, the server read %d bytes", w.Code, b.n.Load())
	}
	g.s.freeSpace = func(string) (uint64, error) { return 1, nil }
	b, w = put(c.Token)
	if w.Code != 507 || b.n.Load() < 1<<20 || w.Header().Get("Connection") != "close" {
		t.Fatalf("%d, the server read %d bytes", w.Code, b.n.Load())
	}
}

// A chunk of an old trainer run, sent after the trainer started again, is refused; and none is taken during verification.
func TestLateChunkOfAnOldRunIsRefused(t *testing.T) {
	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	c := g.create(nil)
	data := gguf()
	g.chunk(c.ID, c.Token, "gguf", 0, 4, data[:1024])
	// the old run's request got past the gate (it holds the old generation) and is slow: the new run restarts meanwhile
	old, err := g.s.getRec(context.Background(), c.ID)
	if err != nil {
		t.Fatal(err)
	}
	if code, _ := g.tr("GET", tp(c.ID, "/dataset"), c.Token, nil, nil); code != 200 {
		t.Fatal(code)
	}
	if g.count(`SELECT artifact_gen FROM finetune_job WHERE id = $1`, c.ID) != 1 {
		t.Fatal("the generation did not move")
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("PUT", tp(c.ID, "/artifact/1"), bytes.NewReader(data[1024:2048]))
	r.SetPathValue("id", c.ID)
	r.SetPathValue("index", "1")
	r.Header.Set("X-Artifact-Kind", "gguf")
	r.Header.Set("X-Total-Chunks", "4")
	r.Header.Set("X-Chunk-Sha256", sum(data[1024:2048]))
	g.s.trainerChunk(w, r, old)
	if w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), `"error":"bad_chunk"`) || g.chunkRows(c.ID) != 0 {
		t.Fatalf("%d %s rows %d", w.Code, w.Body, g.chunkRows(c.ID))
	}
	// during verification the job takes no chunks
	g.s.mu.Lock()
	g.s.verifying[c.ID] = &verification{}
	g.s.mu.Unlock()
	if code, b := g.chunk(c.ID, c.Token, "gguf", 0, 4, data[:1024]); code != http.StatusUnprocessableEntity || !strings.Contains(string(b), "wrong_state") {
		t.Fatalf("%d %s", code, b)
	}
	g.s.forgetVerification(c.ID)
	if code, _ := g.chunk(c.ID, c.Token, "gguf", 0, 4, data[:1024]); code != http.StatusNoContent {
		t.Fatalf("%d", code)
	}
}

// The data call moves the job first and stops work only when it moved it: a job that verification has just taken to
// registering is not cancelled by a late request that still saw it uploading.
func TestRestartCallDoesNotStopWorkItDidNotReplace(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	g.sql(`UPDATE finetune_job SET status = 'registering' WHERE id = $1`, c.ID)
	var stopped atomic.Bool
	g.s.mu.Lock()
	g.s.cancels[c.ID] = func() { stopped.Store(true) }
	g.s.mu.Unlock()
	old, _ := g.s.getRec(context.Background(), c.ID)
	old.Status = stUploading // what the late request saw at the gate
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", tp(c.ID, "/dataset"), nil)
	g.s.trainerDataset(w, r, old)
	if w.Code != http.StatusUnprocessableEntity || stopped.Load() || g.get(c.ID).Status != "registering" {
		t.Fatalf("%d stopped=%v %s", w.Code, stopped.Load(), g.get(c.ID).Status)
	}
	// and when it does move the job, the work is stopped
	g.sql(`UPDATE finetune_job SET status = 'uploading' WHERE id = $1`, c.ID)
	w = httptest.NewRecorder()
	g.s.trainerDataset(w, httptest.NewRequest("GET", tp(c.ID, "/dataset"), nil), old)
	if w.Code != 200 || !stopped.Load() || g.get(c.ID).Status != "training" {
		t.Fatalf("%d stopped=%v", w.Code, stopped.Load())
	}
}

// The public library is not asked again within the ttl, for an answer or a failure; and a private job's assistant is checked again.
func TestPullCacheAndAssistantLocalityAtEvaluation(t *testing.T) {
	var calls atomic.Int32
	now := time.Now()
	var mu sync.Mutex
	c := &pullCache{ttl: 10 * time.Minute, now: func() time.Time { mu.Lock(); defer mu.Unlock(); return now }, seen: map[string]pullAnswer{},
		check: func(_ context.Context, base string) error {
			calls.Add(1)
			if base == "bad" {
				return errors.New("offline")
			}
			return nil
		}}
	for range 3 {
		if c.can(context.Background(), "good") != nil || c.can(context.Background(), "bad") == nil {
			t.Fatal("answers")
		}
	}
	if calls.Load() != 2 {
		t.Fatalf("%d calls", calls.Load())
	}
	mu.Lock()
	now = now.Add(11 * time.Minute)
	mu.Unlock()
	c.can(context.Background(), "good")
	if calls.Load() != 3 {
		t.Fatalf("%d calls after the ttl", calls.Load())
	}

	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	g.distill("priv", "private", 4, 1)
	j := g.create(map[string]any{"distill_job_id": "priv", "override": OverridePhrase})
	g.fm.local["assist"] = false // the assistant's connection changed since
	g.upload(j.ID, j.Token, "gguf", gguf())
	if got := g.wait(j.ID, "ready", "failed"); got.Status != "failed" || !strings.Contains(got.Error, "not on a local model") || g.ef.plain+len(g.ef.variants) != 0 {
		t.Fatalf("%+v", got)
	}
}

// At the edge of the cap two events can both want the last number: the second is ignored, not an error.
func TestEventAtTheCapEdgeIsNotAnError(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	g.sql(`UPDATE finetune_job SET event_seq = $2 WHERE id = $1`, c.ID, maxEvents-1)
	g.sql(`INSERT INTO finetune_event (job_id, n) VALUES ($1, $2)`, c.ID, maxEvents) // the number the next event will get
	if code, b := g.tr("POST", tp(c.ID, "/events"), c.Token, []byte(`{"phase":"train","step":3,"total_steps":9,"loss":1}`), nil); code != http.StatusNoContent {
		t.Fatalf("%d %s", code, b)
	}
	if j := g.get(c.ID); j.Step != 3 {
		t.Fatalf("%+v", j)
	}
}

// A disk that fills up while a chunk is being written is the same 507 as one that was full before it.
func TestNoSpaceWhileWritingIs507(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	g.s.copyChunk = func(io.Writer, io.Reader) (int64, error) {
		return 0, &os.PathError{Op: "write", Path: "artifact.bin", Err: syscall.ENOSPC}
	}
	data := bytes.Repeat([]byte("a"), 100)
	code, b := g.chunk(c.ID, c.Token, "gguf", 0, 1, data)
	if code != http.StatusInsufficientStorage || !strings.Contains(string(b), `"error":"disk_full"`) {
		t.Fatalf("%d %s", code, b)
	}
}
