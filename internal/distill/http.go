package distill

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/audit"
	"github.com/cdmx-in/kera/internal/auth"
)

func (s *Service) listJobs(r *http.Request) (int, any, error) {
	out, err := s.st.listJobs(r.Context())
	return http.StatusOK, out, err
}

func (s *Service) getJob(r *http.Request) (int, any, error) {
	job, err := s.st.getJob(r.Context(), r.PathValue("id"))
	return http.StatusOK, job, err
}

func (s *Service) deleteJob(r *http.Request) (int, any, error) {
	id := r.PathValue("id")
	tag, err := s.st.db.Exec(r.Context(), `DELETE FROM distill_job WHERE id = $1 AND status NOT IN ('queued', 'running')`, id)
	if err != nil {
		return 0, nil, err
	}
	if tag.RowsAffected() == 0 {
		if _, err := s.st.getJob(r.Context(), id); err != nil {
			return 0, nil, err
		}
		return 0, nil, conflict("cancel the job before deleting it")
	}
	return http.StatusOK, map[string]any{"ok": true}, nil
}

// startJob queues a draft, or resumes a failed or cancelled job: only the questions without an answer are asked. The
// body may be empty, or {"spend_limit": n} to raise the limit a job stopped at.
func (s *Service) startJob(r *http.Request) (int, any, error) {
	ctx, u, id := r.Context(), auth.FromContext(r.Context()), r.PathValue("id")
	var in struct {
		SpendLimit *int64 `json:"spend_limit"`
	}
	b, err := io.ReadAll(http.MaxBytesReader(nil, r.Body, 1<<16))
	if err != nil {
		return 0, nil, api.Errf(http.StatusBadRequest, "bad_json", "the request body could not be read")
	}
	if len(strings.TrimSpace(string(b))) > 0 {
		if err := json.Unmarshal(b, &in); err != nil {
			return 0, nil, api.Errf(http.StatusBadRequest, "bad_json", "invalid JSON body: "+err.Error())
		}
	}
	if in.SpendLimit != nil && *in.SpendLimit < minSpendLimit {
		return 0, nil, bad("spend_limit", "the spend limit is at least 10000 tokens")
	}
	job, err := s.st.getJob(ctx, id)
	if err != nil {
		return 0, nil, err
	}
	if job.Source.Kind == "import" || (job.Status != "draft" && job.Status != "failed" && job.Status != "cancelled") {
		return 0, nil, conflict("this job is " + job.Status + " and cannot be started")
	}
	m, err := s.run.models()
	if err != nil {
		return 0, nil, api.Errf(http.StatusServiceUnavailable, "unavailable", err.Error())
	}
	// again, not only when the job was made: a model's connection may have changed
	if err := checkLocality(ctx, m, u, job.Locality, job.TeacherModel, job.JudgeModel); err != nil {
		return 0, nil, err
	}
	limit := job.Settings.SpendLimit
	if in.SpendLimit != nil {
		limit = *in.SpendLimit
	}
	if limit <= job.Tokens {
		// only matters while a question is left to ask; with none the job goes straight to review
		var left int
		if err := s.st.db.QueryRow(ctx, `SELECT count(*) FROM distill_example WHERE job_id = $1 AND answer = '' AND status <> 'dropped'`, id).Scan(&left); err != nil {
			return 0, nil, err
		}
		if left > 0 {
			return 0, nil, bad("spend_limit", fmt.Sprintf("%d tokens are already spent: raise the spend limit to continue", job.Tokens))
		}
	}
	tag, err := s.st.db.Exec(ctx, `UPDATE distill_job SET status = 'queued', error = '', finished_at = NULL, updated_at = now(),
		settings = jsonb_set(settings, '{spend_limit}', to_jsonb($3::bigint)) WHERE id = $1 AND status = $2`, id, job.Status, limit)
	if isUnique(err) {
		return 0, nil, conflict(errOneOpen)
	}
	if err != nil {
		return 0, nil, err
	}
	if tag.RowsAffected() == 0 {
		return 0, nil, conflict("this job changed meanwhile; look at it again")
	}
	if err := s.run.Enqueue(id, u); err != nil {
		_, _ = s.st.db.Exec(ctx, `UPDATE distill_job SET status = $2, updated_at = now() WHERE id = $1 AND status = 'queued'`, id, job.Status)
		return 0, nil, err
	}
	return s.getJob(r)
}

func (s *Service) cancelJob(r *http.Request) (int, any, error) {
	if err := s.run.Cancel(r.Context(), r.PathValue("id")); err != nil {
		return 0, nil, err
	}
	return s.getJob(r)
}

