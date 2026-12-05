package finetune

import (
	"archive/tar"
	"bytes"
	"net/http"
	"strings"
	"testing"
	"time"
)

func evilTar() []byte {
	var b bytes.Buffer
	tw := tar.NewWriter(&b)
	for _, f := range []struct{ name, body string }{{"adapter_config.json", `{}`}, {"adapter_model.safetensors", "w"}, {"../evil.safetensors", "no"}} {
		_ = tw.WriteHeader(&tar.Header{Name: f.name, Mode: 0o600, Size: int64(len(f.body)), Typeflag: tar.TypeReg})
		_, _ = tw.Write([]byte(f.body))
	}
	_ = tw.Close()
	return b.Bytes()
}

// A trainer that polls complete after the job failed because the upload was bad is told so, with the job's own message and
// every time it asks, never wrong_state. The verifier is made slower than the poll, so the order is the same on any machine.
func TestPollAfterABadUploadFailedTheJob(t *testing.T) {
	g := newRig(t)
	g.ol.setAdapters(true)
	g.ol.models = []string{"mistral:7b"}
	c := g.create(map[string]any{"student": "mistral-7b-v0.3"})
	data := evilTar()
	g.s.verifyDelay = 300 * time.Millisecond
	cs := int(g.s.chunkBytes)
	total := (len(data) + cs - 1) / cs
	for i := range total {
		g.chunk(c.ID, c.Token, "adapter", i, total, data[i*cs:min(len(data), (i+1)*cs)])
	}
	if code, b := g.complete(c.ID, c.Token, "adapter", total, data); code != http.StatusAccepted {
		t.Fatalf("%d %s", code, b)
	}
	if j := g.wait(c.ID, "failed", "ready"); j.Status != "failed" {
		t.Fatalf("%+v", j)
	}
	for range 3 {
		code, b := g.complete(c.ID, c.Token, "adapter", total, data)
		if code != http.StatusUnprocessableEntity || !strings.Contains(string(b), `"error":"bad_artifact"`) || !strings.Contains(string(b), "leaves its directory") || strings.Contains(string(b), "wrong_state") {
			t.Fatalf("%d %s", code, b)
		}
	}
	// other calls of a failed job are still wrong_state, and a job that failed for another reason says wrong_state to complete too
	if code, b := g.tr("POST", tp(c.ID, "/events"), c.Token, []byte(`{"phase":"upload"}`), nil); code != http.StatusUnprocessableEntity || !strings.Contains(string(b), "wrong_state") {
		t.Fatalf("%d %s", code, b)
	}
	g2 := newRig(t)
	c2 := g2.create(nil)
	g2.sql(`UPDATE finetune_job SET status = 'failed', error = 'Ollama said no.' WHERE id = $1`, c2.ID)
	if code, b := g2.complete(c2.ID, c2.Token, "gguf", 1, []byte("x")); code != http.StatusUnprocessableEntity || !strings.Contains(string(b), "wrong_state") {
		t.Fatalf("%d %s", code, b)
	}
}

// A whole-file mismatch is said every time too, until chunks of a new upload are taken.
func TestHashMismatchIsSaidEveryTime(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	data := gguf()
	cs := int(g.s.chunkBytes)
	total := (len(data) + cs - 1) / cs
	for i := range total {
		g.chunk(c.ID, c.Token, "gguf", i, total, data[i*cs:min(len(data), (i+1)*cs)])
	}
	for range 3 {
		if code, b := g.completeWait(c.ID, c.Token, "gguf", total, []byte("not the file")); code != http.StatusUnprocessableEntity || !strings.Contains(string(b), `"error":"bad_artifact"`) {
			t.Fatalf("%d %s", code, b)
		}
	}
	if code, b := g.chunk(c.ID, c.Token, "gguf", 0, total, data[:cs]); code != http.StatusNoContent {
		t.Fatalf("%d %s", code, b)
	}
	if code, b := g.complete(c.ID, c.Token, "gguf", total, data); code != http.StatusUnprocessableEntity || !strings.Contains(string(b), "missing_chunks") {
		t.Fatalf("%d %s", code, b)
	}
}
