package improver

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/evals"
)

const (
	heldOutRuns     = 2 // runs of the held-out questions a version needs; the dev questions are asked once
	improverTimeout = 15 * time.Minute
)

var (
	errStopped    = errors.New("the round was stopped") // by a person; there is nothing left to record
	errSpendLimit = errors.New("spending_limit")
)

// job is the goroutine of one round while it works (a round waiting for an admin has none).
type job struct{ cancel context.CancelFunc }

// resume works on a round as u until it needs an admin again or ends.
func (s *Service) resume(roundID string, u *auth.User) {
	ctx, cancel := context.WithCancel(context.Background())
	j := &job{cancel}
	s.mu.Lock()
	s.jobs[roundID] = j
	s.mu.Unlock()
	s.wg.Go(func() {
		defer func() {
			cancel()
			s.mu.Lock()
			if s.jobs[roundID] == j {
				delete(s.jobs, roundID)
			}
			s.mu.Unlock()
		}()
		err := s.work(ctx, roundID, u)
		bg := context.WithoutCancel(ctx)
		switch {
		case err == nil || errors.Is(err, errStopped) || ctx.Err() != nil:
		case errors.Is(err, errSpendLimit):
			err = s.finish(bg, roundID, "stopped", errSpendLimit.Error())
		default:
			slog.Warn("improver: round failed", "round", roundID, "err", err)
			err = s.finish(bg, roundID, "failed", err.Error())
		}
		if err != nil && !errors.Is(err, errStopped) && ctx.Err() == nil {
			slog.Warn("improver: end round", "round", roundID, "err", err)
		}
	})
}

// interrupt cancels the work on a round, if any.
func (s *Service) interrupt(roundID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if j := s.jobs[roundID]; j != nil {
		j.cancel()
	}
}

// move changes the state of a round only from the state it is expected in, so that two callers cannot both act.
func (s *Service) move(ctx context.Context, roundID, from, to string) (bool, error) {
	tag, err := s.db.Exec(ctx, `UPDATE improver_round SET status = $3,
		finished_at = CASE WHEN $3 IN ('done', 'stopped', 'failed') THEN now() END WHERE id = $1 AND status = $2`, roundID, from, to)
	return err == nil && tag.RowsAffected() > 0, err
}

// finish closes an open round; a version that was proposed or approved but not judged goes with it.
func (s *Service) finish(ctx context.Context, roundID, status, msg string) error {
	tag, err := s.db.Exec(ctx, `UPDATE improver_round SET status = $2, error = $3, finished_at = now() WHERE id = $1 AND `+openRound, roundID, status, msg)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errStopped
	}
	return s.dropUndecided(ctx, `round_id = $1`, roundID)
}

func (s *Service) dropUndecided(ctx context.Context, where string, args ...any) error {
	_, err := s.db.Exec(ctx, `UPDATE improver_version SET status = CASE status WHEN 'approved' THEN 'rolled_back' ELSE 'rejected' END,
		decided_at = now() WHERE status IN ('approved', 'proposed') AND `+where, args...)
	return err
}

// failInterrupted ends the rounds a restart caught at work. A round waiting for an admin survives and goes on when
// they answer.
func (s *Service) failInterrupted(ctx context.Context) error {
	rows, err := s.roundsWhere(ctx, `status IN ('measuring', 'proposing', 'evaluating', 'proposing_recipe')`)
	if err != nil {
		return err
	}
	for _, r := range rows {
		if err := s.finish(ctx, r.ID, "failed", "Kera restarted while the round was working."); err != nil {
			return err
		}
	}
	return nil
}

// work drives a round through the states that need no one.
func (s *Service) work(ctx context.Context, roundID string, u *auth.User) error {
	for ctx.Err() == nil {
		r, err := s.round(ctx, roundID)
		if err != nil {
			return err
		}
		switch r.Status {
		case "measuring":
			err = s.measure(ctx, &r, u)
		case "proposing":
			// Both proposing steps leave the round waiting for an admin (or done). Looking again could find that they
			// have decided already, and their decision has started the next goroutine.
			return s.propose(ctx, &r, u)
		case "evaluating":
			err = s.evaluate(ctx, &r, u)
		case "proposing_recipe":
			return s.proposeRecipe(ctx, &r, u)
		default:
			return nil
		}
		if err != nil {
			return err
		}
	}
	return errStopped
}

// current loads the target of a round and its current version.
func (s *Service) current(ctx context.Context, r *Round) (Target, Version, error) {
	t, err := s.target(ctx, r.TargetID)
	if err != nil {
		return t, Version{}, err
	}
	t.Settings.RunModel = r.Settings.RunModel // a round keeps what it started with
	v, err := s.version(ctx, t.CurrentID)
	return t, v, err
}

