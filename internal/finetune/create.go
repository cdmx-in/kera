package finetune

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/audit"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/distill"
	"github.com/cdmx-in/kera/internal/evals"
	"github.com/cdmx-in/kera/internal/ids"
	"github.com/cdmx-in/kera/internal/provider"
)

// studentsNow is the students with whether a job could use each now: Ollama must be reachable, and have the student's base
// model or be able to download it. The reason is plain words for the wizard.
func (s *Service) studentsNow(ctx context.Context) []Student {
	out := make([]Student, len(students))
	copy(out, students)
	var names []string
	var why string
	if conn, err := s.Conn(ctx); err != nil {
		why = "there is no Ollama connection to register the model in"
	} else if ol, err := s.ollama(conn); err != nil {
		why = "the Ollama connection is not usable"
	} else {
		cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		if names, err = ol.Models(cctx); err != nil {
			why = "Ollama cannot be reached from this server"
		}
	}
	var wg sync.WaitGroup
	for i := range out {
		out[i].Usable = why == ""
		out[i].Reason = ""
		if why != "" {
			out[i].Reason = "unavailable: " + why
			continue
		}
		base := out[i].OllamaBase
		if provider.OllamaHas(names, base) || s.CanPull == nil {
			continue
		}
		wg.Go(func() {
			if err := s.CanPull(ctx, base); err != nil {
				out[i].Usable = false
				out[i].Reason = "needs the Ollama model " + base + ", which is not on this server and cannot be downloaded from here (" + clip(err.Error(), 100) + ")"
			}
		})
	}
	wg.Wait()
	return out
}

func (s *Service) newJob(r *http.Request) (int, any, error) {
	return http.StatusOK, map[string]any{"students": s.studentsNow(r.Context()), "presets": presets, "kera_url": s.KeraURL, "trainer_image": s.image,
		"min_examples": minExamples, "override_phrase": OverridePhrase}, nil
}

type createBody struct {
	Name         string `json:"name"`
	DistillJobID string `json:"distill_job_id"`
	Student      string `json:"student"`
	Preset       string `json:"preset"`
	Where        string `json:"where"`
	AssistantID  string `json:"assistant_id"`
	EvalSetID    string `json:"eval_set_id"`
	Override     string `json:"override"`
}

// example is one kept example of a distillation job.
type example struct{ question, answer, split string }

// ponytail: the examples are held in memory (at most the 2000 questions a distillation job may hold) and read again
// by every call of the trainer that needs them; page the query if jobs ever grow far past that.
//
// dataset reads the kept examples of a distillation job and drops, with the guard as it is now, the questions that
// have become held-out evaluation questions since the job was made. blocked is how many it dropped.
func (s *Service) dataset(ctx context.Context, distillID string) (keep []example, blocked int, err error) {
	g, err := distill.LoadGuard(ctx, s.DB)
	if err != nil {
		return nil, 0, err
	}
	rows, err := s.DB.Query(ctx, `SELECT question, answer, split FROM distill_example WHERE job_id = $1 AND status = 'kept' AND answer <> '' ORDER BY position`, distillID)
	if err != nil {
		return nil, 0, err
	}
	all, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (example, error) {
		var e example
		return e, row.Scan(&e.question, &e.answer, &e.split)
	})
	if err != nil {
		return nil, 0, err
	}
	for _, e := range all {
		if g.Check(e.question).Blocked {
			blocked++
			continue
		}
		if e.split == "" {
			e.split = "train"
		}
		keep = append(keep, e)
	}
	return keep, blocked, nil
}

func countSplits(xs []example) (train, val int) {
	for _, e := range xs {
		if e.split == "val" {
			val++
		} else {
			train++
		}
	}
	return train, val
}

// assistant checks what a tuned model is tested in: a real assistant (a model row with a base model, not hidden) that can
// chat, so it can be asked with another base model in its place. local says whether it runs on this install's own hardware.
func (s *Service) assistant(ctx context.Context, m Models, u *auth.User, id string) (local bool, err error) {
	var base string
	var hidden bool
	err = s.DB.QueryRow(ctx, `SELECT COALESCE(base_model_id, ''), hidden FROM model WHERE id = $1`, id).Scan(&base, &hidden)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && base == "") {
		return false, bad("assistant_id", "pick an assistant (a model with a base model, not a plain model): the tuned model is tested inside it")
	}
	if err != nil {
		return false, err
	}
	if hidden {
		return false, bad("assistant_id", id+" is hidden: pick an assistant that people can see")
	}
	if local, err = m.Local(ctx, u, id); err != nil {
		return false, bad("assistant_id", id+": "+err.Error())
	}
	return local, nil
}

