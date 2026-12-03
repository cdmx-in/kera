package evals

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/engine"
)

const (
	concurrency = 4               // answers asked at once
	answerLimit = 5 * time.Minute // one question, tools included
	toolKeep    = 6000            // characters of each tool result stored with an answer
	queueSize   = 64              // runs that can wait behind the one running
)

// Models is what a run needs from the chat engine.
type Models interface {
	Ask(ctx context.Context, u *auth.User, model, prompt string, o engine.AskOptions) (engine.AskResult, error)
	Complete(ctx context.Context, u *auth.User, model, system, user string) (string, engine.Usage, error)
	TaskModelID(ctx context.Context, u *auth.User, model string) (string, error)
}

// Runner executes queued runs one at a time. ponytail: single instance, in-memory queue; a restart fails
// queued and running runs (Mount does that) instead of resuming them.
type Runner struct {
	st     *Store
	models func() (Models, error)

	mu      sync.Mutex
	queue   chan string
	users   map[string]*auth.User
	options map[string]engine.AskOptions // how an improver run asks; like users, only in memory
	cancels map[string]context.CancelFunc
}

func newRunner(st *Store, models func() (Models, error)) *Runner {
	return &Runner{st: st, models: models, queue: make(chan string, queueSize), users: map[string]*auth.User{}, options: map[string]engine.AskOptions{}, cancels: map[string]context.CancelFunc{}}
}

// Enqueue puts a created run (status queued) behind the others.
func (r *Runner) Enqueue(runID string, u *auth.User, o engine.AskOptions) error {
	r.mu.Lock()
	r.users[runID], r.options[runID] = u, o
	r.mu.Unlock()
	select {
	case r.queue <- runID:
		return nil
	default:
		r.forget(runID)
		return api.Errf(http.StatusTooManyRequests, "queue_full", "too many runs are waiting; try again when one has finished")
	}
}

func (r *Runner) forget(id string) {
	r.mu.Lock()
	delete(r.users, id)
	delete(r.options, id)
	delete(r.cancels, id)
	r.mu.Unlock()
}

// Cancel stops a queued or running run.
func (r *Runner) Cancel(ctx context.Context, id string) error {
	tag, err := r.st.db.Exec(ctx, `UPDATE eval_run SET status = 'cancelled', finished_at = now() WHERE id = $1 AND status = 'queued'`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() > 0 {
		return nil
	}
	r.mu.Lock()
	cancel := r.cancels[id]
	r.mu.Unlock()
	if cancel == nil {
		run, err := r.st.getRun(ctx, id)
		if err != nil {
			return err
		}
		return conflict("this run is already " + run.Status)
	}
	cancel()
	return nil
}

// Loop runs queued runs until ctx ends.
func (r *Runner) Loop(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case id := <-r.queue:
			r.execute(ctx, id)
		}
	}
}

