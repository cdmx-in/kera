package evals

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/ids"
)

// Store is the evals tables.
type Store struct{ db *pgxpool.Pool }

// execer is a pool or a transaction.
type execer interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// SetRow is a stored set.
type SetRow struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	System      string `json:"system"`
	Cases       []Case `json:"cases,omitempty"`
	CaseCount   int    `json:"case_count"`
	RunCount    int    `json:"run_count"`
	CreatedAt   int64  `json:"created_at"`
	UpdatedAt   int64  `json:"updated_at"`
}

// RunRow is a stored run.
type RunRow struct {
	ID         string          `json:"id"`
	SetID      string          `json:"set_id"`
	SetName    string          `json:"set_name"`
	ModelID    string          `json:"model_id"`
	Repeats    int             `json:"repeats"`
	JudgeModel string          `json:"judge_model"`
	Source     string          `json:"source"`
	Status     string          `json:"status"`
	Done       int             `json:"done"`
	Total      int             `json:"total"`
	Error      string          `json:"error"`
	Meta       json.RawMessage `json:"meta"`
	Summary    json.RawMessage `json:"summary"`
	CreatedBy  string          `json:"created_by"`
	Split      string          `json:"split"`      // dev or test when only that part of the set was asked
	VersionID  string          `json:"version_id"` // set on the improver's runs
	RoundID    string          `json:"round_id"`   // of the round that asked for it
	Against    string          `json:"against"`    // a run of a round's proposal: the version it is compared with
	Proposal   json.RawMessage `json:"proposal"`   // of such a run too: what the rule said of the proposal, else null
	Current    bool            `json:"current"`    // it measured the version that is the target's current one now
	CreatedAt  int64           `json:"created_at"`
	StartedAt  *int64          `json:"started_at"`
	FinishedAt *int64          `json:"finished_at"`
}

func conflict(msg string) error { return api.Errf(http.StatusConflict, "conflict", msg) }
func notFound(what string) error {
	return api.Errf(http.StatusNotFound, "not_found", what+" not found")
}

func isUnique(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "23505"
}

func (s *Store) createSet(ctx context.Context, q execer, userID string, set Set) (string, error) {
	id := ids.New()
	cases, _ := json.Marshal(set.Cases)
	_, err := q.Exec(ctx, `INSERT INTO eval_set (id, name, description, system, cases, created_by)
		VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''))`, id, set.Name, set.Description, set.System, cases, userID)
	if isUnique(err) {
		return "", conflict("a set named " + set.Name + " already exists")
	}
	return id, err
}

