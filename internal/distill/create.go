package distill

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/audit"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/evals"
	"github.com/cdmx-in/kera/internal/ids"
)

const (
	maxQuestions = 2000
	maxText      = 20000  // characters of a question or reference
	maxAnswer    = 100000 // and of an answer
	maxName      = 200
)

// draft is one question on its way into a job.
type draft struct{ q, answer, ref string }

type createBody struct {
	Name   string `json:"name"`
	Source struct {
		Kind     string `json:"kind"`
		SetID    string `json:"set_id"`
		Text     string `json:"text"`
		JSONL    string `json:"jsonl"`
		Declared string `json:"declared"`
	} `json:"source"`
	TeacherModel string `json:"teacher_model"`
	JudgeModel   string `json:"judge_model"`
	Settings     *struct {
		Parallel   *int   `json:"parallel"`
		DropBelow  *int   `json:"drop_below"`
		SpendLimit *int64 `json:"spend_limit"`
		ValPercent *int   `json:"val_percent"`
	} `json:"settings"`
}

func (s *Service) newJob(r *http.Request) (int, any, error) {
	judge := ""
	if s.defaultJudge != nil {
		judge = s.defaultJudge(r.Context())
	}
	return http.StatusOK, map[string]any{"settings": defaultSettings(), "min_examples": minExamples, "max_questions": maxQuestions, "min_spend_limit": minSpendLimit, "default_judge": judge}, nil
}

// fill applies what a request says over the defaults and checks it.
func fill(in *createBody) (Settings, error) {
	st := defaultSettings()
	if p := in.Settings; p != nil {
		if p.Parallel != nil {
			st.Parallel = *p.Parallel
		}
		if p.DropBelow != nil {
			st.DropBelow = *p.DropBelow
		}
		if p.SpendLimit != nil {
			st.SpendLimit = *p.SpendLimit
		}
		if p.ValPercent != nil {
			st.ValPercent = *p.ValPercent
		}
	}
	switch {
	case st.SpendLimit < minSpendLimit:
		return st, bad("spend_limit", "the spend limit is at least 10000 tokens")
	case st.Parallel < 1 || st.Parallel > 8:
		return st, bad("settings", "ask 1 to 8 questions at once")
	case st.DropBelow < 0 || st.DropBelow > 2:
		return st, bad("settings", "drop_below is 0 (never), 1 or 2")
	case st.ValPercent < 0 || st.ValPercent > 50:
		return st, bad("settings", "the validation share is 0 to 50 percent")
	}
	return st, nil
}

// fromPaste is one question per line.
func fromPaste(text string) ([]draft, error) {
	var out []draft
	for _, line := range strings.Split(text, "\n") {
		if q := strings.TrimSpace(line); q != "" {
			out = append(out, draft{q: q})
		}
	}
	return out, nil
}

// fromImport reads lines of {"question", "answer", "reference"?}.
func fromImport(jsonl string) ([]draft, error) {
	var out []draft
	for i, line := range strings.Split(jsonl, "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		var v struct{ Question, Answer, Reference string }
		if err := json.Unmarshal([]byte(line), &v); err != nil {
			return nil, bad("source", fmt.Sprintf("line %d is not a JSON object with question and answer", i+1))
		}
		if strings.TrimSpace(v.Question) == "" || strings.TrimSpace(v.Answer) == "" {
			return nil, bad("source", fmt.Sprintf("line %d needs a question and an answer", i+1))
		}
		out = append(out, draft{q: strings.TrimSpace(v.Question), answer: v.Answer, ref: v.Reference})
	}
	return out, nil
}

// fromSet is the dev questions of an eval set. A set with no split cannot be used: its questions may be the ones a
// model is later judged on.
func (s *Service) fromSet(ctx context.Context, id string) (name string, out []draft, err error) {
	var raw []byte
	if err := s.st.db.QueryRow(ctx, `SELECT name, cases FROM eval_set WHERE id = $1`, id).Scan(&name, &raw); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", nil, bad("source", "that question set does not exist")
		}
		return "", nil, err
	}
	var cases []evals.Case
	if err := json.Unmarshal(raw, &cases); err != nil {
		return "", nil, err
	}
	dev, test := 0, 0
	for _, c := range cases {
		switch c.Split {
		case "dev":
			dev++
			out = append(out, draft{q: c.Q, ref: c.Ref})
		case "test":
			test++
		default:
			return "", nil, bad("source", "the set "+name+" has questions without a dev or test split: split it first, so the questions a model is judged on are never trained on")
		}
	}
	if dev == 0 || test == 0 {
		return "", nil, bad("source", "the set "+name+" needs both dev and test questions: only the dev questions are used, the test questions stay held out")
	}
	return name, out, nil
}