func (r *Runner) fail(ctx context.Context, id, msg string) {
	if _, err := r.st.db.Exec(ctx, `UPDATE eval_run SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, id, msg); err != nil {
		slog.Warn("evals: mark failed", "run", id, "err", err)
	}
}

func (r *Runner) execute(parent context.Context, id string) {
	r.mu.Lock()
	u, opts := r.users[id], r.options[id]
	r.mu.Unlock()
	defer r.forget(id)
	ctx := context.WithoutCancel(parent) // bookkeeping still lands while a stop is being handled
	run, err := r.st.getRun(ctx, id)
	if err != nil || run.Status != "queued" || u == nil { // cancelled while waiting, deleted, or its starter is gone
		return
	}
	m, err := r.models()
	if err != nil {
		r.fail(ctx, id, err.Error())
		return
	}
	set, err := r.st.getSet(ctx, run.SetID)
	if err != nil {
		r.fail(ctx, id, err.Error())
		return
	}
	runCtx, cancel := context.WithCancel(parent)
	defer cancel()
	r.mu.Lock()
	r.cancels[id] = cancel
	r.mu.Unlock()
	// only from queued: it may have been cancelled since it was read
	tag, err := r.st.db.Exec(ctx, `UPDATE eval_run SET status = 'running', started_at = now() WHERE id = $1 AND status = 'queued'`, id)
	if err != nil {
		slog.Warn("evals: mark running", "run", id, "err", err)
	} else if tag.RowsAffected() == 0 {
		return
	}

	var wg sync.WaitGroup
	sem := make(chan struct{}, concurrency)
	var mu sync.Mutex
	jobs, failures, firstErr := 0, 0, ""
	cases := casesOf(set.Cases, run.Split)
loop:
	for rep := 0; rep < run.Repeats; rep++ {
		for _, c := range cases {
			select {
			case sem <- struct{}{}:
			case <-runCtx.Done():
				break loop
			}
			jobs++
			wg.Add(1)
			go func() {
				defer wg.Done()
				defer func() { <-sem }()
				row := r.answer(runCtx, m, u, opts, run, c, rep)
				if runCtx.Err() != nil && row.Error != "" {
					return // stopped mid-answer: nothing worth keeping
				}
				if err := r.st.insertResult(ctx, r.st.db, id, row); err != nil {
					slog.Warn("evals: store result", "run", id, "case", c.ID, "err", err)
				}
				if _, err := r.st.db.Exec(ctx, `UPDATE eval_run SET done = done + 1 WHERE id = $1`, id); err != nil {
					slog.Warn("evals: progress", "run", id, "err", err)
				}
				if row.Error != "" {
					mu.Lock()
					failures++
					firstErr = coalesce(firstErr, row.Error)
					mu.Unlock()
				}
			}()
		}
	}
	wg.Wait()

	status, msg := "done", ""
	switch {
	case runCtx.Err() != nil:
		status = "cancelled"
	case jobs > 0 && failures == jobs:
		status, msg = "failed", firstErr
	}
	summary := json.RawMessage(`{}`)
	if rows, err := r.st.loadRows(ctx, id); err == nil && len(rows) > 0 {
		summary, _ = json.Marshal(Summarize(rows))
	}
	if _, err := r.st.db.Exec(ctx, `UPDATE eval_run SET status = $2, error = $3, summary = $4, finished_at = now() WHERE id = $1`, id, status, msg, summary); err != nil {
		slog.Warn("evals: finish", "run", id, "err", err)
	}
}

func coalesce(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// casesOf is the questions of one split; "" is all of them.
func casesOf(all []Case, split string) []Case {
	if split == "" {
		return all
	}
	var out []Case
	for _, c := range all {
		if c.Split == split {
			out = append(out, c)
		}
	}
	return out
}

// answer asks the model one question, scores the answer and has it judged.
func (r *Runner) answer(ctx context.Context, m Models, u *auth.User, opts engine.AskOptions, run RunRow, c Case, rep int) Row {
	row := Row{CaseID: c.ID, Rep: rep, System: "kb", Answerable: c.Answerable}
	facts, _ := compileFacts(c.Facts) // validated when the set was saved
	start := time.Now()
	qctx, cancel := context.WithTimeout(ctx, answerLimit)
	res, err := m.Ask(qctx, u, run.ModelID, c.Q, opts)
	cancel()
	secs := time.Since(start).Seconds()
	row.Seconds = &secs
	switch {
	case err != nil:
		row.Error = err.Error()
	case res.Error != "":
		row.Error = res.Error
	}
	row.Answer = res.Text
	row.Facts = factsScore(res.Text, facts)
	row.Usage = Usage{PromptTokens: res.Usage.PromptTokens, CompletionTokens: res.Usage.CompletionTokens, TotalTokens: res.Usage.PromptTokens + res.Usage.CompletionTokens}
	row.Sources = len(res.Sources)
	var seen strings.Builder
	for _, t := range res.Tools {
		seen.WriteString(t.Result)
		seen.WriteByte('\n')
		row.Tools = append(row.Tools, Tool{Name: t.Name, Args: t.Args, Result: clip(t.Result, toolKeep), Error: t.Error})
	}
	if len(res.Sources) > 0 {
		b, _ := json.Marshal(res.Sources)
		seen.Write(b)
	}
	if len(res.Tools) > 0 || len(res.Sources) > 0 {
		ev := factsScore(seen.String(), facts)
		row.Evidence = &ev
	}
	if run.JudgeModel != "" && ctx.Err() == nil && err == nil {
		out, used, jerr := m.Complete(ctx, u, run.JudgeModel, "", judgePrompt(c.Q, c.Ref, res.Text, c.Answerable))
		row.Usage.JudgeTokens = used.PromptTokens + used.CompletionTokens
		if jerr != nil {
			row.JudgeNote = "judge failed: " + clip(jerr.Error(), 120)
		} else {
			j := parseJudgement(out)
			row.JudgeScore, row.JudgeInvented, row.JudgeNote = j.Score, j.Invented, j.Note
		}
	}
	return row
}

// clip cuts s to n bytes without leaving half a character, which a text column would refuse.
func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "")
}

// resolveJudge returns the judge model for a run of model: explicit, else the task model; "" turns judging off.
func resolveJudge(ctx context.Context, m Models, u *auth.User, model string, want bool, explicit string) (string, error) {
	if !want {
		return "", nil
	}
	if j := strings.TrimSpace(explicit); j != "" {
		return j, nil
	}
	j, err := m.TaskModelID(ctx, u, model)
	if err != nil {
		return "", err
	}
	if j != "" {
		return j, nil
	}
	return "", api.FieldErr("judge_model", "no_judge", "no judge model: pick one, or set a task model for this kind of model (local or external) in Settings > Tasks")
}