// finishJob closes the review: kept examples get their train or val split by a fixed share of their ids.
func (s *Service) finishJob(r *http.Request) (int, any, error) {
	ctx, id := r.Context(), r.PathValue("id")
	job, err := s.st.getJob(ctx, id)
	if err != nil {
		return 0, nil, err
	}
	if job.Status != "review" {
		return 0, nil, conflict("only a job in review can be finished; this one is " + job.Status)
	}
	if job.Counts.Kept == 0 {
		return 0, nil, api.Errf(http.StatusBadRequest, "nothing_kept", "keep at least one example before finishing")
	}
	rows, err := s.st.db.Query(ctx, `SELECT id FROM distill_example WHERE job_id = $1 AND status = 'kept'`, id)
	if err != nil {
		return 0, nil, err
	}
	kept, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return 0, nil, err
	}
	var train, val []string
	for _, e := range kept {
		if splitOf(e, job.Settings.ValPercent) == "val" {
			val = append(val, e)
		} else {
			train = append(train, e)
		}
	}
	tx, err := s.st.db.Begin(ctx)
	if err != nil {
		return 0, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, `UPDATE distill_job SET status = 'done', finished_at = now(), updated_at = now() WHERE id = $1 AND status = 'review'`, id)
	if err != nil {
		return 0, nil, err
	}
	if tag.RowsAffected() == 0 {
		return 0, nil, conflict("this job changed meanwhile; look at it again")
	}
	for _, c := range []struct {
		split string
		ids   []string
	}{{"train", train}, {"val", val}} {
		if _, err := tx.Exec(ctx, `UPDATE distill_example SET split = $2 WHERE id = ANY($1)`, c.ids, c.split); err != nil {
			return 0, nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, nil, err
	}
	audit.Record(ctx, audit.Event{Action: "distill.finish", TargetID: id, TargetLabel: job.Name,
		Meta: map[string]any{"kept": len(kept), "train": len(train), "val": len(val), "dropped": job.Counts.Dropped, "pending": job.Counts.Pending}})
	return s.getJob(r)
}

func (s *Service) listExamples(r *http.Request) (int, any, error) {
	ctx, q := r.Context(), r.URL.Query()
	id := r.PathValue("id")
	if _, err := s.st.getJob(ctx, id); err != nil {
		return 0, nil, err
	}
	where, args := `job_id = $1`, []any{id}
	switch st := q.Get("status"); st {
	case "":
	case "pending", "kept", "dropped":
		args = append(args, st)
		where += ` AND status = $` + strconv.Itoa(len(args))
	default:
		return 0, nil, bad("status", "status is pending, kept or dropped")
	}
	if q.Get("flagged") == "1" {
		where += ` AND cardinality(flags) > 0`
	}
	if q.Get("answered") == "1" {
		where += ` AND answer <> ''`
	}
	offset, _ := strconv.Atoi(q.Get("offset"))
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit < 1 || limit > 200 {
		limit = 50
	}
	var total int
	if err := s.st.db.QueryRow(ctx, `SELECT count(*) FROM distill_example WHERE `+where, args...).Scan(&total); err != nil {
		return 0, nil, err
	}
	args = append(args, max(offset, 0), limit)
	rows, err := s.st.db.Query(ctx, `SELECT `+exampleCols+` FROM distill_example WHERE `+where+` ORDER BY position OFFSET $`+strconv.Itoa(len(args)-1)+` LIMIT $`+strconv.Itoa(len(args)), args...)
	if err != nil {
		return 0, nil, err
	}
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Example, error) { return scanExample(row) })
	if items == nil {
		items = []Example{}
	}
	return http.StatusOK, map[string]any{"items": items, "total": total}, err
}

