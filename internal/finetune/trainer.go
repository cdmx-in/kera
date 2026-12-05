package finetune

import (
	"bufio"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/cdmx-in/kera/internal/api"
)

// stagingDir holds what a trainer uploads for one job.
func (s *Service) stagingDir(id string) string { return filepath.Join(s.DataDir, "finetune", id) }

func (s *Service) removeStaged(id string) {
	if id != "" {
		_ = os.RemoveAll(s.stagingDir(id))
	}
}

func (s *Service) maxArtifact(adapterOnly bool) int64 {
	if adapterOnly {
		return s.maxAdapter
	}
	return s.maxGGUF
}

func kindOf(adapterOnly bool) string {
	if adapterOnly {
		return "adapter"
	}
	return "gguf"
}

// trainerSpec tells the trainer what to train and how.
func (s *Service) trainerSpec(w http.ResponseWriter, r *http.Request, j rec) {
	stu, _ := studentByID(j.Student)
	p, _ := presetByID(j.Preset)
	keep, blocked, err := s.dataset(r.Context(), j.DistillJobID)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	train, val := countSplits(keep)
	s.countData(r, j.ID, train, val, blocked)
	api.JSON(w, http.StatusOK, map[string]any{"name": j.Name, "student": map[string]string{"hf_id": stu.HFID, "name": stu.Name}, "preset": p,
		"adapter_only": j.AdapterOnly, "train_examples": train, "val_examples": val, "chunk_bytes": s.chunkBytes, "max_artifact_bytes": s.maxArtifact(j.AdapterOnly)})
}

// countData keeps the counts the page shows equal to what the trainer is given.
func (s *Service) countData(r *http.Request, id string, train, val, blocked int) {
	_, _ = s.DB.Exec(r.Context(), `UPDATE finetune_job SET n_train = $2, n_val = $3, blocked = $4, updated_at = now() WHERE id = $1 AND status IN ('waiting', 'training')`, id, train, val, blocked)
}

