package finetune

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cdmx-in/kera/internal/models"
)

// A create that dies on the network, with Ollama then unable to say whether the model is there: the hidden row stays, so
// the model cannot become visible, and the job error tells the admin what to remove by hand.
func TestHiddenRowStaysWhenTheModelCannotBeConfirmedGone(t *testing.T) {
	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	g.ol.set(func(f *fakeOllama) { f.dropCreate, f.breakOnCreate = true, true })
	c := g.create(nil)
	g.upload(c.ID, c.Token, "gguf", gguf())
	j := g.wait(c.ID, "ready", "failed")
	if j.Status != "failed" || !strings.Contains(j.Error, "by hand") || !strings.Contains(j.Error, "kera-my-tune-1") {
		t.Fatalf("%+v", j)
	}
	if g.str(`SELECT hidden::text FROM model WHERE id = 'kera-my-tune-1:latest'`) != "true" {
		t.Fatal("the hidden row went while the model may still be in Ollama")
	}
	if j.ModelName != "kera-my-tune-1" {
		t.Fatalf("the job forgot the name of the model that may still exist: %q", j.ModelName)
	}
	// deleting the job cannot remove it either: the answer says so, and the row stays
	var out struct {
		OK   bool
		Note string
	}
	g.ok("DELETE", "/api/v1/finetune/jobs/"+c.ID, "", &out)
	if !out.OK || !strings.Contains(out.Note, "by hand") || g.count(`SELECT count(*) FROM model WHERE id = 'kera-my-tune-1:latest'`) != 1 {
		t.Fatalf("%+v", out)
	}
	// the same network failure with Ollama answering afterwards: the model is confirmed absent and the row goes
	g2 := newRig(t)
	g2.ol.models = []string{"qwen2.5:1.5b"}
	g2.ol.set(func(f *fakeOllama) { f.dropCreate = true })
	c2 := g2.create(nil)
	g2.upload(c2.ID, c2.Token, "gguf", gguf())
	// a model that is not listed may still appear after an interrupted create: the row stays, and the error says so
	if j := g2.wait(c2.ID, "ready", "failed"); j.Status != "failed" || !strings.Contains(j.Error, "may still finish") || g2.count(`SELECT count(*) FROM model WHERE id = 'kera-my-tune-1:latest' AND hidden`) != 1 {
		t.Fatalf("%+v", j)
	}
	// ... but when the model did appear (listed), it is deleted and the row goes with it
	g3 := newRig(t)
	g3.ol.models = []string{"qwen2.5:1.5b"}
	g3.ol.set(func(f *fakeOllama) { f.createThenDrop = true })
	c3 := g3.create(nil)
	g3.upload(c3.ID, c3.Token, "gguf", gguf())
	if j := g3.wait(c3.ID, "ready", "failed"); j.Status != "failed" || strings.Contains(j.Error, "by hand") || g3.count(`SELECT count(*) FROM model WHERE id LIKE 'kera-%'`) != 0 || g3.ol.has("kera-my-tune-1") {
		t.Fatalf("%+v", j)
	}
}

// A base model Kera pulls gets a hidden row; one that was already there is left alone.
func TestPulledBaseModelIsHidden(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	g.upload(c.ID, c.Token, "gguf", gguf())
	g.wait(c.ID, "ready", "failed")
	if g.str(`SELECT hidden::text FROM model WHERE id = 'qwen2.5:1.5b'`) != "true" {
		t.Fatal("the pulled base model is not hidden")
	}
	g2 := newRig(t)
	g2.ol.models = []string{"qwen2.5:1.5b"}
	c2 := g2.create(nil)
	g2.upload(c2.ID, c2.Token, "gguf", gguf())
	g2.wait(c2.ID, "ready", "failed")
	if g2.count(`SELECT count(*) FROM model WHERE id = 'qwen2.5:1.5b'`) != 0 {
		t.Fatal("a base model that was there got a row")
	}
	// a pull that fails takes the row it wrote back
	g3 := newRig(t)
	g3.ol.set(func(f *fakeOllama) { f.failPull = true })
	c3 := g3.create(nil)
	g3.upload(c3.ID, c3.Token, "gguf", gguf())
	if j := g3.wait(c3.ID, "ready", "failed"); j.Status != "failed" || g3.count(`SELECT count(*) FROM model WHERE id = 'qwen2.5:1.5b'`) != 0 {
		t.Fatalf("%+v", j)
	}
}

