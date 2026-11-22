package engine

import (
	"context"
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
	tools.Register(&fakeTools{})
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

func TestCompleteAndTaskModel(t *testing.T) {
	h := newHarness(t)
	out, err := h.e.Complete(context.Background(), h.u, "m1", "", "hi")
	if err != nil || out != "hello world" {
		t.Fatalf("got %q, %v", out, err)
	}
	if h.e.TaskModelID(context.Background()) != "" {
		t.Fatal("no task model is set by default")
	}
	if err := h.e.Settings.Set(context.Background(), "tasks.model_external", "m1", false); err != nil {
		t.Fatal(err)
	}
	if got := h.e.TaskModelID(context.Background()); got != "m1" {
		t.Fatalf("task model %q", got)
	}
}
