package improver

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/engine"
	"github.com/cdmx-in/kera/internal/models"
)

// content is what a version changes.
type content struct{ Instructions, Model, Effort string }

func (v Version) content() content { return content{v.Instructions, v.Model, v.Effort} }

// same ignores white space around the instructions: a prompt pasted into a file gains a newline.
func (c content) same(o content) bool {
	return strings.TrimSpace(c.Instructions) == strings.TrimSpace(o.Instructions) && c.Model == o.Model && c.Effort == o.Effort
}

// live is what users get from a target now. managed: a config file owns it, so Kera must not write it.
func (s *Service) live(ctx context.Context, kind, ref string) (c content, managed bool, err error) {
	err = s.db.QueryRow(ctx, `SELECT system_prompt, base_model_id, COALESCE(params->>'reasoning_effort', ''), managed FROM model
		WHERE id = $1 AND COALESCE(base_model_id, '') <> ''`, ref).Scan(&c.Instructions, &c.Model, &c.Effort, &managed)
	if errors.Is(err, pgx.ErrNoRows) {
		err = api.Errf(http.StatusBadRequest, "not_an_assistant", "pick an assistant (a model with a base model)")
	}
	return c, managed, err
}

// modelID is the model a target's questions are asked to.
func (t Target) modelID() string { return t.Ref }

// ask is how a version is asked: as the assistant with its content in place of the stored one.
func (t Target) ask(v Version) engine.AskOptions {
	return engine.AskOptions{Variant: &models.Variant{System: v.Instructions, Model: v.Model, Effort: v.Effort}}
}

// reconcile makes the current version match what happened outside: a change a person made becomes a version of its own.
func (s *Service) reconcile(ctx context.Context, t Target, roundID string) error {
	live, _, err := s.live(ctx, t.Kind, t.Ref)
	if err != nil {
		return err
	}
	vs, err := s.versionsWhere(ctx, `target_id = $1 AND (applied OR id = $2)`, t.ID, t.CurrentID)
	if err != nil {
		return err
	}
	var cur, applied *Version
	for i := range vs {
		if vs[i].ID == t.CurrentID {
			cur = &vs[i]
		}
		if vs[i].Applied {
			applied = &vs[i]
		}
	}
	switch {
	case cur != nil && live.same(cur.content()): // as expected, or someone copied a kept version into the config
		_, err = s.db.Exec(ctx, `UPDATE improver_version SET applied = (id = $2) WHERE target_id = $1`, t.ID, cur.ID)
		return err
	case cur != nil && applied != nil && live.same(applied.content()): // a kept version that is not live yet
		return nil
	}
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE improver_version SET applied = false WHERE target_id = $1`, t.ID); err != nil {
			return err
		}
		parent := t.CurrentID
		id, err := insertVersion(ctx, tx, Version{TargetID: t.ID, RoundID: roundID, ParentID: parent, Instructions: live.Instructions,
			Model: live.Model, Effort: live.Effort, Origin: "outside", Status: "measured", Applied: true})
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE improver_target SET current_version_id = $2, updated_at = now() WHERE id = $1`, t.ID, id)
		return err
	})
}
