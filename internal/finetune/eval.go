package finetune

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/engine"
	"github.com/cdmx-in/kera/internal/evals"
	"github.com/cdmx-in/kera/internal/models"
)

// testRepeats is how many times each test question is asked of each side: the answers of a small model vary, and the
// verdict should not hang on one draw. (The Improver asks twice, too.)
const testRepeats = 2

func finished(status string) bool {
	return status == "done" || status == "failed" || status == "cancelled"
}

// notEvaluated parks a registered model whose eval set has no test questions: ready, with no verdict, and no deploy.
func (s *Service) notEvaluated(ctx context.Context, id string) error {
	_, err := s.DB.Exec(ctx, `UPDATE finetune_job SET status = 'ready', phase = 'evaluate', verdict = '', message = $2, finished_at = now(), updated_at = now() WHERE id = $1 AND status = 'evaluating'`,
		id, "Not tested yet: the eval set has no test questions. Add some, then press Evaluate.")
	return err
}

// evaluate asks the test questions of the eval set twice over, once as the assistant is and once with the tuned model in
// its place, has both graded by the judge chosen when the job was made, and stores the scores and the verdict.
func (s *Service) evaluate(ctx context.Context, j rec, u *auth.User, modelID string) error {
	tag, err := s.DB.Exec(ctx, `UPDATE finetune_job SET status = 'evaluating', phase = 'evaluate', message = 'asking the test questions', updated_at = now()
		WHERE id = $1 AND status IN ('registering', 'evaluating')`, j.ID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errStopped
	}
	// the set lost its test questions since the job was made: the model is trained and registered, so it stays so, not
	// evaluated, until the set has test questions again and an admin asks for the evaluation (POST .../evaluate)
	set, err := s.Evals.Set(ctx, j.EvalSetID)
	var ae *api.Error
	if errors.As(err, &ae) && ae.Status == http.StatusNotFound || err == nil && len(testCases(set.Cases)) == 0 {
		return s.notEvaluated(ctx, j.ID)
	}
	if err != nil {
		return err
	}
	// the tuned model is the assistant with another base model: its instructions and reasoning effort stay
	var system, effort string
	if err := s.DB.QueryRow(ctx, `SELECT system_prompt, COALESCE(params->>'reasoning_effort', '') FROM model WHERE id = $1 AND COALESCE(base_model_id, '') <> ''`, j.AssistantID).Scan(&system, &effort); err != nil {
		return fmt.Errorf("the assistant %s is gone or is no longer an assistant", j.AssistantID)
	}
	if j.Locality == "private" {
		// the test questions go to the assistant and the answers and references to the judge: both must still be local,
		// and when that cannot be checked the evaluation does not run (fail closed)
		m, err := s.Models()
		if err != nil {
			return errors.New("this data is private and the assistant and judge models could not be checked (" + clip(err.Error(), 100) + "): the evaluation did not run")
		}
		if local, err := m.Local(ctx, u, j.AssistantID); err != nil || !local {
			return errors.New("this data is private and the assistant " + j.AssistantID + " is not on a local model (any more): pick a local assistant and start again")
		}
		if local, err := m.Local(ctx, u, j.JudgeModel); err != nil || !local {
			return errors.New("this data is private and the judge model is not a local model (any more): set a local task model and start again")
		}
	}
	spec := evals.RunSpec{SetID: j.EvalSetID, ModelID: j.AssistantID, JudgeModel: j.JudgeModel, Repeats: testRepeats, Split: "test"}
	// Whatever ends this early (a cancel, a shutdown, an error), the runs stop with it: they cost model time. A run is
	// started without the job's context: StartRun cut in the middle would leave a queued run that nobody owns (and that the
	// runner would then start), so it is allowed to finish, tagged with the job, and cancelled here if the job is over.
	bg := context.WithoutCancel(ctx)
	var started []string
	over := false
	defer func() {
		if !over {
			for _, id := range started {
				_ = s.Evals.Cancel(bg, id)
			}
		}
	}()
	start := func(title string) (string, error) {
		id, err := s.Evals.StartRun(bg, u, spec)
		if err != nil {
			return "", fmt.Errorf("the evaluation could not start: %w", err)
		}
		started = append(started, id)
		_, _ = s.DB.Exec(bg, `UPDATE eval_run SET meta = jsonb_build_object('title', $2::text, 'finetune_job', $3::text) WHERE id = $1`, id, "Fine-tune "+j.Name+": "+title, j.ID)
		return id, ctx.Err()
	}
	baseRun, err := start("the assistant as it is")
	if err != nil {
		return err
	}
	spec.Ask = engine.AskOptions{Variant: &models.Variant{System: system, Model: modelID, Effort: effort}}
	tunedRun, err := start("with the tuned model")
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(bg, `UPDATE finetune_job SET eval_run_base = $2, eval_run_tuned = $3, updated_at = now() WHERE id = $1`, j.ID, baseRun, tunedRun); err != nil {
		return err
	}

	var base, tuned evals.RunRow
	for {
		if base, err = s.Evals.Run(bg, baseRun); err != nil {
			return err
		}
		if tuned, err = s.Evals.Run(bg, tunedRun); err != nil {
			return err
		}
		if finished(base.Status) && finished(tuned.Status) {
			over = true
			break
		}
		if ctx.Err() != nil { // cancelled or shutting down
			return ctx.Err()
		}
		if err := s.say(ctx, j.ID, "evaluate", fmt.Sprintf("asking the test questions: %d of %d answers", base.Done+tuned.Done, base.Total+tuned.Total), stEvaluating); err != nil {
			return err
		}
		select {
		case <-ctx.Done():
		case <-time.After(s.poll):
		}
	}
	for _, r := range []evals.RunRow{base, tuned} {
		if r.Status != "done" {
			msg := fmt.Sprintf("the evaluation did not finish (a run is %s)", r.Status)
			if r.Error != "" {
				msg += ": " + clip(r.Error, 300)
			}
			return errors.New(msg)
		}
	}
	var sb, st evals.Summary
	if err := json.Unmarshal(base.Summary, &sb); err != nil {
		return err
	}
	if err := json.Unmarshal(tuned.Summary, &st); err != nil {
		return err
	}
	scores, _ := json.Marshal(scoresOf(sb, st))
	tag, err = s.DB.Exec(ctx, `UPDATE finetune_job SET status = 'ready', phase = 'evaluate', message = '', verdict = $2, scores = $3, finished_at = now(), updated_at = now()
		WHERE id = $1 AND status = 'evaluating'`, j.ID, decide(sb, st), scores)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errStopped
	}
	return nil
}

// cancelRuns stops every evaluation run of a job that is queued or running, found by the tag each carries and by the ids the
// job holds: a job that ends (cancelled, failed, deleted) leaves none behind to cost model time, and a queued one never starts.
func (s *Service) cancelRuns(ctx context.Context, id string) {
	ctx = context.WithoutCancel(ctx)
	rows, err := s.DB.Query(ctx, `SELECT r.id FROM eval_run r WHERE r.status IN ('queued', 'running') AND (r.meta->>'finetune_job' = $1
		OR r.id IN (SELECT unnest(ARRAY[eval_run_base, eval_run_tuned]) FROM finetune_job WHERE id = $1))`, id)
	if err != nil {
		return
	}
	runs, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return
	}
	for _, r := range runs {
		_ = s.Evals.Cancel(ctx, r)
	}
}