// complete does not hash inside the request: it starts one verification per job and answers 202 while it runs, whoever
// asks and however often; the model is registered after it, and a client that gave up loses nothing.
func TestCompleteVerifiesInTheBackground(t *testing.T) {
	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	c := g.create(nil)
	data := gguf()
	cs := int(g.s.chunkBytes)
	total := (len(data) + cs - 1) / cs
	for i := range total {
		g.chunk(c.ID, c.Token, "gguf", i, total, data[i*cs:min(len(data), (i+1)*cs)])
	}
	hold := make(chan struct{})
	g.s.afterHash = func() { <-hold }
	b := []byte(`{"kind":"gguf","total_chunks":` + itoa(total) + `,"sha256":"` + sum(data) + `"}`)
	ctx, cancel := context.WithCancel(context.Background())
	r := httptest.NewRequest("POST", tp(c.ID, "/artifact/complete"), strings.NewReader(string(b))).WithContext(ctx)
	r.Header.Set("Authorization", "Bearer "+c.Token)
	w := httptest.NewRecorder()
	g.mux.ServeHTTP(w, r)
	cancel() // the client gives up
	if w.Code != http.StatusAccepted || !strings.Contains(w.Body.String(), `"verifying":true`) {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	for range 3 { // while it runs, every call says so
		if code, body := g.complete(c.ID, c.Token, "gguf", total, data); code != http.StatusAccepted || !strings.Contains(string(body), `"verifying":true`) {
			t.Fatalf("%d %s", code, body)
		}
	}
	if j := g.get(c.ID); j.Status != "uploading" {
		t.Fatalf("registration started before the file was verified: %+v", j)
	}
	close(hold)
	if code, body := g.completeWait(c.ID, c.Token, "gguf", total, data); code != http.StatusOK || !strings.Contains(string(body), `"ok":true`) {
		t.Fatalf("%d %s", code, body)
	}
	if j := g.wait(c.ID, "ready", "failed"); j.Status != "ready" {
		t.Fatalf("%+v", j)
	}
	// the answer after the whole thing is still ok
	if code, _ := g.complete(c.ID, c.Token, "gguf", total, data); code != http.StatusOK {
		t.Fatalf("%d", code)
	}
}

// The trainer is started again after being killed in the middle of an upload: its data call is a new run. The chunks go,
// the job is training again, and what it uploads next works.
func TestTrainerRestartedDuringUpload(t *testing.T) {
	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	c := g.create(nil)
	data := gguf()
	g.chunk(c.ID, c.Token, "gguf", 0, 4, data[:1024])
	g.chunk(c.ID, c.Token, "gguf", 1, 4, data[1024:2048])
	if j := g.get(c.ID); j.Status != "uploading" || g.chunkRows(c.ID) != 2 {
		t.Fatalf("%+v", j)
	}
	// a new command is allowed while uploading, and the old token stops
	var n struct{ Token string }
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/token", "", &n)
	if code, _ := g.tr("GET", tp(c.ID, "/dataset"), c.Token, nil, nil); code != http.StatusUnauthorized {
		t.Fatalf("old token: %d", code)
	}
	code, b := g.tr("GET", tp(c.ID, "/dataset"), n.Token, nil, nil)
	if code != http.StatusOK || strings.Count(string(b), "\n") != 12 {
		t.Fatalf("%d %d lines", code, strings.Count(string(b), "\n"))
	}
	if j := g.get(c.ID); j.Status != "training" || !strings.Contains(j.Message, "started again") || g.chunkRows(c.ID) != 0 || exists(g.s.artifactPath(c.ID)) {
		t.Fatalf("%+v", j)
	}
	// the new run uploads from the first chunk, with a different total
	if code, body := g.upload(c.ID, n.Token, "gguf", data); code != http.StatusOK {
		t.Fatalf("%d %s", code, body)
	}
	g.wait(c.ID, "ready", "failed")
}

// A refused chunk is answered with a status the client can read: the body is read and thrown away first, and the
// connection is closed after. A real HTTP client sends a large body to the real handler.
func TestRefusedChunkIsReadableByTheClient(t *testing.T) {
	g := newRig(t)
	g.s.chunkBytes = 1 << 20
	c := g.create(nil)
	srv := httptest.NewServer(g.mux)
	defer srv.Close()
	body := bytes.Repeat([]byte("z"), 1<<20)
	put := func(token string, extra map[string]string) *http.Response {
		req, _ := http.NewRequest("PUT", srv.URL+tp(c.ID, "/artifact/0"), bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Artifact-Kind", "gguf")
		req.Header.Set("X-Total-Chunks", "2")
		req.Header.Set("X-Chunk-Sha256", sum(body))
		for k, v := range extra {
			req.Header.Set(k, v)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("the client could not read the answer: %v", err)
		}
		return resp
	}
	g.s.freeSpace = func(string) (uint64, error) { return 1, nil } // the disk is full
	for name, resp := range map[string]*http.Response{"disk full": put(c.Token, nil), "wrong token": put("nope", nil), "bad hash": put(c.Token, map[string]string{"X-Chunk-Sha256": sum([]byte("x"))})} {
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		want := map[string]int{"disk full": 507, "wrong token": 401, "bad hash": 507}[name]
		if resp.StatusCode != want || !resp.Close || !strings.Contains(string(b), `"error"`) {
			t.Errorf("%s: %d close=%v %s", name, resp.StatusCode, resp.Close, b)
		}
	}
	g.s.freeSpace = func(string) (uint64, error) { return 1 << 40, nil }
	if resp := put(c.Token, map[string]string{"X-Chunk-Sha256": sum([]byte("x"))}); resp.StatusCode != 422 || !strings.Contains(readAll(resp), `"error":"bad_chunk"`) {
		t.Errorf("a corrupted chunk: %d", resp.StatusCode)
	}
}

func readAll(r *http.Response) string {
	defer r.Body.Close()
	b, _ := io.ReadAll(r.Body)
	return string(b)
}

func itoa(n int) string { return strconv.Itoa(n) }

// 409 is only for cancelled; everything else is 422 with an error code, and a wrong state of the data call is one.
func TestStateConflictsAre422(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	g.sql(`UPDATE finetune_job SET status = 'uploading' WHERE id = $1`, c.ID)
	// complete before any chunk
	code, b := g.complete(c.ID, c.Token, "gguf", 1, []byte("x"))
	if code != http.StatusBadRequest && code != http.StatusUnprocessableEntity {
		t.Fatalf("%d %s", code, b)
	}
	g.sql(`UPDATE finetune_job SET artifact_chunks = 1 WHERE id = $1`, c.ID)
	if code, b = g.complete(c.ID, c.Token, "gguf", 1, []byte("x")); code != http.StatusUnprocessableEntity || !strings.Contains(string(b), `"error":"missing_chunks"`) {
		t.Fatalf("%d %s", code, b)
	}
	g.sql(`UPDATE finetune_job SET status = 'cancelled' WHERE id = $1`, c.ID)
	if code, b = g.complete(c.ID, c.Token, "gguf", 1, []byte("x")); code != http.StatusConflict || !strings.Contains(string(b), `"error":"cancelled"`) {
		t.Fatalf("%d %s", code, b)
	}
	// an error of the trainer API has the error and message keys
	code, b = g.tr("GET", tp(c.ID, "/spec"), "wrong", nil, nil)
	if code != 401 || !strings.Contains(string(b), `"error":"unauthorized"`) || !strings.Contains(string(b), `"message"`) {
		t.Fatalf("%d %s", code, b)
	}
}

// A heartbeat does not reset what the page shows; rows stop at the cap while the job goes on being updated.
func TestHeartbeatsAndTheEventCap(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	post := func(body string) {
		t.Helper()
		g.advance(time.Second)
		if code, b := g.tr("POST", tp(c.ID, "/events"), c.Token, []byte(body), nil); code != http.StatusNoContent {
			t.Fatalf("%d %s", code, b)
		}
	}
	post(`{"phase":"train","step":5,"total_steps":40,"loss":2.5,"eta_seconds":100}`)
	post(`{"phase":"merge","message":"merging"}`)
	post(`{"phase":"upload","message":"still uploading"}`)
	j := g.get(c.ID)
	if j.Phase != "upload" || j.Step != 5 || j.TotalSteps != 40 || j.Loss == nil || *j.Loss != 2.5 || j.ETASeconds == nil || *j.ETASeconds != 100 || j.Message != "still uploading" {
		t.Fatalf("%+v", j)
	}
	g.sql(`UPDATE finetune_job SET event_seq = $2 WHERE id = $1`, c.ID, maxEvents-1)
	g.sql(`DELETE FROM finetune_event WHERE job_id = $1`, c.ID)
	post(`{"phase":"train","step":6,"total_steps":40,"loss":2.4}`)
	post(`{"phase":"train","step":7,"total_steps":40,"loss":2.3}`)
	post(`{"phase":"train","step":8,"total_steps":40,"loss":2.2}`)
	if n := g.count(`SELECT count(*) FROM finetune_event WHERE job_id = $1`, c.ID); n != 1 {
		t.Fatalf("%d rows past the cap", n)
	}
	if j := g.get(c.ID); j.Step != 8 || j.Loss == nil || *j.Loss != 2.2 {
		t.Fatalf("the job stopped following: %+v", j)
	}
	if g.count(`SELECT event_seq FROM finetune_job WHERE id = $1`, c.ID) != maxEvents {
		t.Fatal("the counter went past the cap")
	}
}

// Failure and cancel during the evaluation, and DELETE of a ready job, take the model out of Ollama and its row out of Models.
func TestOrphansAreRemoved(t *testing.T) {
	gone := func(g *rig, name string) {
		t.Helper()
		if g.ol.has(name) || g.count(`SELECT count(*) FROM model WHERE id = $1`, name+":latest") != 0 {
			t.Fatalf("%s is still there", name)
		}
		if g.str(`SELECT model_name || model_id FROM finetune_job ORDER BY created_at DESC LIMIT 1`) != "" {
			t.Fatal("the job still names a model that is gone")
		}
	}
	// the evaluation fails: the model stays registered, the job says so, and Evaluate tries again
	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	g.ef.failAsk = true
	c := g.create(nil)
	g.upload(c.ID, c.Token, "gguf", gguf())
	if j := g.wait(c.ID, "ready", "failed"); j.Status != "failed" || !strings.Contains(j.Error, "evaluation") || !strings.Contains(j.Error, "press Evaluate") || j.ModelName != "kera-my-tune-1" || !g.ol.has("kera-my-tune-1") {
		t.Fatalf("%+v", j)
	}
	g.ef.mu.Lock()
	g.ef.failAsk = false
	g.ef.mu.Unlock()
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/evaluate", "", nil)
	if j := g.wait(c.ID, "ready", "failed"); j.Status != "ready" || j.Verdict != "better" || j.Error != "" {
		t.Fatalf("%+v", j)
	}
	g.ok("DELETE", "/api/v1/finetune/jobs/"+c.ID, "", nil)
	if g.ol.has("kera-my-tune-1") || g.count(`SELECT count(*) FROM model WHERE id LIKE 'kera-%'`) != 0 {
		t.Fatal("deleting the job left its model")
	}

	// cancelled while evaluating
	g = newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	g.ef.block = make(chan struct{})
	c = g.create(nil)
	g.upload(c.ID, c.Token, "gguf", gguf())
	g.wait(c.ID, "evaluating", "failed")
	g.until("both runs exist", func() bool { return g.count(`SELECT count(*) FROM eval_run`) == 2 })
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/cancel", "", nil)
	// the work stops, then removes the model, its row and its name
	g.until("the model is removed", func() bool { return g.str(`SELECT model_name FROM finetune_job`) == "" })
	gone(g, "kera-my-tune-1")
	if j := g.get(c.ID); j.Status != "cancelled" {
		t.Fatalf("%+v", j)
	}

	// DELETE of a ready job; a deployed one keeps its model
	g = newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	c = g.create(nil)
	g.upload(c.ID, c.Token, "gguf", gguf())
	g.wait(c.ID, "ready", "failed")
	g.ok("DELETE", "/api/v1/finetune/jobs/"+c.ID, "", nil)
	if g.ol.has("kera-my-tune-1") || g.count(`SELECT count(*) FROM model WHERE id = 'kera-my-tune-1:latest'`) != 0 || g.count(`SELECT count(*) FROM finetune_job`) != 0 {
		t.Fatal("a deleted ready job left its model")
	}
	c = g.create(nil)
	g.upload(c.ID, c.Token, "gguf", gguf())
	g.wait(c.ID, "ready", "failed")
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/deploy", "", nil)
	g.ok("DELETE", "/api/v1/finetune/jobs/"+c.ID, "", nil)
	if !g.ol.has("kera-my-tune-1") || g.count(`SELECT count(*) FROM model WHERE id = 'kera-my-tune-1:latest' AND NOT hidden`) != 1 {
		t.Fatal("a deployed model went with its job")
	}
}

// A set that lost its test questions does not fail the job after training: the model stays registered, cannot be
// deployed, and Evaluate runs it when the set has test questions again.
func TestMissingTestSplitKeepsTheModelAndEvaluateRuns(t *testing.T) {
	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	c := g.create(nil)
	var all string
	all = g.str(`SELECT cases::text FROM eval_set WHERE id = 'es1'`)
	g.sql(`UPDATE eval_set SET cases = (SELECT jsonb_agg(x) FROM jsonb_array_elements(cases) x WHERE x->>'split' = 'dev') WHERE id = 'es1'`)
	g.upload(c.ID, c.Token, "gguf", gguf())
	j := g.wait(c.ID, "ready", "failed")
	if j.Status != "ready" || j.Verdict != "" || j.Error != "" || j.ModelName != "kera-my-tune-1" || !strings.Contains(j.Message, "Not tested") || !g.ol.has("kera-my-tune-1") {
		t.Fatalf("%+v", j)
	}
	if code, b := g.do("POST", "/api/v1/finetune/jobs/"+c.ID+"/deploy", ""); code != http.StatusConflict || !strings.Contains(string(b), "tested") {
		t.Fatalf("an untested model was deployed: %d %s", code, b)
	}
	code, b := g.do("POST", "/api/v1/finetune/jobs/"+c.ID+"/evaluate", "")
	if code != http.StatusBadRequest || !strings.Contains(string(b), `"field":"eval_set_id"`) {
		t.Fatalf("still no test split: %d %s", code, b)
	}
	g.sql(`UPDATE eval_set SET cases = $1::jsonb WHERE id = 'es1'`, all)
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/evaluate", "", nil)
	j = g.wait(c.ID, "ready", "failed")
	if j.Status != "ready" || j.Verdict != "better" || j.Scores.N != 6 {
		t.Fatalf("%+v", j)
	}
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/deploy", "", nil)

	// from failed, while the model is still in Ollama; not once it is gone, nor from other states
	g.sql(`UPDATE finetune_job SET status = 'failed', verdict = '' WHERE id = $1`, c.ID)
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/evaluate", "", nil)
	g.wait(c.ID, "ready")
	g.sql(`UPDATE finetune_job SET status = 'failed' WHERE id = $1`, c.ID)
	g.ol.set(func(f *fakeOllama) { f.models = []string{"qwen2.5:1.5b"} })
	if code, _ := g.do("POST", "/api/v1/finetune/jobs/"+c.ID+"/evaluate", ""); code != http.StatusConflict {
		t.Fatalf("evaluate of a model that is gone: %d", code)
	}
	g.sql(`UPDATE finetune_job SET status = 'cancelled' WHERE id = $1`, c.ID)
	if code, _ := g.do("POST", "/api/v1/finetune/jobs/"+c.ID+"/evaluate", ""); code != http.StatusConflict {
		t.Fatalf("evaluate of a cancelled job: %d", code)
	}
}

// For private data the judge is checked again, and when it cannot be checked the evaluation does not run.
func TestEvaluationFailsClosedWhenTheJudgeCannotBeChecked(t *testing.T) {
	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	g.distill("priv", "private", 4, 1)
	c := g.create(map[string]any{"distill_job_id": "priv", "override": OverridePhrase})
	g.s.Models = func() (Models, error) { return nil, errors.New("the chat engine is not available") }
	g.upload(c.ID, c.Token, "gguf", gguf())
	if j := g.wait(c.ID, "ready", "failed"); j.Status != "failed" || !strings.Contains(j.Error, "could not be checked") {
		t.Fatalf("%+v", j)
	}
	if g.ef.plain+len(g.ef.variants) != 0 {
		t.Fatal("answers were asked anyway")
	}
}

// Deploy moves the status first, so two clicks deploy once, and un-hides the row written at registration.
func TestDeployOnceAndByTheStoredRow(t *testing.T) {
	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"}
	c := g.create(nil)
	g.upload(c.ID, c.Token, "gguf", gguf())
	g.wait(c.ID, "ready", "failed")
	g.prefix = "other" // the connection's prefix changed since the row was written
	var wg sync.WaitGroup
	codes := make([]int, 4)
	for i := range codes {
		wg.Go(func() { codes[i], _ = g.do("POST", "/api/v1/finetune/jobs/"+c.ID+"/deploy", "") })
	}
	wg.Wait()
	ok := 0
	for _, code := range codes {
		switch code {
		case 200:
			ok++
		case http.StatusConflict:
		default:
			t.Fatalf("%v", codes)
		}
	}
	if ok != 1 || g.get(c.ID).Status != "deployed" || g.str(`SELECT hidden::text FROM model WHERE id = 'kera-my-tune-1:latest'`) != "false" {
		t.Fatalf("%v", codes)
	}
	// a row that is gone puts the job back to ready
	g2 := newRig(t)
	g2.ol.models = []string{"qwen2.5:1.5b"}
	c2 := g2.create(nil)
	g2.upload(c2.ID, c2.Token, "gguf", gguf())
	g2.wait(c2.ID, "ready", "failed")
	g2.sql(`DELETE FROM model WHERE id = 'kera-my-tune-1:latest'`)
	if code, _ := g2.do("POST", "/api/v1/finetune/jobs/"+c2.ID+"/deploy", ""); code != http.StatusConflict || g2.get(c2.ID).Status != "ready" {
		t.Fatalf("%d %s", code, g2.get(c2.ID).Status)
	}
}

// Students say whether a job could use them now, with a reason.
func TestStudentsAreUsableOrSayWhy(t *testing.T) {
	g := newRig(t)
	g.ol.models = []string{"qwen2.5:1.5b"} // the others would have to be downloaded
	g.s.CanPull = func(_ context.Context, base string) error {
		if base == "qwen2.5:7b" {
			return errors.New("offline")
		}
		return nil
	}
	var out struct{ Students []Student }
	g.ok("GET", "/api/v1/finetune/new", "", &out)
	got := map[string]Student{}
	for _, s := range out.Students {
		got[s.ID] = s
	}
	if !got["qwen2.5-1.5b"].Usable || got["qwen2.5-1.5b"].Reason != "" || !got["mistral-7b-v0.3"].Usable {
		t.Fatalf("%+v", got)
	}
	if u := got["qwen2.5-7b"]; u.Usable || !strings.Contains(u.Reason, "qwen2.5:7b") || !strings.Contains(u.Reason, "offline") {
		t.Fatalf("%+v", u)
	}
	g.refused(map[string]any{"student": "qwen2.5-7b"}, "student")
	g.create(map[string]any{"student": "qwen2.5-1.5b"})
	// Ollama out of reach: none is usable
	g.s.Conn = func(context.Context) (models.Connection, error) {
		return models.Connection{ID: "ollama", Kind: "ollama", BaseURL: "http://127.0.0.1:1", Enabled: true, Implicit: true}, nil
	}
	g.ok("GET", "/api/v1/finetune/new", "", &out)
	for _, s := range out.Students {
		if s.Usable || !strings.Contains(s.Reason, "Ollama cannot be reached") {
			t.Fatalf("%+v", s)
		}
	}
}