// checkTest refuses an eval set whose test questions cannot be scored, with the evaluation's own rule (every question needs
// required facts): found now, not after the training.
func checkTest(set evals.SetRow) error {
	for _, c := range testCases(set.Cases) {
		if len(c.Facts) == 0 {
			return bad("eval_set_id", "the test question "+c.ID+" of the set "+set.Name+" has no required facts, so its answers cannot be scored: add them (or import the question file), then start again")
		}
	}
	return nil
}

// judge picks the model that grades the evaluation, and checks it now: a job that fails at the end of an hour of
// training for want of a judge would be a bad surprise. Private data is only ever graded by a local model.
func (s *Service) judge(ctx context.Context, m Models, u *auth.User, locality, assistant string) (string, error) {
	var id string
	if locality == "private" {
		id = s.Setting(ctx, "tasks.model_local")
	} else {
		id, _ = m.TaskModelID(ctx, u, assistant)
		if id == "" {
			id = s.Setting(ctx, "tasks.model_local")
		}
	}
	if id == "" {
		return "", bad("assistant_id", "no judge model: set a task model in Settings > Tasks (a local one for private data), so the tuned model can be graded")
	}
	local, err := m.Local(ctx, u, id)
	if err != nil {
		return "", bad("assistant_id", "the judge model "+id+": "+err.Error())
	}
	if locality == "private" && !local {
		return "", bad("assistant_id", "this data is private and the judge model "+id+" is a hosted model: set a local task model in Settings > Tasks")
	}
	return id, nil
}

// createJob makes a job. A refusal is audited with its reason code (the field or the code, never the text).
func (s *Service) createJob(r *http.Request) (int, any, error) {
	status, out, err := s.create(r)
	var ae *api.Error
	if errors.As(err, &ae) {
		reason := ae.Code
		if ae.Field != "" {
			reason = ae.Field
		}
		audit.Record(r.Context(), audit.Event{Action: "finetune.create", Outcome: audit.Failed, Meta: map[string]any{"reason": reason}})
	}
	return status, out, err
}

