package engine

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/cdmx-in/kera/internal/tools"
)

func TestAskAnswersLikeAnAPICall(t *testing.T) {
	h := newHarness(t)
	res, err := h.e.Ask(context.Background(), h.u, "m1", "hi")
	if err != nil || res.Text != "hello world" || res.Error != "" {
		t.Fatalf("got %+v, %v", res, err)
	}
	if res.Usage.PromptTokens != 10 || res.Usage.CompletionTokens != 2 {
		t.Fatalf("usage %+v", res.Usage)
	}
	if _, err := h.e.Ask(context.Background(), h.u, "nope", "hi"); err == nil {
		t.Fatal("an unknown model must fail before a run starts")
	}
}

func TestAskReportsToolCallsAndSources(t *testing.T) {
	h := newHarness(t)
	tools.Register(&fakeTools{readOnly: true})
	if _, err := h.pool.Exec(context.Background(), `INSERT INTO model (id, base_model_id, tools) VALUES ('agent', 'm1', '{"servers":["fake-server"]}')`); err != nil {
		t.Fatal(err)
	}
	res, err := h.e.Ask(context.Background(), h.u, "agent", "please use tool")
	if err != nil || res.Text != "done: tool says hi" {
		t.Fatalf("got %+v, %v", res, err)
	}
	if len(res.Tools) != 1 || res.Tools[0].Name != "fake_tool" || res.Tools[0].Result != "tool says hi" || len(res.Sources) != 1 {
		t.Fatalf("tools %+v sources %+v", res.Tools, res.Sources)
	}
}

func TestAskStopsWhenContextEnds(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	res, err := h.e.Ask(ctx, h.u, "m1", "slow please")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(res.Error, "cancelled") || len(res.Text) == 0 {
		t.Fatalf("want a stopped run with the partial text, got %+v", res)
	}
}

// An eval asks the same question many times with nobody watching: a tool that may change things is not offered,
// and the answer carries no note about it, which would be scored with it.
func TestAskOffersNoToolThatMayWrite(t *testing.T) {
	h := newHarness(t)
	tools.Register(&fakeTools{})
	if _, err := h.pool.Exec(context.Background(), `INSERT INTO model (id, base_model_id, tools) VALUES ('agent', 'm1', '{"servers":["fake-server"]}')`); err != nil {
		t.Fatal(err)
	}
	res, err := h.e.Ask(context.Background(), h.u, "agent", "please use tool")
	if err != nil || res.Error != "" {
		t.Fatalf("got %+v, %v", res, err)
	}
	for _, call := range res.Tools {
		if !call.Error {
			t.Fatalf("the writing tool ran: %+v", call)
		}
	}
	if strings.Contains(res.Text, "tool says hi") || strings.Contains(res.Text, "Test run") {
		t.Fatalf("answer %q", res.Text)
	}
}

func TestCompleteAndTaskModel(t *testing.T) {
	h := newHarness(t)
	out, used, err := h.e.Complete(context.Background(), h.u, "m1", "", "hi")
	if err != nil || out != "hello world" || used.PromptTokens != 10 || used.CompletionTokens != 2 {
		t.Fatalf("got %q, %v", out, err)
	}
	task := func() string {
		id, err := h.e.TaskModelID(context.Background(), h.u, "m1")
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	if task() != "" {
		t.Fatal("no task model is set by default")
	}
	if err := h.e.Settings.Set(context.Background(), "tasks.model_external", "m1", false); err != nil {
		t.Fatal(err)
	}
	if got := task(); got != "m1" {
		t.Fatalf("task model %q", got)
	}
	// a local model takes the local task model: its answers must not go to the external one
	ol := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"models":[{"model":"loc"}]}`))
	}))
	defer ol.Close()
	if _, err := h.pool.Exec(context.Background(), `INSERT INTO connection (id, kind, base_url) VALUES ('ol', 'ollama', $1)`, ol.URL); err != nil {
		t.Fatal(err)
	}
	if got, err := h.e.TaskModelID(context.Background(), h.u, "loc"); err != nil || got != "" {
		t.Fatalf("a local model got the task model %q, %v", got, err)
	}
}

// A long tool result is stored as a file for the model to read back; an Ask run leaves none behind.
func TestAskKeepsNoFiles(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()
	tools.Register(&fakeTools{readOnly: true})
	tools.Register(&filesTools{e: h.e})
	t.Cleanup(func() { tools.Register(inertSet("builtin:files")) })
	for _, q := range []string{
		`INSERT INTO model (id, base_model_id, tools) VALUES ('agent', 'm1', '{"servers":["fake-server"]}')`,
		`INSERT INTO config (key, value) VALUES ('tools.spill_chars', '1')`,
	} {
		if _, err := h.pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	res, err := h.e.Ask(ctx, h.u, "agent", "please use tool")
	if err != nil || res.Error != "" {
		t.Fatalf("got %+v, %v", res, err)
	}
	if !strings.Contains(res.Text, "is stored in file") {
		t.Fatalf("the result was not spilled: %.200s", res.Text)
	}
	var n int
	if err := h.pool.QueryRow(ctx, `SELECT count(*) FROM file`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("%d files left behind, %v", n, err)
	}
}
