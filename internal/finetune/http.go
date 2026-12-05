package finetune

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/audit"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/provider"
)

func (s *Service) list(r *http.Request) (int, any, error) {
	out, err := s.listJobs(r.Context())
	return http.StatusOK, out, err
}

func (s *Service) get(r *http.Request) (int, any, error) {
	job, err := s.getJob(r.Context(), r.PathValue("id"))
	return http.StatusOK, job, err
}

// rotateToken gives a waiting or training job a new token and a new 24 hours; the old token stops working at once.
// The new one is in this answer only.
func (s *Service) rotateToken(r *http.Request) (int, any, error) {
	ctx, id := r.Context(), r.PathValue("id")
	token, hash, err := newToken()
	if err != nil {
		return 0, nil, err
	}
	tag, err := s.DB.Exec(ctx, `UPDATE finetune_job SET token_hash = $2, token_expires_at = $3, updated_at = now() WHERE id = $1 AND status IN ('waiting', 'training', 'uploading')`,
		id, hash, s.now().Add(tokenTTL))
	if err != nil {
		return 0, nil, err
	}
	if tag.RowsAffected() == 0 {
		j, err := s.getJob(ctx, id)
		if err != nil {
			return 0, nil, err
		}
		return 0, nil, conflict("a new command can only be made while the job is waiting, training or uploading; this one is " + j.Status)
	}
	j, err := s.getRec(ctx, id)
	if err != nil {
		return 0, nil, err
	}
	// the job as the target, never the token or the command
	audit.Record(ctx, audit.Event{Action: "finetune.token", TargetID: id, TargetLabel: j.Name})
	return http.StatusOK, map[string]string{"token": token, "command": s.command(id, token)}, nil
}

// cancelJob ends an open job. The trainer finds out on its next call (409 cancelled).
func (s *Service) cancelJob(r *http.Request) (int, any, error) {
	ctx, id := r.Context(), r.PathValue("id")
	tag, err := s.DB.Exec(ctx, `UPDATE finetune_job SET status = 'cancelled', message = '', finished_at = now(), updated_at = now()
		WHERE id = $1 AND status IN (`+openStatuses+`)`, id)
	if err != nil {
		return 0, nil, err
	}
	if tag.RowsAffected() == 0 {
		j, err := s.getJob(ctx, id)
		if err != nil {
			return 0, nil, err
		}
		return 0, nil, conflict("this fine-tune is " + j.Status + ", not open")
	}
	s.stopWork(id)
	s.forgetVerification(id)
	s.cancelRuns(ctx, id)
	s.removeStaged(id)
	return s.get(r)
}

// deleteJob removes a job that is not open, with its metrics and staged file. A model it registered and that was never
// deployed goes too (the model in Ollama, then its hidden row); a deployed one is live and stays. When Ollama cannot be
// reached the model is left, with its hidden row, and the answer says what to remove by hand.
func (s *Service) deleteJob(r *http.Request) (int, any, error) {
	ctx, id := r.Context(), r.PathValue("id")
	j, err := s.getRec(ctx, id)
	if err != nil {
		return 0, nil, err
	}
	if isOpen(j.Status) {
		return 0, nil, conflict("cancel the fine-tune before deleting it")
	}
	// the row first, in one statement that is a no-op for a job that became open meanwhile: then the model goes
	var was string
	err = s.DB.QueryRow(ctx, `DELETE FROM finetune_job WHERE id = $1 AND status NOT IN (`+openStatuses+`) RETURNING status`, id).Scan(&was)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil, conflict("this fine-tune changed meanwhile; look at it again")
	}
	if err != nil {
		return 0, nil, err
	}
	s.cancelRuns(ctx, id)
	note := ""
	if was != stDeployed {
		note = s.discardRec(ctx, j)
	}
	s.removeStaged(id)
	out := map[string]any{"ok": true}
	if note != "" {
		out["note"] = note
	}
	return http.StatusOK, out, nil
}

// evaluateJob asks the test questions again of a registered model: after a set gained test questions, or after an
// evaluation that did not finish. From ready, or from failed when the model is still in Ollama.
func (s *Service) evaluateJob(r *http.Request) (int, any, error) {
	ctx, id, u := r.Context(), r.PathValue("id"), auth.FromContext(r.Context())
	j, err := s.getRec(ctx, id)
	if err != nil {
		return 0, nil, err
	}
	if j.Status != stReady && j.Status != stFailed || j.ModelName == "" || j.ModelID == "" {
		return 0, nil, conflict("only a ready fine-tune, or a failed one whose model is still registered, can be evaluated; this one is " + j.Status)
	}
	set, err := s.Evals.Set(ctx, j.EvalSetID)
	if err != nil || len(testCases(set.Cases)) == 0 {
		return 0, nil, bad("eval_set_id", "the eval set has no test questions (or is gone): add test questions to it first, so the tuned model is judged on questions it never trained on")
	}
	if j.Status == stFailed {
		conn, err := s.Conn(ctx)
		if err != nil {
			return 0, nil, err
		}
		ol, err := s.ollama(conn)
		if err != nil {
			return 0, nil, err
		}
		names, err := ol.Models(ctx)
		if err != nil {
			return 0, nil, api.Errf(http.StatusServiceUnavailable, "unavailable", "Ollama cannot be reached to check the model: "+err.Error())
		}
		if !provider.OllamaHas(names, j.ModelName) {
			return 0, nil, conflict("the model " + j.ModelName + " is no longer in Ollama: start a new fine-tune")
		}
	}
	tag, err := s.DB.Exec(ctx, `UPDATE finetune_job SET status = 'evaluating', phase = 'evaluate', message = 'asking the test questions', error = '', verdict = '', scores = '{}',
		error_code = '', eval_run_base = NULL, eval_run_tuned = NULL, finished_at = NULL, updated_at = now() WHERE id = $1 AND status = $2`, id, j.Status)
	if isUnique(err) {
		return 0, nil, conflict(errOneOpen)
	}
	if err != nil {
		return 0, nil, err
	}
	if tag.RowsAffected() == 0 {
		return 0, nil, conflict("this fine-tune changed meanwhile; look at it again")
	}
	s.background(id, func(ctx context.Context) error { return s.reevaluate(ctx, id, u) })
	return s.get(r)
}

