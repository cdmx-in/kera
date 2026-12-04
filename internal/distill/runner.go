package distill

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/engine"
	"github.com/cdmx-in/kera/internal/evals"
)

const (
	answerLimit = 5 * time.Minute // one question, tools included
	queueSize   = 8
)

// Runner executes queued jobs one at a time. ponytail: single instance, in-memory queue; a restart fails queued and
// running jobs (New does that) instead of resuming them, but their answers stay and starting again asks only the rest.
type Runner struct {
	st     *Store
	models func() (Models, error)
	limit  time.Duration // per answer

	mu      sync.Mutex
	queue   chan queued
	stopped chan struct{} // closed when Loop has returned
	cancels map[string]context.CancelFunc
}

// queued is a job waiting its turn and who asked for it. The user travels with the item, not in a map: a job
// started again right after it ended must not lose its user to the end of its previous run.
type queued struct {
	id string
	u  *auth.User
}

func newRunner(st *Store, models func() (Models, error)) *Runner {
	return &Runner{st: st, models: models, limit: answerLimit, queue: make(chan queued, queueSize), stopped: make(chan struct{}), cancels: map[string]context.CancelFunc{}}
}

// Enqueue puts a queued job behind the others; u is who asks the questions.
func (r *Runner) Enqueue(id string, u *auth.User) error {
	select {
	case r.queue <- queued{id, u}:
		return nil
	default:
		return api.Errf(http.StatusTooManyRequests, "queue_full", "too many jobs are waiting; try again in a moment")
	}
}

func (r *Runner) forget(id string) {
	r.mu.Lock()
	delete(r.cancels, id)
	r.mu.Unlock()
}

// Cancel stops a queued or running job.
func (r *Runner) Cancel(ctx context.Context, id string) error {
	tag, err := r.st.db.Exec(ctx, `UPDATE distill_job SET status = 'cancelled', finished_at = now(), updated_at = now() WHERE id = $1 AND status = 'queued'`, id)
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
		job, err := r.st.getJob(ctx, id)
		if err != nil {
			return err
		}
		return conflict("this job is " + job.Status + ", not queued or running")
	}
	cancel()
	return nil
}

// Loop runs queued jobs until ctx ends.
func (r *Runner) Loop(ctx context.Context) {
	defer close(r.stopped)
	for {
		select {
		case <-ctx.Done():
			return
		case q := <-r.queue:
			r.execute(ctx, q.id, q.u)
		}
	}
}

// wait blocks until the loop has returned (a running job is then marked failed, so this must happen while the
// database is open) or d has passed.
func (r *Runner) wait(d time.Duration) {
	select {
	case <-r.stopped:
	case <-time.After(d):
		slog.Warn("distill: a job was still running at shutdown; the restart sweep will mark it failed")
	}
}

func (r *Runner) fail(ctx context.Context, id, msg string) {
	if _, err := r.st.db.Exec(ctx, `UPDATE distill_job SET status = 'failed', error = $2, finished_at = now(), updated_at = now() WHERE id = $1`, id, msg); err != nil {
		slog.Warn("distill: mark failed", "job", id, "err", err)
	}
}

type todo struct{ id, question, reference string }

