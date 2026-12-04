package distill

import (
	"context"
	"encoding/json"
	"errors"
	"hash/fnv"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cdmx-in/kera/internal/api"
)

// Settings steer one job. The server fills what a request leaves out.
type Settings struct {
	Parallel   int   `json:"parallel"`    // answers asked at once, 1..8
	DropBelow  int   `json:"drop_below"`  // a judged answer under this grade is dropped; 0 = never
	SpendLimit int64 `json:"spend_limit"` // tokens for the whole job, teacher and judge
	ValPercent int   `json:"val_percent"` // share of kept examples exported as val
}

const (
	minSpendLimit = 10_000
	minExamples   = 200 // below this the wizard warns
)

func defaultSettings() Settings {
	return Settings{Parallel: 4, DropBelow: 1, SpendLimit: 2_000_000, ValPercent: 10}
}

// Source says where the questions came from.
type Source struct {
	Kind    string `json:"kind"` // set | paste | import
	SetID   string `json:"set_id,omitempty"`
	SetName string `json:"set_name,omitempty"`
}

// Counts is how many examples are in each review state.
type Counts struct {
	Pending int `json:"pending"`
	Kept    int `json:"kept"`
	Dropped int `json:"dropped"`
}

// Job is one distillation job as the API shows it.
type Job struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	Status       string    `json:"status"`
	Source       Source    `json:"source"`
	TeacherModel string    `json:"teacher_model"`
	JudgeModel   string    `json:"judge_model"`
	Locality     string    `json:"locality"`
	Settings     Settings  `json:"settings"`
	Done         int       `json:"done"`
	Total        int       `json:"total"`
	Tokens       int64     `json:"tokens"`
	Counts       Counts    `json:"counts"`
	Flagged      int       `json:"flagged"`
	Error        string    `json:"error"`
	CreatedBy    string    `json:"created_by"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

// Example is one question with its answer.
type Example struct {
	ID         string   `json:"id"`
	Position   int      `json:"position"`
	Question   string   `json:"question"`
	Answer     string   `json:"answer"`
	Reference  string   `json:"reference"`
	JudgeScore *int     `json:"judge_score"`
	Status     string   `json:"status"`
	Edited     bool     `json:"edited"`
	Split      string   `json:"split"`
	Flags      []string `json:"flags"`
}

// Store is the distillation tables.
type Store struct{ db *pgxpool.Pool }

func conflict(msg string) error { return api.Errf(http.StatusConflict, "conflict", msg) }
func notFound(what string) error {
	return api.Errf(http.StatusNotFound, "not_found", what+" not found")
}
func bad(field, msg string) error { return api.FieldErr(field, "bad_distill", msg) }

func isUnique(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "23505"
}

const errOneOpen = "another distillation job is open (queued, running or in review): finish or delete it first"

const jobCols = `j.id, j.name, j.status, j.source, COALESCE(j.set_id, ''), j.set_name, j.teacher_model, j.judge_model, j.locality, j.settings,
	j.done, j.total, j.tokens, c.pending, c.kept, c.dropped, c.flagged, j.error, COALESCE(j.created_by, ''), j.created_at, j.updated_at`

const jobFrom = ` FROM distill_job j CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE status = 'pending') AS pending,
	count(*) FILTER (WHERE status = 'kept') AS kept, count(*) FILTER (WHERE status = 'dropped') AS dropped,
	count(*) FILTER (WHERE cardinality(flags) > 0) AS flagged FROM distill_example WHERE job_id = j.id) c`

func scanJob(row pgx.Row) (Job, error) {
	var j Job
	var settings []byte
	err := row.Scan(&j.ID, &j.Name, &j.Status, &j.Source.Kind, &j.Source.SetID, &j.Source.SetName, &j.TeacherModel, &j.JudgeModel, &j.Locality, &settings,
		&j.Done, &j.Total, &j.Tokens, &j.Counts.Pending, &j.Counts.Kept, &j.Counts.Dropped, &j.Flagged, &j.Error, &j.CreatedBy, &j.CreatedAt, &j.UpdatedAt)
	if err != nil {
		return j, err
	}
	if j.Source.Kind != "set" {
		j.Source.SetName = ""
	}
	return j, json.Unmarshal(settings, &j.Settings)
}

func (s *Store) getJob(ctx context.Context, id string) (Job, error) {
	j, err := scanJob(s.db.QueryRow(ctx, `SELECT `+jobCols+jobFrom+` WHERE j.id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return j, notFound("job")
	}
	return j, err
}

func (s *Store) listJobs(ctx context.Context) ([]Job, error) {
	rows, err := s.db.Query(ctx, `SELECT `+jobCols+jobFrom+` ORDER BY j.created_at DESC, j.id DESC`)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Job, error) { return scanJob(row) })
	if out == nil {
		out = []Job{}
	}
	return out, err
}

const exampleCols = `id, position, question, answer, reference, judge_score, status, edited, split, flags`

func scanExample(row pgx.Row) (Example, error) {
	var e Example
	err := row.Scan(&e.ID, &e.Position, &e.Question, &e.Answer, &e.Reference, &e.JudgeScore, &e.Status, &e.Edited, &e.Split, &e.Flags)
	if e.Flags == nil {
		e.Flags = []string{}
	}
	return e, err
}

// refreshDone recounts the answered examples of a job.
func (s *Store) refreshDone(ctx context.Context, id string) {
	_, _ = s.db.Exec(ctx, `UPDATE distill_job SET done = (SELECT count(*) FROM distill_example WHERE job_id = $1 AND answer <> ''), updated_at = now() WHERE id = $1`, id)
}

const restartMsg = "The server restarted while this job was in progress. The answers so far are kept: start it again to ask the rest."

// failUnfinished marks the jobs a restart interrupted. Their answers stay: starting the job again only asks the rows
// without one.
func (s *Store) failUnfinished(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `UPDATE distill_job SET status = 'failed', finished_at = now(), updated_at = now(),
		error = $1 WHERE status IN ('queued', 'running')`, restartMsg)
	return err
}

// splitOf is the split of a kept example: a fixed share of ids, the same on every call, so the finished job and an
// export made before finishing agree.
// ponytail: a per-id hash, so val_percent is only "about" that share: a small job can get no val rows at all. Upgrade
// path: sort the kept ids by hash and take the first ceil(n*percent/100).
func splitOf(id string, valPercent int) string {
	h := fnv.New32a()
	_, _ = h.Write([]byte(id))
	if int(h.Sum32()%100) < valPercent {
		return "val"
	}
	return "train"
}