// inUse is true when an improvement target, or an open round, measures against the set: editing it would move
// questions between the part the improver sees and the part it does not, or change scores without saying so.
func (s *Store) inUse(ctx context.Context, setID string) (bool, error) {
	var used bool
	err := s.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM improver_target WHERE set_id = $1) OR EXISTS (SELECT 1 FROM improver_round
		WHERE settings->>'set_id' = $1 AND status NOT IN ('done', 'stopped', 'failed'))`, setID).Scan(&used)
	return used, err
}

var errSetInUse = conflict("Admin > Improvement measures against this set; make a new set and switch the target to it")

func (s *Store) updateSet(ctx context.Context, id string, set Set) error {
	if used, err := s.inUse(ctx, id); err != nil || used {
		if used {
			return errSetInUse
		}
		return err
	}
	cases, _ := json.Marshal(set.Cases)
	tag, err := s.db.Exec(ctx, `UPDATE eval_set SET name = $2, description = $3, system = $4, cases = $5, updated_at = now() WHERE id = $1`,
		id, set.Name, set.Description, set.System, cases)
	switch {
	case isUnique(err):
		return conflict("a set named " + set.Name + " already exists")
	case err != nil:
		return err
	case tag.RowsAffected() == 0:
		return notFound("set")
	}
	return nil
}

func (s *Store) deleteSet(ctx context.Context, id string) error {
	if used, err := s.inUse(ctx, id); err != nil || used {
		if used {
			return errSetInUse
		}
		return err
	}
	tag, err := s.db.Exec(ctx, `DELETE FROM eval_set WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM eval_run WHERE set_id = $1)`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		var n int
		if err := s.db.QueryRow(ctx, `SELECT count(*) FROM eval_run WHERE set_id = $1`, id).Scan(&n); err == nil && n > 0 {
			return conflict(fmt.Sprintf("this set has %d runs; delete them first", n))
		}
		return notFound("set")
	}
	return nil
}

const setCols = `s.id, s.name, s.description, s.system, extract(epoch FROM s.created_at)::bigint, extract(epoch FROM s.updated_at)::bigint,
	jsonb_array_length(s.cases), (SELECT count(*) FROM eval_run r WHERE r.set_id = s.id)`

func scanSet(row pgx.Row, withCases bool) (SetRow, error) {
	var r SetRow
	var cases []byte
	dest := []any{&r.ID, &r.Name, &r.Description, &r.System, &r.CreatedAt, &r.UpdatedAt, &r.CaseCount, &r.RunCount}
	if withCases {
		dest = append(dest, &cases)
	}
	if err := row.Scan(dest...); err != nil {
		return r, err
	}
	if withCases {
		_ = json.Unmarshal(cases, &r.Cases)
	}
	return r, nil
}

func (s *Store) getSet(ctx context.Context, id string) (SetRow, error) {
	r, err := scanSet(s.db.QueryRow(ctx, `SELECT `+setCols+`, s.cases FROM eval_set s WHERE s.id = $1`, id), true)
	if errors.Is(err, pgx.ErrNoRows) {
		return r, notFound("set")
	}
	return r, err
}

func (s *Store) setByName(ctx context.Context, name string) (SetRow, bool) {
	r, err := scanSet(s.db.QueryRow(ctx, `SELECT `+setCols+`, s.cases FROM eval_set s WHERE s.name = $1`, name), true)
	return r, err == nil
}

func (s *Store) listSets(ctx context.Context) ([]SetRow, error) {
	rows, err := s.db.Query(ctx, `SELECT `+setCols+` FROM eval_set s ORDER BY s.name`)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (SetRow, error) { return scanSet(row, false) })
	if out == nil {
		out = []SetRow{}
	}
	return out, err
}

const runCols = `r.id, r.set_id, s.name, r.model_id, r.repeats, r.judge_model, r.source, r.status, r.done, r.total, r.error, r.meta, r.summary,
	COALESCE(r.created_by, ''), r.split, COALESCE(r.version_id, ''), COALESCE(r.round_id, ''),
	COALESCE((SELECT v.parent_id FROM improver_version v WHERE v.id = r.version_id AND v.round_id = r.round_id AND v.origin = 'improver'), ''),
	(SELECT jsonb_build_object('target_id', v.target_id, 'status', v.status, 'verdict', v.verdict, 'limits', o.settings->'measures', 'round_status', o.status,
		'started', extract(epoch FROM o.created_at)::bigint)
		FROM improver_version v JOIN improver_round o ON o.id = v.round_id WHERE v.id = r.version_id AND v.round_id = r.round_id AND v.origin = 'improver'),
	COALESCE((SELECT t.current_version_id = r.version_id FROM improver_version v JOIN improver_target t ON t.id = v.target_id WHERE v.id = r.version_id), false),
	extract(epoch FROM r.created_at)::bigint, extract(epoch FROM r.started_at)::bigint, extract(epoch FROM r.finished_at)::bigint`

func scanRun(row pgx.Row) (RunRow, error) {
	var r RunRow
	err := row.Scan(&r.ID, &r.SetID, &r.SetName, &r.ModelID, &r.Repeats, &r.JudgeModel, &r.Source, &r.Status, &r.Done, &r.Total, &r.Error,
		&r.Meta, &r.Summary, &r.CreatedBy, &r.Split, &r.VersionID, &r.RoundID, &r.Against, &r.Proposal, &r.Current, &r.CreatedAt, &r.StartedAt, &r.FinishedAt)
	return r, err
}

func (s *Store) getRun(ctx context.Context, id string) (RunRow, error) {
	r, err := scanRun(s.db.QueryRow(ctx, `SELECT `+runCols+` FROM eval_run r JOIN eval_set s ON s.id = r.set_id WHERE r.id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return r, notFound("run")
	}
	return r, err
}

// runFilter narrows the list of runs; an empty field does not filter.
type runFilter struct{ SetID, ModelID, Status, Source string }