// execute asks every question that has no answer yet.
func (r *Runner) execute(parent context.Context, id string, u *auth.User) {
	defer r.forget(id)
	ctx := context.WithoutCancel(parent) // bookkeeping still lands while a stop is being handled
	job, err := r.st.getJob(ctx, id)
	if err != nil || job.Status != "queued" || u == nil { // cancelled while waiting, deleted, or its starter is gone
		return
	}
	m, err := r.models()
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
	tag, err := r.st.db.Exec(ctx, `UPDATE distill_job SET status = 'running', started_at = now(), updated_at = now(), error = '' WHERE id = $1 AND status = 'queued'`, id)
	if err != nil {
		r.fail(ctx, id, "could not start the job: "+err.Error())
		return
	}
	if tag.RowsAffected() == 0 {
		return
	}
	// a dropped row is never asked: a question that cannot be answered is dropped in review, and the job goes on without it
	rows, err := r.st.db.Query(ctx, `SELECT id, question, reference FROM distill_example WHERE job_id = $1 AND answer = '' AND status <> 'dropped' ORDER BY position`, id)
	if err != nil {
		r.fail(ctx, id, err.Error())
		return
	}
	var pending []todo
	for rows.Next() {
		var t todo
		if err := rows.Scan(&t.id, &t.question, &t.reference); err != nil {
			rows.Close()
			r.fail(ctx, id, err.Error())
			return
		}
		pending = append(pending, t)
	}
	rows.Close()

	var (
		wg       sync.WaitGroup
		mu       sync.Mutex
		failures int
		firstErr string
		limitHit atomic.Bool
		sem      = make(chan struct{}, min(max(job.Settings.Parallel, 1), 8))
	)
	limitHit.Store(job.Tokens >= job.Settings.SpendLimit)
	spend := func(n int) {
		var total int64
		err := r.st.db.QueryRow(ctx, `UPDATE distill_job SET tokens = tokens + $2 WHERE id = $1 RETURNING tokens`, id, n).Scan(&total)
		if err != nil {
			slog.Warn("distill: tokens", "job", id, "err", err)
			return
		}
		if total >= job.Settings.SpendLimit {
			limitHit.Store(true)
		}
	}
loop:
	for _, t := range pending {
		if limitHit.Load() {
			break
		}
		select {
		case sem <- struct{}{}:
		case <-runCtx.Done():
			break loop
		}
		if limitHit.Load() { // a running answer reached the limit while this one waited
			<-sem
			break
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			if err := r.answer(runCtx, m, u, job, t, spend); err != nil && runCtx.Err() == nil {
				slog.Warn("distill: answer", "job", id, "example", t.id, "err", err)
				mu.Lock()
				failures++
				if firstErr == "" {
					firstErr = err.Error()
				}
				mu.Unlock()
			}
		}()
	}
	wg.Wait()

	r.st.refreshDone(ctx, id)
	var left int
	if err := r.st.db.QueryRow(ctx, `SELECT count(*) FROM distill_example WHERE job_id = $1 AND answer = '' AND status <> 'dropped'`, id).Scan(&left); err != nil {
		slog.Warn("distill: count unanswered", "job", id, "err", err)
	}
	status, msg := "review", ""
	switch {
	case parent.Err() != nil: // the server is shutting down, not an admin stopping the job
		status, msg = "failed", restartMsg
	case runCtx.Err() != nil:
		status = "cancelled"
	case left > 0 && limitHit.Load():
		status, msg = "failed", fmt.Sprintf("The spend limit of %d tokens was reached with %d questions not asked. The answers so far are kept: raise the limit and start the job again.", job.Settings.SpendLimit, left)
	case left > 0:
		status, msg = "failed", fmt.Sprintf("%d of %d answers failed: %s. The answers so far are kept: start the job again to ask the rest, or drop the questions that cannot be answered.", failures, len(pending), clip(firstErr, 300))
	}
	if _, err := r.st.db.Exec(ctx, `UPDATE distill_job SET status = $2, error = $3, finished_at = now(), updated_at = now() WHERE id = $1 AND status = 'running'`, id, status, msg); err != nil {
		slog.Warn("distill: finish", "job", id, "err", err)
	}
}

// answer asks the teacher one question, stores the answer at once (it is paid for), then has it judged when the
// example has a reference. A judge that fails or cannot be read leaves the example for a person.
// ponytail: an answer already stored is not judged again on a resume.
func (r *Runner) answer(ctx context.Context, m Models, u *auth.User, job Job, t todo, spend func(int)) error {
	qctx, cancel := context.WithTimeout(ctx, r.limit)
	res, err := m.Ask(qctx, u, job.TeacherModel, t.question, engine.AskOptions{})
	cancel()
	used := res.Usage.PromptTokens + res.Usage.CompletionTokens
	if used == 0 {
		chars := len(t.question) + len(res.Text)
		for _, c := range res.Tools {
			chars += len(c.Result)
		}
		used = chars / 4
	}
	spend(used)
	switch {
	case err != nil:
		return err
	case res.Error != "":
		return errors.New(res.Error)
	case strings.TrimSpace(res.Text) == "":
		return errors.New("the teacher returned an empty answer")
	}
	if _, err := r.st.db.Exec(context.WithoutCancel(ctx), `UPDATE distill_example SET answer = $2 WHERE id = $1 AND answer = ''`, t.id, res.Text); err != nil {
		return err
	}
	r.st.refreshDone(context.WithoutCancel(ctx), job.ID)
	if job.JudgeModel == "" || t.reference == "" {
		return nil
	}
	jctx, jcancel := context.WithTimeout(ctx, r.limit)
	j, tokens, err := evals.Judge(jctx, m, u, job.JudgeModel, t.question, t.reference, res.Text)
	jcancel()
	if tokens == 0 {
		tokens = (len(t.question) + len(t.reference) + len(res.Text)) / 4
	}
	spend(tokens)
	if err != nil || j.Score == nil {
		return nil
	}
	status := "pending"
	if job.Settings.DropBelow > 0 && *j.Score < job.Settings.DropBelow {
		status = "dropped"
	}
	// only a row nobody has reviewed meanwhile
	_, err = r.st.db.Exec(context.WithoutCancel(ctx), `UPDATE distill_example SET judge_score = $2, status = $3 WHERE id = $1 AND status = 'pending' AND NOT edited`, t.id, *j.Score, status)
	return err
}

// clip cuts s to n bytes without leaving half a character.
func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "") + "..."
}
