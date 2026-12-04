package evals

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// Mark is how one answer of a run did, without any of its text: enough to draw a run's progress.
type Mark struct {
	Case     string  `json:"case"`
	Score    *int    `json:"score"` // the judge's grade: 0 wrong, 1 partly, 2 right; null = not graded
	Invented bool    `json:"invented"`
	Facts    float64 `json:"facts"`
	Failed   bool    `json:"failed"`
}

// RunProgress is a run of a version with the outcome of each answer given so far.
type RunProgress struct {
	ID        string `json:"id"`
	RoundID   string `json:"round_id"`
	VersionID string `json:"version_id"`
	SetID     string `json:"set_id"`
	Judge     string `json:"judge_model"`
	Split     string `json:"split"`
	Status    string `json:"status"`
	Total     int    `json:"total"`
	CreatedAt int64  `json:"created_at"`
	Marks     []Mark `json:"marks"`
}

// VersionRuns lists the runs of these versions, oldest first.
func (s *Service) VersionRuns(ctx context.Context, versionIDs []string) ([]RunProgress, error) {
	rows, err := s.st.db.Query(ctx, `SELECT r.id, COALESCE(r.round_id, ''), r.version_id, r.set_id, r.judge_model, r.split, r.status, r.total,
		extract(epoch FROM r.created_at)::bigint, COALESCE((SELECT jsonb_agg(jsonb_build_object('case', x.case_id, 'score', x.judge_score,
			'invented', COALESCE(x.judge_invented, false), 'facts', x.facts, 'failed', x.error <> '') ORDER BY x.case_id, x.rep)
			FROM eval_result x WHERE x.run_id = r.id AND x.system = 'kb'), '[]')
		FROM eval_run r WHERE r.version_id = ANY($1) ORDER BY r.created_at, r.id`, versionIDs)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[RunProgress])
	if out == nil {
		out = []RunProgress{}
	}
	return out, err
}