// both returns a version's dev and held-out scores under the round's settings.
func (s *Service) both(ctx context.Context, r *Round, t Target, versionID string) (dev, test Scores, err error) {
	if dev, err = s.scores(ctx, versionID, "dev", r.Settings.SetID, t.modelID(), r.Settings.JudgeModel); err != nil {
		return
	}
	test, err = s.scores(ctx, versionID, "test", r.Settings.SetID, t.modelID(), r.Settings.JudgeModel)
	return
}

// runOne asks the questions of one split to version v, watching the spending limit, and waits for the run to end.
func (s *Service) runOne(ctx context.Context, r *Round, u *auth.User, t Target, v Version, split string) (evals.RunRow, error) {
	var none evals.RunRow
	if r.Spent >= r.Settings.SpendLimit {
		return none, errSpendLimit
	}
	id, err := s.evals.StartRun(ctx, u, evals.RunSpec{SetID: r.Settings.SetID, ModelID: t.modelID(), JudgeModel: r.Settings.JudgeModel,
		Split: split, VersionID: v.ID, RoundID: r.ID, Ask: t.ask(v)})
	if err != nil {
		if ctx.Err() != nil {
			return none, errStopped
		}
		return none, err
	}
	bg, before := context.WithoutCancel(ctx), r.Spent
	tick := time.NewTicker(s.poll)
	defer tick.Stop()
	for {
		run, err := s.evals.Run(bg, id)
		if err != nil {
			return none, err
		}
		used, err := s.evals.Tokens(bg, id)
		if err != nil {
			return none, err
		}
		r.Spent = before + used
		if _, err := s.db.Exec(bg, `UPDATE improver_round SET spent = $2 WHERE id = $1`, r.ID, r.Spent); err != nil {
			return none, err
		}
		over := ctx.Err() != nil
		switch run.Status {
		case "queued", "running":
		default:
			if over {
				return run, errStopped
			}
			return run, nil
		}
		if over || r.Spent >= r.Settings.SpendLimit {
			_ = s.evals.Cancel(bg, id) // it may just have ended
			if over {
				return run, errStopped
			}
			return run, errSpendLimit
		}
		select {
		case <-ctx.Done():
		case <-tick.C:
		}
	}
}

// measure runs what the current version still lacks: one graded run of the dev questions and two of the held-out ones,
// each with one retry.
func (s *Service) measure(ctx context.Context, r *Round, u *auth.User) error {
	t, v, err := s.current(ctx, r)
	if err != nil {
		return err
	}
	tries := map[string]int{}
	last := ""
	for {
		dev, test, err := s.both(ctx, r, t, v.ID)
		if err != nil {
			return err
		}
		split, need := "dev", 1
		if dev.graded() >= need {
			if split, need = "test", heldOutRuns; test.graded() >= need {
				if err := s.advise(ctx, r, t, v, test); err != nil {
					return err
				}
				break
			}
		}
		if tries[split]++; tries[split] > need+1 {
			if last != "" {
				return fmt.Errorf("the run failed: %s", last)
			}
			return errors.New("judge_did_not_grade")
		}
		run, err := s.runOne(ctx, r, u, t, v, split)
		if err != nil {
			return err
		}
		if run.Status == "cancelled" {
			return errors.New("run_cancelled")
		}
		last = run.Error
	}
	return s.advance(ctx, r.ID, "measuring", "proposing")
}

// roundAnswers is how many answers a round asks from here to its verdict: what the current version still lacks, and a
// proposed version in full.
func roundAnswers(set SetInfo, cur Version) int {
	n := set.Dev + heldOutRuns*set.Test + max(0, heldOutRuns-cur.Test.graded())*set.Test
	if cur.Dev.graded() < 1 {
		n += set.Dev
	}
	return n
}

// advance is move for the round's own goroutine: someone else having moved the round ends its work.
func (s *Service) advance(ctx context.Context, roundID, from, to string) error {
	ok, err := s.move(ctx, roundID, from, to)
	if err == nil && !ok {
		return errStopped
	}
	return err
}

// advise says what the rule thinks of a change a person made. Nothing is rolled back: it was not the improver's.
func (s *Service) advise(ctx context.Context, r *Round, t Target, v Version, test Scores) error {
	if v.Origin != "outside" || v.Verdict != nil || v.ParentID == "" {
		return nil
	}
	_, before, err := s.both(ctx, r, t, v.ParentID)
	if err != nil || before.graded() < heldOutRuns {
		return err
	}
	b, err := json.Marshal(decide(r.Settings, before, test))
	if err != nil {
		return err
	}
	_, err = s.db.Exec(ctx, `UPDATE improver_version SET verdict = $2 WHERE id = $1`, v.ID, b)
	return err
}