func (s *Service) create(r *http.Request) (int, any, error) {
	ctx, u := r.Context(), auth.FromContext(r.Context())
	var in createBody
	if err := api.Decode(r, &in); err != nil {
		return 0, nil, err
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > maxName {
		return 0, nil, bad("name", "give the fine-tune a name (up to 200 characters)")
	}
	stu, ok := studentByID(in.Student)
	if !ok {
		return 0, nil, bad("student", "pick one of the listed models to train")
	}
	for _, u := range s.studentsNow(ctx) {
		if u.ID == stu.ID && !u.Usable {
			return 0, nil, bad("student", u.Name+": "+u.Reason)
		}
	}
	if _, ok := presetByID(in.Preset); !ok {
		return 0, nil, bad("preset", "pick quick, balanced or thorough")
	}
	switch in.Where {
	case "remote":
	case "host":
		return 0, nil, bad("where", "training on this server's GPU is coming next: use a GPU you rent or own for now")
	default:
		return 0, nil, bad("where", "where is remote")
	}

	// the data: a finished distillation job
	var dName, dStatus, locality string
	err := s.DB.QueryRow(ctx, `SELECT name, status, locality FROM distill_job WHERE id = $1`, in.DistillJobID).Scan(&dName, &dStatus, &locality)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil, bad("distill_job_id", "that distillation job does not exist")
	}
	if err != nil {
		return 0, nil, err
	}
	if dStatus != "done" {
		return 0, nil, bad("distill_job_id", "finish the review of that distillation job first (it is "+dStatus+")")
	}
	keep, blocked, err := s.dataset(ctx, in.DistillJobID)
	if err != nil {
		return 0, nil, err
	}
	train, val := countSplits(keep)
	if train == 0 {
		return 0, nil, bad("distill_job_id", "no kept example is left to train on (every kept question is now also a held-out evaluation question, or none was kept)")
	}

	// private data goes to a remote machine only when an admin says so, in these exact words
	override := false
	if locality == "private" {
		if in.Override != OverridePhrase {
			return 0, nil, bad("override", "this data is private and the trainer is a machine outside this server. To send it anyway, type exactly: \""+OverridePhrase+"\"")
		}
		override = true
	}

	// the test
	set, err := s.Evals.Set(ctx, in.EvalSetID)
	if err != nil {
		var ae *api.Error
		if errors.As(err, &ae) && ae.Status == http.StatusNotFound {
			return 0, nil, bad("eval_set_id", "that question set does not exist")
		}
		return 0, nil, err
	}
	if len(testCases(set.Cases)) == 0 {
		return 0, nil, bad("eval_set_id", "the set "+set.Name+" has no test questions: mark some questions as test (and the rest as dev) first, so the tuned model is judged on questions it never trained on")
	}
	if err := checkTest(set); err != nil {
		return 0, nil, err
	}
	m, err := s.Models()
	if err != nil {
		return 0, nil, api.Errf(http.StatusServiceUnavailable, "unavailable", err.Error())
	}
	aLocal, err := s.assistant(ctx, m, u, in.AssistantID)
	if err != nil {
		return 0, nil, err
	}
	// the baseline and the tuned runs send the test questions to the assistant's model: for private data it must be local
	if locality == "private" && !aLocal {
		return 0, nil, bad("assistant_id", in.AssistantID+" runs on a hosted model, and this data is private: pick an assistant on a local model, so the test questions stay on this install")
	}
	judge, err := s.judge(ctx, m, u, locality, in.AssistantID)
	if err != nil {
		return 0, nil, err
	}

	// the result is registered in Ollama; whether it takes a LoRA adapter is asked of the running server
	conn, err := s.Conn(ctx)
	if err != nil {
		return 0, nil, err
	}
	adapterOnly := false
	if stu.adapters {
		ol, err := s.ollama(conn)
		if err != nil {
			return 0, nil, err
		}
		pctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		adapterOnly, _ = ol.AcceptsAdapters(pctx) // an unanswered probe means the merged model, which always works
		cancel()
	}

	token, hash, err := newToken()
	if err != nil {
		return 0, nil, err
	}
	// a waiting job whose token ran out without a trainer ever calling no longer blocks the next one
	_, _ = s.DB.Exec(ctx, `UPDATE finetune_job SET status = 'failed', error = 'The trainer did not connect before its token expired.', finished_at = now(), updated_at = now()
		WHERE status = 'waiting' AND token_expires_at < now()`)
	id := ids.New()
	_, err = s.DB.Exec(ctx, `INSERT INTO finetune_job (id, name, distill_job_id, distill_job_name, student, preset, location, locality, private_override,
		n_train, n_val, blocked, assistant_id, eval_set_id, judge_model, token_hash, token_expires_at, adapter_only, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, 'remote', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, NULLIF($18, ''))`,
		id, in.Name, in.DistillJobID, dName, in.Student, in.Preset, locality, override, train, val, blocked, in.AssistantID, in.EvalSetID, judge,
		hash, s.now().Add(tokenTTL), adapterOnly, u.ID)
	if isUnique(err) {
		return 0, nil, conflict(errOneOpen)
	}
	if err != nil {
		return 0, nil, err
	}
	job, err := s.getJob(ctx, id)
	if err != nil {
		return 0, nil, err
	}
	// counts and ids only: never an example, a token or the command
	audit.Record(ctx, audit.Event{Action: "finetune.create", TargetID: id, TargetLabel: job.Name,
		Meta: map[string]any{"student": stu.ID, "preset": in.Preset, "train": train, "val": val, "blocked": blocked, "locality": locality, "private_override": override}})
	if override {
		// its own event: inside a route the create event above is the one the route writes
		oc := audit.With(context.WithoutCancel(ctx), s.DB, audit.KindUser, u.Email)
		audit.Record(oc, audit.Event{Action: "finetune.private_override", TargetID: id, TargetLabel: job.Name, ActorID: u.ID,
			Meta: map[string]any{"train": train, "val": val}})
	}
	return http.StatusCreated, struct {
		Job
		Token   string `json:"token"`
		Command string `json:"command"`
	}{job, token, s.command(id, token)}, nil
}

// testCases are the questions a tuned model is judged on.
func testCases(cs []evals.Case) []evals.Case {
	var out []evals.Case
	for _, c := range cs {
		if c.Split == "test" {
			out = append(out, c)
		}
	}
	return out
}