// patchExample keeps, drops or edits one example. Answers are only changed while the job is open for review (or
// stopped): a running job is writing them, a finished one is frozen.
func (s *Service) patchExample(r *http.Request) (int, any, error) {
	ctx, id := r.Context(), r.PathValue("id")
	var in struct {
		Status *string `json:"status"`
		Answer *string `json:"answer"`
	}
	if err := api.Decode(r, &in); err != nil {
		return 0, nil, err
	}
	var jobID, jobStatus, answer string
	changed := false
	err := s.st.db.QueryRow(ctx, `SELECT j.id, j.status, e.answer FROM distill_example e JOIN distill_job j ON j.id = e.job_id WHERE e.id = $1`, id).Scan(&jobID, &jobStatus, &answer)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil, notFound("example")
	}
	if err != nil {
		return 0, nil, err
	}
	if jobStatus != "review" && jobStatus != "failed" && jobStatus != "cancelled" {
		return 0, nil, conflict("the examples of a " + jobStatus + " job cannot be changed")
	}
	if in.Status != nil && *in.Status != "kept" && *in.Status != "dropped" && *in.Status != "pending" {
		return 0, nil, bad("status", "status is kept, dropped or pending")
	}
	if in.Answer != nil {
		if strings.TrimSpace(*in.Answer) == "" || len(*in.Answer) > maxAnswer {
			return 0, nil, bad("answer", "the answer needs text (up to 100000 characters)")
		}
		changed = *in.Answer != answer
		answer = *in.Answer
	}
	if in.Status != nil && *in.Status == "kept" && strings.TrimSpace(answer) == "" {
		return 0, nil, bad("status", "an example without an answer cannot be kept")
	}
	row := s.st.db.QueryRow(ctx, `UPDATE distill_example SET answer = COALESCE($2, answer), status = COALESCE($3, status),
		edited = edited OR ($2::text IS NOT NULL AND $2::text <> answer),
		judge_score = CASE WHEN $2::text IS NOT NULL AND $2::text <> answer THEN NULL ELSE judge_score END
		WHERE id = $1 RETURNING `+exampleCols, id, in.Answer, in.Status)
	ex, err := scanExample(row)
	if err != nil {
		return 0, nil, err
	}
	if in.Answer != nil {
		s.st.refreshDone(ctx, jobID)
	}
	// the job id, so many review clicks trace back to one job; never the text
	audit.Record(ctx, audit.Event{Action: "distill.review", TargetID: id, Meta: map[string]any{"job": jobID, "status": ex.Status, "answer_edited": changed}})
	return http.StatusOK, ex, nil
}

// exportJob streams the kept examples as chat JSONL, one line each. It is allowed in review and when done, and it
// is audited with counts only, never text. A question that has become a held-out evaluation question since the job
// was made is left out.
func (s *Service) exportJob(w http.ResponseWriter, r *http.Request) {
	ctx, id := r.Context(), r.PathValue("id")
	fail := func(err error) { api.Fail(w, r, err) }
	job, err := s.st.getJob(ctx, id)
	if err != nil {
		fail(err)
		return
	}
	if job.Status != "review" && job.Status != "done" {
		fail(conflict("a job can be exported in review or when done; this one is " + job.Status))
		return
	}
	g, err := LoadGuard(ctx, s.st.db)
	if err != nil {
		fail(err)
		return
	}
	rows, err := s.st.db.Query(ctx, `SELECT id, question, answer FROM distill_example WHERE job_id = $1 AND status = 'kept' AND answer <> '' ORDER BY position`, id)
	if err != nil {
		fail(err)
		return
	}
	// ponytail: the export is held in memory twice (the rows, then the encoded lines) and is not streamed. Fine at the
	// 2000 questions a job may hold; page the query and encode as it goes if jobs grow.
	type pair struct{ id, q, a string }
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (pair, error) {
		var p pair
		return p, row.Scan(&p.id, &p.q, &p.a)
	})
	if err != nil {
		fail(err)
		return
	}
	type message struct {
		Role    string `json:"role"`
		Content string `json:"content"`
	}
	type line struct {
		Messages []message `json:"messages"`
		Split    string    `json:"split"`
	}
	var out []line
	train, val := 0, 0
	for _, p := range items {
		if g.Check(p.q).Blocked {
			continue
		}
		l := line{Messages: []message{{"user", p.q}, {"assistant", p.a}}, Split: splitOf(p.id, job.Settings.ValPercent)}
		out = append(out, l)
		if l.Split == "val" {
			val++
		} else {
			train++
		}
	}
	audit.Record(ctx, audit.Event{Action: "distill.export", TargetID: id, TargetLabel: job.Name,
		Meta: map[string]any{"examples": train + val, "train": train, "val": val, "blocked": len(items) - len(out)}})
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Content-Disposition", `attachment; filename="kera-distill-`+id+`.jsonl"`)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Distill-Blocked", strconv.Itoa(len(items)-len(out))) // kept questions left out: held out since
	bw := bufio.NewWriter(w)
	enc := json.NewEncoder(bw)
	enc.SetEscapeHTML(false)
	for _, l := range out {
		_ = enc.Encode(l)
	}
	_ = bw.Flush()
}