// events are the metrics the trainer posted, for the loss curve: after n, at most 1000 a call, and next is where to go on.
func (s *Service) events(r *http.Request) (int, any, error) {
	ctx, id := r.Context(), r.PathValue("id")
	if _, err := s.getJob(ctx, id); err != nil {
		return 0, nil, err
	}
	after, _ := strconv.Atoi(r.URL.Query().Get("after"))
	rows, err := s.DB.Query(ctx, `SELECT n, at, phase, step, total_steps, loss, lr, message FROM finetune_event WHERE job_id = $1 AND n > $2 ORDER BY n LIMIT 1000`, id, max(after, 0))
	if err != nil {
		return 0, nil, err
	}
	type item struct {
		N          int      `json:"n"`
		At         string   `json:"at"`
		Phase      string   `json:"phase"`
		Step       int      `json:"step"`
		TotalSteps int      `json:"total_steps"`
		Loss       *float64 `json:"loss"`
		LR         *float64 `json:"lr"`
		Message    string   `json:"message"`
	}
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (item, error) {
		var it item
		var at time.Time
		err := row.Scan(&it.N, &at, &it.Phase, &it.Step, &it.TotalSteps, &it.Loss, &it.LR, &it.Message)
		it.At = at.UTC().Format(time.RFC3339Nano)
		return it, err
	})
	if err != nil {
		return 0, nil, err
	}
	if items == nil {
		items = []item{}
	}
	next := max(after, 0)
	if len(items) > 0 {
		next = items[len(items)-1].N
	}
	return http.StatusOK, map[string]any{"items": items, "next": next}, nil
}

// deployJob makes a tested model visible: the hidden flag of its row goes. It is still the admin's choice who may use it
// (a model row grants nobody access by itself), and a model registered in Ollama runs on this install's own hardware.
// The status moves from ready to deployed first, in one statement, so two clicks cannot both deploy; the row that is
// un-hidden is the one written at registration, not one worked out again from today's connection.
func (s *Service) deployJob(r *http.Request) (int, any, error) {
	ctx, id := r.Context(), r.PathValue("id")
	j, err := s.getRec(ctx, id)
	if err != nil {
		return 0, nil, err
	}
	if j.Status == stDeployed {
		return 0, nil, conflict("This model is already deployed")
	}
	if j.Status != stReady {
		return 0, nil, conflict("only a fine-tune that is ready can be deployed; this one is " + j.Status)
	}
	tag, err := s.DB.Exec(ctx, `UPDATE finetune_job SET status = 'deployed', updated_at = now() WHERE id = $1 AND status = 'ready' AND verdict <> '' AND model_id <> ''`, id)
	if err != nil {
		return 0, nil, err
	}
	if tag.RowsAffected() == 0 {
		if cur, err := s.getRec(ctx, id); err == nil {
			switch cur.Status {
			case stReady:
				return 0, nil, conflict("this fine-tune has not been tested yet: evaluate it first, so it is judged before it goes live")
			case stDeployed: // the other click won
				return 0, nil, conflict("This model is already deployed")
			}
		}
		return 0, nil, conflict("this fine-tune was changed meanwhile: look at it again")
	}
	tag, err = s.DB.Exec(ctx, `UPDATE model SET hidden = false, description = $2, updated_at = now() WHERE id = $1`,
		j.ModelID, "Fine-tuned model, tested in "+j.AssistantID+" before it was deployed. It runs on this server only.")
	if err == nil && tag.RowsAffected() == 0 {
		err = conflict("the model row of this fine-tune is gone: it cannot be deployed")
	}
	if err != nil {
		_, _ = s.DB.Exec(context.WithoutCancel(ctx), `UPDATE finetune_job SET status = 'ready', updated_at = now() WHERE id = $1 AND status = 'deployed'`, id)
		return 0, nil, err
	}
	s.Invalidate()
	job, err := s.getJob(ctx, id)
	if err != nil {
		return 0, nil, err
	}
	audit.Record(ctx, audit.Event{Action: "finetune.deploy", TargetID: id, TargetLabel: job.Name, Meta: map[string]any{"verdict": job.Verdict, "student": job.Student}})
	return http.StatusOK, job, nil
}