// trainerDataset streams the kept examples as chat JSONL, after the leakage guard has been run again: a question that
// became a held-out evaluation question since the fine-tune was made is not sent.
func (s *Service) trainerDataset(w http.ResponseWriter, r *http.Request, j rec) {
	if j.Status == stUploading {
		// the data is asked for again while an upload was in progress: a new trainer run (the old one was killed, or restarted
		// by its machine). It trains again, so what it had uploaded is thrown away and the job goes back to training.
		// the move comes first: work is stopped only when this call really moved the job (a verification that has just
		// moved it on to registering must not be cancelled by a late request)
		tag, err := s.DB.Exec(r.Context(), `UPDATE finetune_job SET status = 'training', phase = 'prepare', artifact_kind = '', artifact_chunks = 0, artifact_gen = artifact_gen + 1, message = $2, updated_at = now()
			WHERE id = $1 AND status = 'uploading'`, j.ID, "The trainer started again: its earlier upload was discarded.")
		if err != nil {
			api.Fail(w, r, err)
			return
		}
		if tag.RowsAffected() == 0 {
			terr(w, http.StatusUnprocessableEntity, "wrong_state", "the upload was already accepted: the data is not sent again")
			return
		}
		s.stopWork(j.ID)
		s.forgetVerification(j.ID)
		_, _ = s.DB.Exec(r.Context(), `DELETE FROM finetune_chunk WHERE job_id = $1`, j.ID)
		s.removeStaged(j.ID)
		slog.Info("finetune: the trainer started again during an upload; its chunks were discarded", "job", j.ID)
	}
	keep, blocked, err := s.dataset(r.Context(), j.DistillJobID)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	train, val := countSplits(keep)
	if train == 0 {
		_, _ = s.DB.Exec(r.Context(), `UPDATE finetune_job SET status = 'failed', error = 'The distillation job has no example left to train on (it was deleted, or its questions are now held out).', finished_at = now(), updated_at = now()
			WHERE id = $1 AND status IN ('waiting', 'training')`, j.ID)
		terr(w, http.StatusUnprocessableEntity, "no_data", "the distillation job has no example left to train on: the fine-tune ended")
		return
	}
	s.countData(r, j.ID, train, val, blocked)
	type message struct {
		Role    string `json:"role"`
		Content string `json:"content"`
	}
	type line struct {
		Messages []message `json:"messages"`
		Split    string    `json:"split"`
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Finetune-Blocked", strconv.Itoa(blocked))
	bw := bufio.NewWriter(w)
	enc := json.NewEncoder(bw)
	enc.SetEscapeHTML(false)
	for _, e := range keep {
		_ = enc.Encode(line{Messages: []message{{"user", e.question}, {"assistant", e.answer}}, Split: e.split})
	}
	_ = bw.Flush()
}

// eventPhases are what a trainer may report; the server's own phases (register, evaluate) are not among them.
var eventPhases = map[string]bool{"": true, "prepare": true, "train": true, "merge": true, "export": true, "upload": true}

type eventBody struct {
	Phase      string   `json:"phase"`
	Step       int      `json:"step"`
	TotalSteps int      `json:"total_steps"`
	Loss       *float64 `json:"loss"`
	LR         *float64 `json:"lr"`
	ETASeconds *float64 `json:"eta_seconds"`
	Message    string   `json:"message"`
	GPU        *struct {
		Name   string  `json:"name"`
		VRAMGB float64 `json:"vram_gb"`
	} `json:"gpu"`
}

// ponytail: events are throttled per job in memory (a restart forgets it). At one every two seconds a job reaches the cap
// of maxEvents rows after about eleven hours, and what comes later is not drawn on the loss curve. Upgrade path: keep every
// tenth row once a job has a few thousand.
//
// minEventGap is the closest two events of one phase are stored: the trainer is told to send one per two seconds, and
// this keeps a misbehaving one from filling the table.
const minEventGap = 500 // milliseconds

// maxEvents is how many event rows a job keeps.
const maxEvents = 20000

func (s *Service) trainerEvents(w http.ResponseWriter, r *http.Request, j rec) {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var in eventBody
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		terr(w, http.StatusBadRequest, "bad_json", "invalid JSON body")
		return
	}
	if !eventPhases[in.Phase] {
		terr(w, http.StatusBadRequest, "bad_phase", "phase is prepare, train, merge, export or upload")
		return
	}
	now := s.now()
	s.mu.Lock()
	last, seen := s.lastEvent[j.ID]
	drop := seen && last.phase == in.Phase && now.Sub(last.at).Milliseconds() < minEventGap
	if !drop {
		s.lastEvent[j.ID] = lastEvent{now, in.Phase}
	}
	s.mu.Unlock()
	if drop {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	var eta *int
	if in.ETASeconds != nil && *in.ETASeconds >= 0 && *in.ETASeconds < 1e9 {
		v := int(*in.ETASeconds)
		eta = &v
	}
	gpu, vram := "", 0.0
	if in.GPU != nil {
		gpu, vram = clip(in.GPU.Name, 120), min(max(in.GPU.VRAMGB, 0), 4096)
	}
	msg := clip(in.Message, 300)
	step, total := max(in.Step, 0), max(in.TotalSteps, 0)
	// The job and its event in one statement, so event numbers follow each other. Only a train event moves the numbers the page
	// shows (a heartbeat during merge or upload says nothing about them). Rows stop at maxEvents per job: the job is still
	// updated, the extra events are accepted and not stored.
	_, err := s.DB.Exec(r.Context(), `WITH old AS (SELECT event_seq AS prev FROM finetune_job WHERE id = $1),
		j AS (UPDATE finetune_job SET event_seq = event_seq + CASE WHEN event_seq < $11 THEN 1 ELSE 0 END, updated_at = now(),
			phase = CASE WHEN $2 <> '' THEN $2 ELSE phase END,
			status = CASE WHEN status = 'waiting' AND $2 = 'train' THEN 'training' ELSE status END,
			step = CASE WHEN $2 = 'train' THEN $3 ELSE step END, total_steps = CASE WHEN $2 = 'train' THEN $4 ELSE total_steps END,
			loss = CASE WHEN $2 = 'train' THEN $5 ELSE loss END, eta_seconds = CASE WHEN $2 = 'train' THEN $6 ELSE eta_seconds END,
			message = CASE WHEN $7 <> '' THEN $7 ELSE message END,
			trainer_gpu = CASE WHEN $8 <> '' THEN $8 ELSE trainer_gpu END, trainer_vram_gb = CASE WHEN $8 <> '' THEN $9 ELSE trainer_vram_gb END
			WHERE id = $1 AND status IN ('waiting', 'training', 'uploading') RETURNING event_seq)
		INSERT INTO finetune_event (job_id, n, phase, step, total_steps, loss, lr, message)
		SELECT $1, j.event_seq, $2, $3, $4, $5, $10, $7 FROM j, old WHERE old.prev < $11
		ON CONFLICT (job_id, n) DO NOTHING`,
		j.ID, in.Phase, step, total, in.Loss, eta, msg, gpu, vram, in.LR, maxEvents)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// trainerFail is a trainer saying it cannot go on.
func (s *Service) trainerFail(w http.ResponseWriter, r *http.Request, j rec) {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var in struct {
		Error string `json:"error"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		terr(w, http.StatusBadRequest, "bad_json", "invalid JSON body")
		return
	}
	msg := strings.TrimSpace(in.Error)
	if msg == "" {
		msg = "The trainer stopped without saying why."
	}
	if err := s.fail(r.Context(), j.ID, clip(msg, 500), stWaiting, stTraining, stUploading); err != nil {
		api.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// fail ends a job that is in one of the given statuses; a job already over is left as it is.
func (s *Service) fail(ctx context.Context, id, msg string, from ...string) error {
	return s.failWith(ctx, id, msg, "", from...)
}

// failWith is fail with a code that says why: "bad_artifact" when the upload itself was bad, which a trainer that asks for
// the result of its upload (complete) is then told, with the message, every time it asks.
func (s *Service) failWith(ctx context.Context, id, msg, code string, from ...string) error {
	tag, err := s.DB.Exec(ctx, `UPDATE finetune_job SET status = 'failed', error = $2, error_code = $4, finished_at = now(), updated_at = now() WHERE id = $1 AND status = ANY($3)`, id, sentence(msg), from, code)
	if err != nil {
		return err
	}
	if tag.RowsAffected() > 0 {
		s.removeStaged(id)
		s.cancelRuns(ctx, id)
	}
	return nil
}
