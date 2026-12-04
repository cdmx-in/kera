package improver

// What an admin decides: whether a proposed version is measured, and whether a proposed recipe is used. They cannot
// edit either. Every decision moves the round only from the state that waits for it, so two admins cannot both act.

import (
	"net/http"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/auth"
)

var errNotWaiting = api.Errf(http.StatusConflict, "conflict", "this is not waiting for a decision any more")

// reason reads why an admin rejects something. It reaches the improver, so it may not quote a held-out question.
func (s *Service) reason(r *http.Request, setID string) (string, error) {
	var in struct {
		Reason string `json:"reason"`
	}
	if err := api.Decode(r, &in); err != nil {
		return "", err
	}
	in.Reason = strings.TrimSpace(in.Reason)
	if in.Reason == "" || len(in.Reason) > 4000 {
		return "", api.FieldErr("reason", "no_reason", "say why (up to 4000 characters); the improver reads it")
	}
	set, err := s.evals.Set(r.Context(), setID)
	if err != nil {
		return "", err
	}
	if quotesHeldOut(in.Reason, set.Cases) {
		return "", api.Errf(http.StatusUnprocessableEntity, "quotes_held_out",
			"the reason quotes a held-out question or its reference answer; the improver must not see them, so say it in your own words")
	}
	return in.Reason, nil
}

// waiting loads the proposed version of the path and its round.
func (s *Service) waiting(r *http.Request) (Version, Round, error) {
	v, err := s.version(r.Context(), r.PathValue("id"))
	if err != nil {
		return v, Round{}, err
	}
	if v.Status != "proposed" {
		return v, Round{}, errNotWaiting
	}
	round, err := s.round(r.Context(), v.RoundID)
	return v, round, err
}

// decideVersion moves the round and the version together.
func (s *Service) decideVersion(r *http.Request, v Version, to, status, note string) error {
	ctx := r.Context()
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE improver_round SET status = $2 WHERE id = $1 AND status = 'awaiting_version'`, v.RoundID, to)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return errNotWaiting
		}
		tag, err = tx.Exec(ctx, `UPDATE improver_version SET status = $2, note = $3, decided_by = $4, decided_at = now()
			WHERE id = $1 AND status = 'proposed'`, v.ID, status, note, auth.FromContext(ctx).ID)
		if err == nil && tag.RowsAffected() == 0 {
			return errNotWaiting
		}
		return err
	})
}

func (s *Service) approveVersion(r *http.Request) (int, any, error) {
	v, round, err := s.waiting(r)
	if err != nil {
		return 0, nil, err
	}
	if err := s.decideVersion(r, v, "evaluating", "approved", ""); err != nil {
		return 0, nil, err
	}
	s.resume(round.ID, auth.FromContext(r.Context()))
	return http.StatusOK, done, nil
}

func (s *Service) rejectVersion(r *http.Request) (int, any, error) {
	v, round, err := s.waiting(r)
	if err != nil {
		return 0, nil, err
	}
	why, err := s.reason(r, round.Settings.SetID)
	if err != nil {
		return 0, nil, err
	}
	if err := s.decideVersion(r, v, "proposing", "rejected", why); err != nil {
		return 0, nil, err
	}
	s.resume(round.ID, auth.FromContext(r.Context()))
	return http.StatusOK, done, nil
}

func (s *Service) approveRecipe(r *http.Request) (int, any, error) {
	ctx, id := r.Context(), r.PathValue("id")
	tag, err := s.db.Exec(ctx, `WITH r AS (UPDATE improver_round SET status = 'done', finished_at = now()
			WHERE id = $1 AND status = 'awaiting_recipe' RETURNING target_id, recipe_proposal)
		UPDATE improver_target t SET recipe = r.recipe_proposal, updated_at = now() FROM r WHERE t.id = r.target_id`, id)
	if err == nil && tag.RowsAffected() == 0 {
		err = errNotWaiting
	}
	return http.StatusOK, done, err
}

func (s *Service) rejectRecipe(r *http.Request) (int, any, error) {
	ctx := r.Context()
	round, err := s.round(ctx, r.PathValue("id"))
	if err != nil {
		return 0, nil, err
	}
	why, err := s.reason(r, round.Settings.SetID)
	if err != nil {
		return 0, nil, err
	}
	tag, err := s.db.Exec(ctx, `UPDATE improver_round SET status = 'proposing_recipe', recipe_note = $2 WHERE id = $1 AND status = 'awaiting_recipe'`, round.ID, why)
	if err != nil {
		return 0, nil, err
	}
	if tag.RowsAffected() == 0 {
		return 0, nil, errNotWaiting
	}
	s.resume(round.ID, auth.FromContext(ctx))
	return http.StatusOK, done, nil
}

// keepAnyway is an admin's decision to keep a version the rule rolled back after measuring it (worse, no gain or an
// objective missed; not a missing grade, which measured nothing). The rule's answer stays on the version: only its
// status, note and decider change. It is written where users get it exactly as a kept version is, so it is refused
// when that would undo something newer: a round is open, the assistant was edited, or the target has moved on.
func (s *Service) keepAnyway(r *http.Request) (int, any, error) {
	ctx, u := r.Context(), auth.FromContext(r.Context())
	cand, err := s.version(ctx, r.PathValue("id"))
	if err != nil {
		return 0, nil, err
	}
	t, err := s.target(ctx, cand.TargetID)
	if err != nil {
		return 0, nil, err
	}
	switch {
	case cand.Origin != "improver" || cand.Status != "rolled_back" || cand.Verdict == nil ||
		!slices.Contains([]string{codeWorse, codeNoGain, codeObjective}, cand.Verdict.Code):
		return 0, nil, api.Errf(http.StatusConflict, "not_keepable", "only a proposal that the rule rolled back after measuring it can be kept")
	case cand.ParentID != t.CurrentID:
		return 0, nil, api.Errf(http.StatusConflict, "superseded", "the target has moved on from the version this was proposed for")
	}
	applied := false
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var open bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM improver_round WHERE target_id = $1 AND `+openRound+`)`, t.ID).Scan(&open); err != nil {
			return err
		}
		if open {
			return api.Errf(http.StatusConflict, "round_open", "stop or finish the round first")
		}
		var from content // what users get now, as far as Kera knows
		if err := tx.QueryRow(ctx, `SELECT instructions, model, effort FROM improver_version WHERE target_id = $1 AND applied`, t.ID).
			Scan(&from.Instructions, &from.Model, &from.Effort); err != nil {
			return err
		}
		same, written, err := s.apply(ctx, tx, t, from, cand.content())
		if err != nil {
			return err
		}
		if !same {
			return api.Errf(http.StatusConflict, "target_changed", "the assistant was changed since: nothing was written")
		}
		applied = written
		if applied {
			if _, err := tx.Exec(ctx, `UPDATE improver_version SET applied = false WHERE target_id = $1`, t.ID); err != nil {
				return err
			}
		}
		tag, err := tx.Exec(ctx, `UPDATE improver_version SET status = 'kept', applied = $2, note = $3, decided_by = $4, decided_at = now()
			WHERE id = $1 AND status = 'rolled_back'`, cand.ID, applied, "Kept by "+u.Name+" against the rule.", u.ID)
		if err == nil && tag.RowsAffected() == 0 {
			return errNotWaiting
		}
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE improver_target SET current_version_id = $2, updated_at = now() WHERE id = $1`, t.ID, cand.ID)
		return err
	})
	if err != nil {
		return 0, nil, err
	}
	if applied {
		s.written(ctx, u, t, cand, true)
	}
	return http.StatusOK, done, nil
}