func (s *Store) listRuns(ctx context.Context, limit int, f runFilter) ([]RunRow, error) {
	rows, err := s.db.Query(ctx, `SELECT `+runCols+` FROM eval_run r JOIN eval_set s ON s.id = r.set_id
		WHERE ($2 = '' OR r.set_id = $2) AND ($3 = '' OR r.model_id = $3) AND ($4 = '' OR r.status = $4) AND ($5 = '' OR r.source = $5)
		ORDER BY r.created_at DESC LIMIT $1`, limit, f.SetID, f.ModelID, f.Status, f.Source)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (RunRow, error) { return scanRun(row) })
	if out == nil {
		out = []RunRow{}
	}
	return out, err
}

func (s *Store) createRun(ctx context.Context, q execer, userID, setID, model string, repeats int, judge, source string, total int, status string, meta json.RawMessage) (string, error) {
	id := ids.New()
	if len(meta) == 0 {
		meta = json.RawMessage(`{}`)
	}
	_, err := q.Exec(ctx, `INSERT INTO eval_run (id, set_id, model_id, repeats, judge_model, source, status, total, meta, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULLIF($10, ''))`, id, setID, model, repeats, judge, source, status, total, meta, userID)
	return id, err
}

func (s *Store) deleteRun(ctx context.Context, id string) error {
	tag, err := s.db.Exec(ctx, `DELETE FROM eval_run WHERE id = $1 AND status NOT IN ('queued', 'running') AND version_id IS NULL`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		if r, err := s.getRun(ctx, id); err == nil {
			if r.VersionID != "" {
				return conflict("this run is a score in Admin > Improvement; it goes when its target is removed")
			}
			return conflict("cancel the run before deleting it")
		}
		return notFound("run")
	}
	return nil
}

func (s *Store) insertResult(ctx context.Context, q execer, runID string, r Row) error {
	tools, _ := json.Marshal(nonNilTools(r.Tools))
	usage, _ := json.Marshal(r.Usage)
	_, err := q.Exec(ctx, `INSERT INTO eval_result (run_id, case_id, rep, system, answer, facts, evidence, judge_score, judge_invented, judge_note,
		tool_calls, usage, sources, seconds, error) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
		ON CONFLICT (run_id, system, case_id, rep) DO NOTHING`,
		runID, r.CaseID, r.Rep, r.System, r.Answer, r.Facts, r.Evidence, r.JudgeScore, r.JudgeInvented, r.JudgeNote, tools, usage, r.Sources, r.Seconds, r.Error)
	return err
}

func nonNilTools(t []Tool) []Tool {
	if t == nil {
		return []Tool{}
	}
	return t
}

// loadRows reads a run's answers and joins each with its question.
func (s *Store) loadRows(ctx context.Context, runID string) ([]Row, error) {
	var raw []byte
	if err := s.db.QueryRow(ctx, `SELECT s.cases FROM eval_run r JOIN eval_set s ON s.id = r.set_id WHERE r.id = $1`, runID).Scan(&raw); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, notFound("run")
		}
		return nil, err
	}
	var cases []Case
	_ = json.Unmarshal(raw, &cases)
	byID, idx := map[string]Case{}, map[string]int{}
	for i, c := range cases {
		byID[c.ID], idx[c.ID] = c, i
	}
	rows, err := s.db.Query(ctx, `SELECT case_id, rep, system, answer, facts::float8, evidence::float8, judge_score, judge_invented, judge_note, tool_calls, usage, sources,
		seconds::float8, error FROM eval_result WHERE run_id = $1 ORDER BY system DESC, case_id, rep`, runID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Row{}
	for rows.Next() {
		var r Row
		var tools, usage []byte
		if err := rows.Scan(&r.CaseID, &r.Rep, &r.System, &r.Answer, &r.Facts, &r.Evidence, &r.JudgeScore, &r.JudgeInvented, &r.JudgeNote, &tools, &usage,
			&r.Sources, &r.Seconds, &r.Error); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(tools, &r.Tools)
		_ = json.Unmarshal(usage, &r.Usage)
		c := byID[r.CaseID]
		r.Idx = idx[r.CaseID]
		r.Q, r.Ref, r.Cat, r.Split, r.ExpTools, r.Answerable = c.Q, c.Ref, c.Cat, c.Split, c.Tools, c.Answerable || byID[r.CaseID].ID == ""
		out = append(out, r)
	}
	return out, rows.Err()
}

// failUnfinished marks runs a restart interrupted: the engine's runs live in memory, so they cannot be resumed.
func (s *Store) failUnfinished(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `UPDATE eval_run SET status = 'failed', finished_at = now(),
		error = 'The server restarted while this run was in progress.' WHERE status IN ('queued', 'running')`)
	return err
}
