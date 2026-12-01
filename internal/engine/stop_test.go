package engine

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/chats"
	"github.com/cdmx-in/kera/internal/tools"
)

// A model that goes on repeating a refused call gets one closing call, not every round up to the cap.
func TestRepeatedRefusalsEndTheRun(t *testing.T) {
	h := newHarness(t)
	var ran atomic.Int32
	tools.Register(&textTool{id: "big-server", name: "big", body: func(int) string { ran.Add(1); return "same" }})
	m := h.ctxModel(t, func(n int, _ ctxReq, s *sse) { s.call(fmt.Sprintf("c%d", n), "big", `{"i":1}`) }) // never stops
	run := h.startCtx(t, &Request{ToolIDs: []string{"server:big-server"}, Temporary: true})
	reqs := m.requests()
	if len(reqs) != 6 || ran.Load() != 2 { // two run, three are refused, one closing call
		t.Fatalf("%d requests, %d tool runs", len(reqs), ran.Load())
	}
	if len(reqs[5].Tools) != 0 || reqs[5].last() != repeatStopNote {
		t.Fatalf("the closing call: %d tools, last %q", len(reqs[5].Tools), reqs[5].last())
	}
	// the model asked for the call again instead of answering: the caller still gets a reason, and a plain stop
	if !strings.Contains(run.stateText(), "kept repeating. The model gave no final answer.") || run.finish != "stop" {
		t.Fatalf("finish %q, answer %q", run.finish, run.stateText())
	}
	steps := h.stepsOf(t, run.ID)
	if last := steps[len(steps)-1]; last.Kind != "model" || last.Finish != "repeat_stop" {
		t.Fatalf("last step %+v", last)
	}
}

// An API caller that disconnects ends its run only when nothing could read the answer afterwards.
func TestRunStopsWhenAnAPICallerWithoutAChatLeaves(t *testing.T) {
	h := newHarness(t)
	seen := map[string]bool{}
	started := func() *Run {
		for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
			var found *Run
			h.e.runs.mu.Lock()
			for id, r := range h.e.runs.byID {
				if !seen[id] {
					found = r
				}
			}
			h.e.runs.mu.Unlock()
			if found != nil && found.stateText() != "" {
				seen[found.ID] = true
				return found
			}
		}
		t.Fatal("the run did not start")
		return nil
	}
	for _, c := range []struct{ name, extra, want string }{
		{"no chat", ``, "stopped"},
		{"no chat, streaming", `,"stream":true`, "stopped"},
		{"no chat, web app", `,"stream_format":"events"`, "done"},
		{"saved chat", `,"chat_id":"` + h.chat(t) + `"`, "done"},
	} {
		ctx, leave := context.WithCancel(auth.WithUser(context.Background(), h.u))
		r := httptest.NewRequest(http.MethodPost, "/v1/chat/completions",
			strings.NewReader(`{"model":"m1","messages":[{"role":"user","content":"slow"}]`+c.extra+`}`)).WithContext(ctx)
		gone := make(chan struct{})
		go func() { defer close(gone); h.e.completions(httptest.NewRecorder(), r) }()
		run := started()
		leave()
		<-gone
		wait(t, run)
		run.mu.Lock()
		status := run.state.Status
		run.mu.Unlock()
		if status != c.want {
			t.Errorf("%s: status %q, want %q", c.name, status, c.want)
		}
		h.e.Wait()
	}
}

// Stop while the history is being summarised ends the run there, and the trace does not call it an error.
func TestStopWhileSummarising(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()
	m := h.ctxModel(t, func(_ int, _ ctxReq, s *sse) { s.text("ok") })
	asked := make(chan struct{})
	m.onSummary = func() { close(asked) }
	h.set(t, map[string]any{"chat.compaction.enable": true, "chat.compaction.threshold": 100, "chat.compaction.retention": 30})
	cid := h.chat(t)
	var parent *string
	for i := range 6 {
		id := fmt.Sprint("s", i)
		if err := h.e.Chats.InsertMessage(ctx, &chats.Message{ID: id, ChatID: cid, ParentID: parent, Role: []string{"user", "assistant"}[i%2], Content: strings.Repeat("y", 200)}); err != nil {
			t.Fatal(err)
		}
		parent = ptr(id)
	}
	run, err := h.e.Start(ctx, h.u, &Request{Model: "ctx-m", StreamFormat: "events", ChatID: cid, ID: "a",
		UserMessage: &UserMessage{ID: "q", ParentID: parent, Content: "next"}})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-asked:
	case <-time.After(20 * time.Second):
		t.Fatal("no summary was asked for")
	}
	run.stop(errCancelled)
	wait(t, run)
	steps := h.stepsOf(t, run.ID)
	if len(steps) != 1 || steps[0].Name != "summarise" || steps[0].Error != "cancelled" || len(m.requests()) != 0 {
		t.Fatalf("steps %+v, %d model requests", steps, len(m.requests()))
	}
	if got := traceError(errCancelled, map[string]any{}); got != "cancelled" {
		t.Fatalf("a Stop during a model call is traced as %q", got)
	}
}
