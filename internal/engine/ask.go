package engine

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/models"
)

// ToolCall is one server-side tool call of an Ask run.
type ToolCall struct {
	Name   string          `json:"name"`
	Args   json.RawMessage `json:"args"`
	Result string          `json:"result"`
	Error  bool            `json:"error,omitempty"`
}

// AskResult is what a person (or an API client) would get back for one question.
type AskResult struct {
	Text    string
	Tools   []ToolCall
	Sources []Source
	Usage   Usage
	Error   string // why the run failed or stopped; Text may still hold a partial answer
}

// Ask runs one question through the same path as POST /api/chat/completions
// without a chat (nothing is stored), as u, and waits for the answer. The
// evals runner uses it; ctx cancels the run.
func (e *Engine) Ask(ctx context.Context, u *auth.User, model, prompt string) (AskResult, error) {
	req := &Request{Model: model, Messages: []WireMessage{{Role: "user", Content: mustMarshal(prompt, `""`)}}, Params: map[string]any{}}
	run, err := e.Start(ctx, u, req)
	if err != nil {
		return AskResult{}, err
	}
	stop := context.AfterFunc(ctx, func() {
		if run.cancel != nil {
			run.cancel(errCancelled)
		}
	})
	defer stop()
	for {
		_, wake, fin := run.next(1 << 62) // no events wanted, only the wake-up
		if fin {
			break
		}
		<-wake
	}
	run.mu.Lock()
	defer run.mu.Unlock()
	res := AskResult{Text: run.roundText, Sources: append([]Source(nil), run.state.Sources...), Usage: run.usage}
	if strings.TrimSpace(res.Text) == "" {
		res.Text = run.state.Text()
	}
	for _, t := range run.tools {
		res.Tools = append(res.Tools, ToolCall{Name: t.Name, Args: t.Args, Result: t.Result, Error: t.Error})
	}
	switch {
	case run.state.Status == "error":
		res.Error = coalesce(run.state.Error, "the run failed")
	case run.state.Status == "stopped":
		res.Error = errCancelled.Error()
	}
	return res, nil
}

// Complete asks model one question with an optional system prompt and no
// tools, knowledge or memory (the judge of an eval run).
func (e *Engine) Complete(ctx context.Context, u *auth.User, model, system, user string) (string, error) {
	m, err := e.Models.Resolve(ctx, u, model)
	if err != nil {
		return "", err
	}
	if m.Kind != "" {
		return "", models.ErrNotChat
	}
	m.UserHeaders = m.Connection.UserHeaders(u)
	cctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	text, _, err := e.complete(cctx, m, system, user)
	if err != nil && errors.Is(context.Cause(ctx), context.Canceled) {
		return "", context.Canceled
	}
	return text, err
}

// TaskModelID is the model background tasks use for external chats (the
// default judge); empty when none is configured.
func (e *Engine) TaskModelID(ctx context.Context) string {
	var id string
	e.setting(ctx, "tasks.model_external", &id)
	return id
}