func (s *Service) createJob(r *http.Request) (int, any, error) {
	ctx, u := r.Context(), auth.FromContext(r.Context())
	var in createBody
	if err := api.Decode(r, &in); err != nil {
		return 0, nil, err
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > maxName {
		return 0, nil, bad("name", "give the job a name (up to 200 characters)")
	}
	kind, locality := in.Source.Kind, "private"
	var (
		qs      []draft
		setID   string
		setName string
		err     error
	)
	switch kind {
	case "set":
		setID = in.Source.SetID
		if setName, qs, err = s.fromSet(ctx, setID); err != nil {
			return 0, nil, err
		}
	case "paste":
		qs, err = fromPaste(in.Source.Text)
	case "import":
		qs, err = fromImport(in.Source.JSONL)
	default:
		return 0, nil, bad("source", "pick where the questions come from: a question set, a pasted list or an import")
	}
	if err != nil {
		return 0, nil, err
	}
	// the admin may declare data public; the client never decides the other way
	switch in.Source.Declared {
	case "", "private":
	case "public":
		locality = "public"
	default:
		return 0, nil, bad("source", "declared is private or public")
	}
	if len(qs) == 0 {
		return 0, nil, bad("source", "there are no questions")
	}
	if len(qs) > maxQuestions {
		return 0, nil, bad("source", fmt.Sprintf("at most %d questions in one job", maxQuestions))
	}
	for i, q := range qs {
		if len(q.q) > maxText || len(q.ref) > maxText || len(q.answer) > maxAnswer {
			return 0, nil, bad("source", fmt.Sprintf("question %d is too long (up to %d characters)", i+1, maxText))
		}
	}
	st, err := fill(&in)
	if err != nil {
		return 0, nil, err
	}
	teacher, judge := strings.TrimSpace(in.TeacherModel), strings.TrimSpace(in.JudgeModel)
	if kind == "import" {
		teacher, judge = "", "" // the answers are given: nothing asks a model
	} else {
		if teacher == "" {
			return 0, nil, bad("teacher_model", "pick the model that writes the answers")
		}
		m, err := s.run.models()
		if err != nil {
			return 0, nil, api.Errf(http.StatusServiceUnavailable, "unavailable", err.Error())
		}
		if err := checkLocality(ctx, m, u, locality, teacher, judge); err != nil {
			return 0, nil, err
		}
	}

	// the leakage guard: held-out questions never become training data
	g, err := LoadGuard(ctx, s.st.db)
	if err != nil {
		return 0, nil, err
	}
	kept, flags, removed := qs[:0:0], [][]string{}, 0
	for _, q := range qs {
		v := g.Check(q.q)
		if v.Blocked {
			removed++
			continue
		}
		kept = append(kept, q)
		if v.Near {
			flags = append(flags, []string{FlagNearTest})
		} else {
			flags = append(flags, []string{})
		}
	}
	if len(kept) == 0 {
		return 0, nil, bad("source", "every question is also a held-out evaluation question, so none can be used for training")
	}

	id, err := s.insertJob(ctx, u.ID, in.Name, kind, setID, setName, teacher, judge, locality, st, kept, flags)
	if err != nil {
		return 0, nil, err
	}
	job, err := s.st.getJob(ctx, id)
	if err != nil {
		return 0, nil, err
	}
	audit.Record(ctx, audit.Event{Action: "distill.create", TargetID: id, TargetLabel: job.Name,
		Meta: map[string]any{"source": kind, "examples": len(kept), "removed": removed, "locality": locality}})
	return http.StatusCreated, struct {
		Job
		Removed int `json:"removed"`
	}{job, removed}, nil
}

// insertJob stores a job and every question row in one transaction. An import starts in review, with its answers.
func (s *Service) insertJob(ctx context.Context, userID, name, kind, setID, setName, teacher, judge, locality string, st Settings, qs []draft, flags [][]string) (string, error) {
	id := ids.New()
	status, done := "draft", 0
	if kind == "import" {
		status, done = "review", len(qs)
	}
	settings, _ := json.Marshal(st)
	tx, err := s.st.db.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	_, err = tx.Exec(ctx, `INSERT INTO distill_job (id, name, status, source, set_id, set_name, teacher_model, judge_model, locality, settings, done, total, created_by)
		VALUES ($1, $2, $3, $4, NULLIF($5, ''), $6, $7, $8, $9, $10, $11, $12, NULLIF($13, ''))`,
		id, name, status, kind, setID, setName, teacher, judge, locality, settings, done, len(qs), userID)
	if isUnique(err) {
		return "", conflict(errOneOpen)
	}
	if err != nil {
		return "", err
	}
	b := &pgx.Batch{}
	for i, q := range qs {
		b.Queue(`INSERT INTO distill_example (id, job_id, position, question, answer, reference, flags) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
			ids.New(), id, i, q.q, q.answer, q.ref, flags[i])
	}
	br := tx.SendBatch(ctx, b)
	for range qs {
		if _, err := br.Exec(); err != nil {
			_ = br.Close()
			return "", err
		}
	}
	if err := br.Close(); err != nil {
		return "", err
	}
	return id, tx.Commit(ctx)
}
