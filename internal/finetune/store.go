package finetune

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/cdmx-in/kera/internal/api"
)

// Statuses. A job is open from the moment it is made until it is ready, failed or cancelled; only one is open at a
// time on an install.
const (
	stWaiting     = "waiting"
	stTraining    = "training"
	stUploading   = "uploading"
	stRegistering = "registering"
	stEvaluating  = "evaluating"
	stReady       = "ready"
	stDeployed    = "deployed"
	stFailed      = "failed"
	stCancelled   = "cancelled"
)

const openStatuses = `'waiting', 'training', 'uploading', 'registering', 'evaluating'`

func isOpen(status string) bool {
	switch status {
	case stWaiting, stTraining, stUploading, stRegistering, stEvaluating:
		return true
	}
	return false
}

// Trainer is what Kera knows of the machine that trains.
type Trainer struct {
	Connected bool       `json:"connected"`
	GPU       string     `json:"gpu"`
	VRAMGB    float64    `json:"vram_gb"`
	LastSeen  *time.Time `json:"last_seen"`
}

// Scores are the judge's grade of the test questions in points from 0 to 100, with a 95% interval.
type Scores struct {
	Base    *float64    `json:"base"`
	Tuned   *float64    `json:"tuned"`
	CIBase  *[2]float64 `json:"ci_base,omitempty"`
	CITuned *[2]float64 `json:"ci_tuned,omitempty"`
	N       int         `json:"n"`
}