// askImprover sends one prompt to the improver model, within the spending limit.
func (s *Service) askImprover(ctx context.Context, r *Round, u *auth.User, system, user string) (string, error) {
	if r.Spent >= r.Settings.SpendLimit {
		return "", errSpendLimit
	}
	eng, err := s.chat()
	if err != nil {
		return "", err
	}
	cctx, cancel := context.WithTimeout(ctx, improverTimeout)
	defer cancel()
	reply, usage, err := eng.Complete(cctx, u, r.Settings.ImproverModel, system, user)
	used := int64(usage.PromptTokens + usage.CompletionTokens)
	if used == 0 {
		used = int64(len(system)+len(user)+len(reply)) / 4
	}
	r.Spent += used
	if _, e := s.db.Exec(context.WithoutCancel(ctx), `UPDATE improver_round SET spent = $2 WHERE id = $1`, r.ID, r.Spent); e != nil {
		return "", e
	}
	if ctx.Err() != nil {
		return "", errStopped
	}
	if err != nil {
		return "", fmt.Errorf("the improver model: %w", err)
	}
	return reply, nil
}

// propose asks for versions until one can be shown to an admin; three in a row that cannot end the round.
func (s *Service) propose(ctx context.Context, r *Round, u *auth.User) error {
	t, cur, err := s.current(ctx, r)
	if err != nil {
		return err
	}
	for range 3 {
		system, user, err := s.proposalPrompt(ctx, r, t, cur)
		if err != nil {
			return err
		}
		reply, err := s.askImprover(ctx, r, u, system, user)
		if err != nil {
			return err
		}
		v, cause := proposal(reply, r.Settings, cur)
		v.TargetID, v.RoundID, v.ParentID, v.Origin, v.Status, v.Note = t.ID, r.ID, cur.ID, "improver", "proposed", cause
		if cause != "" {
			v.Status = "refused"
			if _, err := insertVersion(ctx, s.db, v); err != nil {
				return err
			}
			continue
		}
		return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
			tag, err := tx.Exec(ctx, `UPDATE improver_round SET status = 'awaiting_version' WHERE id = $1 AND status = 'proposing'`, r.ID)
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return errStopped
			}
			_, err = insertVersion(ctx, tx, v)
			return err
		})
	}
	return errors.New("no_valid_proposal")
}

// evaluate measures the approved version as the current one was measured, and judges it.
func (s *Service) evaluate(ctx context.Context, r *Round, u *auth.User) error {
	t, cur, err := s.current(ctx, r)
	if err != nil {
		return err
	}
	vs, err := s.versionsWhere(ctx, `round_id = $1 AND status = 'approved'`, r.ID)
	if err != nil {
		return err
	}
	if len(vs) == 0 {
		return errors.New("the approved version is gone")
	}
	cand := vs[0]
	if err := s.notEvaluable(ctx, u, t, t.ask(cand)); err != nil {
		return err
	}
	for _, split := range []string{"dev", "test", "test"} { // once: a run that is not graded is the candidate's loss
		run, err := s.runOne(ctx, r, u, t, cand, split)
		if err != nil {
			return err
		}
		if run.Status == "cancelled" {
			return errors.New("run_cancelled")
		}
	}
	_, before, err := s.both(ctx, r, t, cur.ID)
	if err != nil {
		return err
	}
	_, after, err := s.both(ctx, r, t, cand.ID)
	if err != nil {
		return err
	}
	return s.judge(ctx, r, u, t, cand, decide(r.Settings, before, after))
}

// proposeRecipe asks for a better recipe. The verdict stands whatever comes of it: no usable answer ends the round.
func (s *Service) proposeRecipe(ctx context.Context, r *Round, u *auth.User) error {
	t, cur, err := s.current(ctx, r)
	if err != nil {
		return err
	}
	set, err := s.evals.Set(ctx, r.Settings.SetID)
	if err != nil {
		return err
	}
	for range 3 {
		system, user, err := s.recipePrompt(ctx, r, t, cur)
		if err != nil {
			return err
		}
		reply, err := s.askImprover(ctx, r, u, system, user)
		if err != nil {
			return err
		}
		reply = answerOnly(reply)
		reason, _ := tag(reply, "reason")
		recipe, ok := tag(reply, "recipe")
		if !ok || recipe == "" || len(recipe) > maxInstructions {
			continue
		}
		if recipe == strings.TrimSpace(recipeOf(r, set.Cases)) {
			break
		}
		res, err := s.db.Exec(ctx, `UPDATE improver_round SET status = 'awaiting_recipe', recipe_proposal = $2, recipe_reason = $3
			WHERE id = $1 AND status = 'proposing_recipe'`, r.ID, recipe, clip(reason, 4000))
		if err == nil && res.RowsAffected() == 0 {
			return errStopped
		}
		return err
	}
	return s.advance(ctx, r.ID, "proposing_recipe", "done")
}
