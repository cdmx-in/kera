package improver

// What an admin decides: whether a proposed version is measured, and whether a proposed recipe is used. They cannot
// edit either. Every decision moves the round only from the state that waits for it, so two admins cannot both act.

import (
	"net/http"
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