// Job is one fine-tune as the API shows it.
type Job struct {
	ID             string    `json:"id"`
	Name           string    `json:"name"`
	Status         string    `json:"status"`
	Phase          string    `json:"phase"`
	Message        string    `json:"message"` // addition to the contract: what Kera or the trainer says it is doing
	DistillJobID   string    `json:"distill_job_id"`
	DistillJobName string    `json:"distill_job_name"`
	Student        string    `json:"student"`
	Preset         string    `json:"preset"`
	Where          string    `json:"where"`
	Locality       string    `json:"locality"`
	PrivateRide    bool      `json:"private_override"`
	Examples       Examples  `json:"examples"`
	Blocked        int       `json:"blocked"`
	AssistantID    string    `json:"assistant_id"`
	EvalSetID      string    `json:"eval_set_id"`
	Trainer        Trainer   `json:"trainer"`
	Step           int       `json:"step"`
	TotalSteps     int       `json:"total_steps"`
	Loss           *float64  `json:"loss"`
	ETASeconds     *int      `json:"eta_seconds"`
	ModelName      string    `json:"model_name"`
	AdapterOnly    bool      `json:"adapter_only"`
	Verdict        string    `json:"verdict"`
	Scores         Scores    `json:"scores"`
	EvalRunIDs     RunIDs    `json:"eval_run_ids"`
	Error          string    `json:"error"`
	CreatedBy      string    `json:"created_by"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
}

// Examples counts what the trainer gets.
type Examples struct {
	Train int `json:"train"`
	Val   int `json:"val"`
}

// RunIDs are the two evaluation runs.
type RunIDs struct {
	Base  string `json:"base"`
	Tuned string `json:"tuned"`
}

// sentence makes msg a complete sentence: the page puts a hint of its own after an error, and a message that has no full stop
// runs into it.
func sentence(msg string) string {
	msg = strings.TrimSpace(msg)
	if msg == "" || strings.HasSuffix(msg, ".") || strings.HasSuffix(msg, "!") || strings.HasSuffix(msg, "?") {
		return msg
	}
	return msg + "."
}

func conflict(msg string) error { return api.Errf(http.StatusConflict, "conflict", sentence(msg)) }
func notFound(what string) error {
	return api.Errf(http.StatusNotFound, "not_found", sentence(what+" not found"))
}
func bad(field, msg string) error { return api.FieldErr(field, "bad_finetune", sentence(msg)) }

func isUnique(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "23505"
}

const errOneOpen = "another fine-tune is open (waiting, training, being registered or evaluated): finish, cancel or delete it first"

// connectedWithin is how recently the trainer must have called for the page to say it is connected.
const connectedWithin = 3 * time.Minute

const jobCols = `id, name, status, phase, message, distill_job_id, distill_job_name, student, preset, location, locality, private_override,
	n_train, n_val, blocked, assistant_id, COALESCE(eval_set_id, ''), trainer_gpu, trainer_vram_gb, trainer_seen_at, step, total_steps,
	loss, eta_seconds, model_name, adapter_only, verdict, scores, COALESCE(eval_run_base, ''), COALESCE(eval_run_tuned, ''), error,
	COALESCE(created_by, ''), created_at, updated_at`

func scanJob(row pgx.Row, now time.Time) (Job, error) {
	var j Job
	var scores []byte
	err := row.Scan(&j.ID, &j.Name, &j.Status, &j.Phase, &j.Message, &j.DistillJobID, &j.DistillJobName, &j.Student, &j.Preset, &j.Where, &j.Locality, &j.PrivateRide,
		&j.Examples.Train, &j.Examples.Val, &j.Blocked, &j.AssistantID, &j.EvalSetID, &j.Trainer.GPU, &j.Trainer.VRAMGB, &j.Trainer.LastSeen, &j.Step, &j.TotalSteps,
		&j.Loss, &j.ETASeconds, &j.ModelName, &j.AdapterOnly, &j.Verdict, &scores, &j.EvalRunIDs.Base, &j.EvalRunIDs.Tuned, &j.Error,
		&j.CreatedBy, &j.CreatedAt, &j.UpdatedAt)
	if err != nil {
		return j, err
	}
	j.Trainer.Connected = j.Trainer.LastSeen != nil && now.Sub(*j.Trainer.LastSeen) < connectedWithin &&
		(j.Status == stWaiting || j.Status == stTraining || j.Status == stUploading)
	return j, json.Unmarshal(scores, &j.Scores)
}

func (s *Service) getJob(ctx context.Context, id string) (Job, error) {
	j, err := scanJob(s.DB.QueryRow(ctx, `SELECT `+jobCols+` FROM finetune_job WHERE id = $1`, id), s.now())
	if errors.Is(err, pgx.ErrNoRows) {
		return j, notFound("fine-tune")
	}
	return j, err
}

func (s *Service) listJobs(ctx context.Context) ([]Job, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+jobCols+` FROM finetune_job ORDER BY created_at DESC, id DESC`)
	if err != nil {
		return nil, err
	}
	now := s.now()
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Job, error) { return scanJob(row, now) })
	if out == nil {
		out = []Job{}
	}
	return out, err
}

// rec is what the server needs of a job and the API does not show.
type rec struct {
	ID, Name, Status, Student, Preset, Locality, DistillJobID, AssistantID, EvalSetID, JudgeModel string
	TokenHash                                                                                     string
	TokenExpires                                                                                  time.Time
	AdapterOnly                                                                                   bool
	ArtifactKind, ArtifactSHA                                                                     string
	ArtifactChunks, ArtifactGen                                                                   int
	ModelName, ModelID, CreatedBy, Error, ErrorCode                                               string
}

func (s *Service) getRec(ctx context.Context, id string) (rec, error) {
	var r rec
	err := s.DB.QueryRow(ctx, `SELECT id, name, status, student, preset, locality, distill_job_id, assistant_id, COALESCE(eval_set_id, ''), judge_model,
		token_hash, token_expires_at, adapter_only, artifact_kind, artifact_sha256, artifact_chunks, artifact_gen, model_name, model_id, COALESCE(created_by, ''), error, error_code
		FROM finetune_job WHERE id = $1`, id).Scan(&r.ID, &r.Name, &r.Status, &r.Student, &r.Preset, &r.Locality, &r.DistillJobID, &r.AssistantID, &r.EvalSetID,
		&r.JudgeModel, &r.TokenHash, &r.TokenExpires, &r.AdapterOnly, &r.ArtifactKind, &r.ArtifactSHA, &r.ArtifactChunks, &r.ArtifactGen, &r.ModelName, &r.ModelID, &r.CreatedBy, &r.Error, &r.ErrorCode)
	if errors.Is(err, pgx.ErrNoRows) {
		return r, notFound("fine-tune")
	}
	return r, err
}

// clip cuts s to n bytes without leaving half a character.
func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "") + "..."
}
