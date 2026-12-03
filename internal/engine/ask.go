package engine

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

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

// AskOptions change how Ask runs a question.
type AskOptions struct {
	Variant *models.Variant // answer as this version of the assistant
	// CoworkPrompt asks the question as the goal of a Cowork task with these task instructions: like a test run of a
	// task (nobody is watching, only reading, and the answer says what was left out).
	CoworkPrompt string
}

// resolve is the model a run uses: as stored, or as the given version of it.
func (e *Engine) resolve(ctx context.Context, u *auth.User, model string, v *models.Variant) (*models.Resolved, error) {
	if v != nil {
		return e.Models.Variant(ctx, u, model, *v)
	}
	return e.Models.Resolve(ctx, u, model)
}

// Ask runs one question through the same path as POST /api/chat/completions
// without a chat (nothing is stored), as u, and waits for the answer. The
// evals runner uses it; ctx cancels the run. Nobody watches and a question is
// asked many times, so only tools that change nothing are offered (NoWrites).
func (e *Engine) Ask(ctx context.Context, u *auth.User, model, prompt string, o AskOptions) (AskResult, error) {
	req := &Request{Model: model, Messages: []WireMessage{{Role: "user", Content: mustMarshal(prompt, `""`)}}, Params: map[string]any{}, NoWrites: true,
		Variant: o.Variant, CoworkPrompt: o.CoworkPrompt, Unattended: o.CoworkPrompt != "", ReadOnly: o.CoworkPrompt != ""}
	run, err := e.Start(ctx, u, req)
	if err != nil {
		return AskResult{}, err
	}
	defer e.dropRunFiles(context.WithoutCancel(ctx), u.ID, run.MessageID)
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

// WithheldInTest lists, as provider/function, the tools a run of Ask would leave out because they may change things.
// ponytail: inlet hooks are not run, so a tool a hook would switch off is still listed (the caller refuses too much,
// never too little).
func (e *Engine) WithheldInTest(ctx context.Context, u *auth.User, model string, o AskOptions) ([]string, error) {
	m, err := e.resolve(ctx, u, model, o.Variant)
	if err != nil {
		return nil, err
	}
	if m.Kind != "" {
		return nil, models.ErrNotChat
	}
	m.UserHeaders = m.Connection.UserHeaders(u)
	x := &exec{u: u, m: m, req: &Request{Model: model, Params: map[string]any{}, NoWrites: true}, disabledNames: map[string]bool{}}
	ctx = auth.WithUser(ctx, u)
	x.profile = e.profile(ctx, u)
	x.features = e.features(ctx, x)
	if _, _, err := e.assembleTools(ctx, x); err != nil {
		return nil, err
	}
	return x.withheldFrom, nil
}

// dropRunFiles removes what a run without a chat stored (long tool results, code outputs, files a tool returned):
// nothing can open them again, and an Ask run leaves nothing behind. Every such writer notes the message id.
func (e *Engine) dropRunFiles(ctx context.Context, userID, messageID string) {
	rows, err := e.DB.Query(ctx, `SELECT id FROM file WHERE user_id = $1 AND meta->>'message_id' = $2`, userID, messageID)
	if err != nil {
		slog.Warn("ask: list run files", "err", err)
		return
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		slog.Warn("ask: list run files", "err", err)
		return
	}
	for _, id := range ids {
		if err := e.Files.Delete(ctx, id); err != nil {
			slog.Warn("ask: delete run file", "file", id, "err", err)
		}
	}
}

// Complete asks model one question with an optional system prompt and no
// tools, knowledge or memory (the judge of an eval run, the improver), and
// returns the tokens it used. A context without a deadline gets 3 minutes.
func (e *Engine) Complete(ctx context.Context, u *auth.User, model, system, user string) (string, Usage, error) {
	m, err := e.Models.Resolve(ctx, u, model)
	if err != nil {
		return "", Usage{}, err
	}
	if m.Kind != "" {
		return "", Usage{}, models.ErrNotChat
	}
	m.UserHeaders = m.Connection.UserHeaders(u)
	cctx, cancel := ctx, context.CancelFunc(func() {})
	if _, ok := ctx.Deadline(); !ok {
		cctx, cancel = context.WithTimeout(ctx, 3*time.Minute)
	}
	defer cancel()
	text, pu, err := e.complete(cctx, m, system, user)
	used := Usage{PromptTokens: pu.PromptTokens, CompletionTokens: pu.CompletionTokens}
	if err != nil && errors.Is(context.Cause(ctx), context.Canceled) {
		return "", used, context.Canceled
	}
	return text, used, err
}

// TaskModelID is the model background tasks use for chats of model (the default judge of its eval runs): the local
// task model for a local model, so what it answers is not sent to a hosted one. Empty when none is configured.
func (e *Engine) TaskModelID(ctx context.Context, u *auth.User, model string) (string, error) {
	m, err := e.Models.Resolve(ctx, u, model)
	if err != nil {
		return "", err
	}
	key := "tasks.model_external"
	if m.Local {
		key = "tasks.model_local"
	}
	var id string
	e.setting(ctx, key, &id)
	return id, nil
}
