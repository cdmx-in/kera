package improver

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"

	"github.com/cdmx-in/kera/internal/audit"
	"github.com/cdmx-in/kera/internal/auth"
)

// judge decides on the candidate and, to keep it, makes it the current version, all in one transaction with the
// round's next state. Only decide says keep; a live version that is no longer the compared one turns it into a roll back.
func (s *Service) judge(ctx context.Context, r *Round, u *auth.User, t Target, cand Version, res Result) error {
	applied := false
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE improver_round SET status = 'proposing_recipe' WHERE id = $1 AND status = 'evaluating'`, r.ID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return errStopped
		}
		if res.Keep {
			var from content // what users get now, as far as Kera knows
			if err := tx.QueryRow(ctx, `SELECT instructions, model, effort FROM improver_version WHERE target_id = $1 AND applied`, t.ID).
				Scan(&from.Instructions, &from.Model, &from.Effort); err != nil {
				return err
			}
			var same bool
			if same, applied, err = s.apply(ctx, tx, t, from, cand.content()); err != nil {
				return err
			}
			if !same {
				res.Keep, res.Code = false, codeTargetChanged
			}
		}
		status := "rolled_back"
		if res.Keep {
			status = "kept"
			if applied {
				if _, err := tx.Exec(ctx, `UPDATE improver_version SET applied = false WHERE target_id = $1`, t.ID); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE improver_target SET current_version_id = $2, updated_at = now() WHERE id = $1`, t.ID, cand.ID); err != nil {
				return err
			}
		}
		verdict, err := json.Marshal(res)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE improver_version SET status = $2, verdict = $3, applied = $4, decided_at = now() WHERE id = $1`,
			cand.ID, status, verdict, applied)
		return err
	})
	if err == nil && applied {
		s.written(ctx, u, t, cand, false)
	}
	return err
}

// apply writes to over from where users get it from. same is false when the live version is not from: someone changed
// it during the round, and nothing is overwritten. A target a config file owns is never written (written is false):
// the next apply of the file would undo it.
func (s *Service) apply(ctx context.Context, tx pgx.Tx, t Target, from, to content) (same, written bool, err error) {
	if t.Kind == kindCowork {
		return applyCowork(ctx, tx, from, to)
	}
	var live content
	var managed bool
	if err := tx.QueryRow(ctx, `SELECT system_prompt, base_model_id, COALESCE(params->>'reasoning_effort', ''), managed FROM model
		WHERE id = $1 FOR UPDATE`, t.Ref).Scan(&live.Instructions, &live.Model, &live.Effort, &managed); err != nil {
		return false, false, err
	}
	if !live.same(from) || managed {
		return live.same(from), false, nil
	}
	tag, err := tx.Exec(ctx, `UPDATE model SET system_prompt = $2, base_model_id = $3, updated_at = now(),
		params = CASE WHEN $4 = '' THEN params - 'reasoning_effort' ELSE jsonb_set(params, '{reasoning_effort}', to_jsonb($4::text)) END
		WHERE id = $1 AND NOT managed`, t.Ref, to.Instructions, to.Model, to.Effort)
	return true, tag.RowsAffected() > 0, err
}

// applyCowork is apply for the task instructions, which live in one config row that may not exist yet.
func applyCowork(ctx context.Context, tx pgx.Tx, from, to content) (same, written bool, err error) {
	live, managed, found, err := coworkLive(ctx, tx, " FOR UPDATE")
	if err != nil || !live.same(from) || managed {
		return err == nil && live.same(from), false, err
	}
	value, err := json.Marshal(to.Instructions)
	if err != nil {
		return false, false, err
	}
	q := `UPDATE config SET value = $2, updated_at = now() WHERE key = $1 AND NOT managed`
	if !found { // nothing to lock: a row that appeared meanwhile wins
		q = `INSERT INTO config (key, value, managed, updated_at) VALUES ($1, $2, false, now()) ON CONFLICT (key) DO NOTHING`
	}
	tag, err := tx.Exec(ctx, q, coworkKey, value)
	ok := err == nil && tag.RowsAffected() > 0
	return ok, ok, err
}

// written makes a change to the live version take effect and records who stood behind it.
func (s *Service) written(ctx context.Context, u *auth.User, t Target, v Version, againstRule bool) {
	e := audit.Event{Action: "model.update", TargetID: t.Ref, ActorID: u.ID, Meta: map[string]any{"improver_version": v.ID}}
	if againstRule {
		e.Meta["against_rule"] = true
	}
	if t.Kind == kindCowork {
		e.Action, e.Meta["settings"] = "settings.update", []string{coworkKey}
		if eng := s.engine(); eng != nil {
			eng.Settings.Invalidate(coworkKey)
		}
	} else {
		s.models.Invalidate(t.Ref)
	}
	audit.Record(audit.With(context.WithoutCancel(ctx), s.db, audit.KindUser, u.Name), e)
}
