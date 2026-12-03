package improver

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/evals"
	"github.com/cdmx-in/kera/internal/ids"
)

// Target is what an admin wants better, and the questions it is measured on.
type Target struct {
	ID        string   `json:"id"`
	Kind      string   `json:"kind"`
	Ref       string   `json:"ref"`
	SetID     string   `json:"set_id"`
	Settings  Settings `json:"settings"`
	Recipe    string   `json:"recipe"` // "" = the built-in one
	CurrentID string   `json:"current_version_id"`
}

// Version is the instructions, model and effort of a target at one time.
type Version struct {
	ID           string  `json:"id"`
	TargetID     string  `json:"target_id"`
	RoundID      string  `json:"round_id"`
	ParentID     string  `json:"parent_id"`
	Instructions string  `json:"instructions"`
	Model        string  `json:"model"`
	Effort       string  `json:"effort"`
	Reason       string  `json:"reason"`
	Origin       string  `json:"origin"` // live | outside | improver
	Status       string  `json:"status"`
	Note         string  `json:"note"`
	Verdict      *Result `json:"verdict"`
	Applied      bool    `json:"applied"`
	CreatedAt    int64   `json:"created_at"`
	Dev          Scores  `json:"dev"`
	Test         Scores  `json:"test"`
}

// Round is one pass: measure, propose, evaluate, keep or roll back.
type Round struct {
	ID             string   `json:"id"`
	TargetID       string   `json:"target_id"`
	Status         string   `json:"status"`
	Settings       Settings `json:"settings"`
	Recipe         string   `json:"recipe"`
	RecipeProposal string   `json:"recipe_proposal"`
	RecipeReason   string   `json:"recipe_reason"`
	RecipeNote     string   `json:"recipe_note"`
	Spent          int64    `json:"spent"`
	Error          string   `json:"error"`
	CreatedAt      int64    `json:"created_at"`
	FinishedAt     *int64   `json:"finished_at"`
}

// The states a round can still leave.
const openRound = `status NOT IN ('done', 'stopped', 'failed')`

func notFound(what string) error {
	return api.Errf(http.StatusNotFound, "not_found", what+" not found")
}

func pgCode(err error) string {
	var pe *pgconn.PgError
	if errors.As(err, &pe) {
		return pe.Code
	}
	return ""
}

const targetCols = `id, kind, ref, set_id, settings, recipe, COALESCE(current_version_id, '')`

func scanTarget(row pgx.Row) (Target, error) {
	var t Target
	err := row.Scan(&t.ID, &t.Kind, &t.Ref, &t.SetID, &t.Settings, &t.Recipe, &t.CurrentID)
	return t, err
}

func (s *Service) target(ctx context.Context, id string) (Target, error) {
	t, err := scanTarget(s.db.QueryRow(ctx, `SELECT `+targetCols+` FROM improver_target WHERE id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return t, notFound("target")
	}
	return t, err
}

const versionCols = `id, target_id, COALESCE(round_id, ''), COALESCE(parent_id, ''), instructions, model, effort, reason, origin, status, note,
	verdict, applied, extract(epoch FROM created_at)::bigint`

func scanVersion(row pgx.CollectableRow) (Version, error) {
	var v Version
	var verdict []byte
	err := row.Scan(&v.ID, &v.TargetID, &v.RoundID, &v.ParentID, &v.Instructions, &v.Model, &v.Effort, &v.Reason, &v.Origin, &v.Status, &v.Note,
		&verdict, &v.Applied, &v.CreatedAt)
	if len(verdict) > 0 {
		v.Verdict = &Result{}
		_ = json.Unmarshal(verdict, v.Verdict)
	}
	return v, err
}

// versions lists the versions of a target, newest first, filtered by an extra condition on $2.
func (s *Service) versionsWhere(ctx context.Context, where string, args ...any) ([]Version, error) {
	rows, err := s.db.Query(ctx, `SELECT `+versionCols+` FROM improver_version WHERE `+where+` ORDER BY created_at DESC, id DESC`, args...)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, scanVersion)
	if out == nil {
		out = []Version{}
	}
	return out, err
}

func (s *Service) version(ctx context.Context, id string) (Version, error) {
	vs, err := s.versionsWhere(ctx, `id = $1`, id)
	if err != nil {
		return Version{}, err
	}
	if len(vs) == 0 {
		return Version{}, notFound("version")
	}
	return vs[0], nil
}

// execer is a pool or a transaction.
type execer interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

func insertVersion(ctx context.Context, q execer, v Version) (string, error) {
	v.ID = ids.New()
	_, err := q.Exec(ctx, `INSERT INTO improver_version (id, target_id, round_id, parent_id, instructions, model, effort, reason, origin, status, note, applied)
		VALUES ($1, $2, NULLIF($3, ''), NULLIF($4, ''), $5, $6, $7, $8, $9, $10, $11, $12)`,
		v.ID, v.TargetID, v.RoundID, v.ParentID, v.Instructions, v.Model, v.Effort, v.Reason, v.Origin, v.Status, v.Note, v.Applied)
	return v.ID, err
}

const roundCols = `id, target_id, status, settings, recipe, recipe_proposal, recipe_reason, recipe_note, spent, error,
	extract(epoch FROM created_at)::bigint, extract(epoch FROM finished_at)::bigint`

func scanRound(row pgx.CollectableRow) (Round, error) {
	var r Round
	err := row.Scan(&r.ID, &r.TargetID, &r.Status, &r.Settings, &r.Recipe, &r.RecipeProposal, &r.RecipeReason, &r.RecipeNote, &r.Spent, &r.Error,
		&r.CreatedAt, &r.FinishedAt)
	return r, err
}

func (s *Service) roundsWhere(ctx context.Context, where string, args ...any) ([]Round, error) {
	rows, err := s.db.Query(ctx, `SELECT `+roundCols+` FROM improver_round WHERE `+where+` ORDER BY created_at DESC, id DESC LIMIT 20`, args...)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, scanRound)
	if out == nil {
		out = []Round{}
	}
	return out, err
}

func (s *Service) round(ctx context.Context, id string) (Round, error) {
	rs, err := s.roundsWhere(ctx, `id = $1`, id)
	if err != nil {
		return Round{}, err
	}
	if len(rs) == 0 {
		return Round{}, notFound("round")
	}
	return rs[0], nil
}

// countedRuns are the runs that count for a version ($1) on a split ($2): they asked the questions of this set ($3, as
// last edited), to this model ($4), graded by this judge ($5). Change one and the scores start over.
const countedRuns = `FROM eval_run r JOIN eval_set e ON e.id = r.set_id WHERE r.version_id = $1 AND r.split = $2 AND r.status = 'done'
	AND r.set_id = $3 AND r.model_id = $4 AND r.judge_model = $5 AND r.created_at >= e.updated_at`

// scores are a version's means on one split.
func (s *Service) scores(ctx context.Context, versionID, split, setID, model, judge string) (Scores, error) {
	rows, err := s.db.Query(ctx, `SELECT r.summary `+countedRuns+` ORDER BY r.created_at`, versionID, split, setID, model, judge)
	if err != nil {
		return Scores{}, err
	}
	sums, err := pgx.CollectRows(rows, pgx.RowTo[evals.Summary])
	if err != nil {
		return Scores{}, fmt.Errorf("read run summaries: %w", err)
	}
	return scoresOf(sums), nil
}
