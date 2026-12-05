package evals

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strconv"
	"sync"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/app"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/engine"
)

func init() { app.Register("evals", Mount) }

// Service is the evals API.
type Service struct {
	st  *Store
	run *Runner
}

var (
	regMu sync.Mutex
	reg   = map[*app.App]*Service{}
)

// For returns the service Mount built for a (Admin > Improvement starts runs on its own).
func For(a *app.App) *Service {
	regMu.Lock()
	defer regMu.Unlock()
	return reg[a]
}

// New builds the service and starts its runner, which works until ctx ends. Runs left queued or running by a
// restart are marked failed (the engine's runs live in memory, so they cannot be resumed).
func New(ctx context.Context, db *pgxpool.Pool, models func() (Models, error)) (*Service, error) {
	st := &Store{db: db}
	if err := st.failUnfinished(ctx); err != nil {
		return nil, err
	}
	s := &Service{st: st, run: newRunner(st, models)}
	go s.run.Loop(ctx)
	return s, nil
}

// Mount registers the admin-only routes and starts the runner.
func Mount(a *app.App) error {
	ctx, stop := context.WithCancel(context.Background())
	a.Server.OnShutdown(stop)
	s, err := New(ctx, a.DB, func() (Models, error) {
		if e := engine.For(a); e != nil {
			return e, nil
		}
		return nil, errors.New("the chat engine is not available")
	})
	if err != nil {
		return err
	}
	regMu.Lock()
	reg[a] = s
	regMu.Unlock()
	s.routes(a.Server, func(f http.HandlerFunc) http.Handler { return a.Auth.Admin(f) })
	return nil
}

// RunSpec is a run to start. The set is taken as stored: Cases of one Split ("" = all of them).
type RunSpec struct {
	SetID, ModelID, JudgeModel string
	Repeats                    int // 0 = 1
	Split                      string
	VersionID, RoundID         string // the improver's runs
	Ask                        engine.AskOptions
}

// StartRun creates a run as u and queues it.
func (s *Service) StartRun(ctx context.Context, u *auth.User, in RunSpec) (string, error) {
	set, err := s.st.getSet(ctx, in.SetID)
	if err != nil {
		return "", err
	}
	in.Repeats = max(in.Repeats, 1)
	n := len(casesOf(set.Cases, in.Split))
	if n == 0 {
		return "", api.Errf(http.StatusBadRequest, "no_cases", "the set has no "+in.Split+" questions")
	}
	if err := needsFacts(casesOf(set.Cases, in.Split)); err != nil {
		return "", err
	}
	id, err := s.st.createRun(ctx, s.st.db, u.ID, set.ID, in.ModelID, in.Repeats, in.JudgeModel, "live", n*in.Repeats, "queued", nil)
	if err != nil {
		return "", err
	}
	if in.Split != "" || in.VersionID != "" {
		if _, err := s.st.db.Exec(ctx, `UPDATE eval_run SET split = $2, version_id = NULLIF($3, ''), round_id = NULLIF($4, '') WHERE id = $1`,
			id, in.Split, in.VersionID, in.RoundID); err != nil {
			return "", err
		}
	}
	if err := s.run.Enqueue(id, u, in.Ask); err != nil {
		_, _ = s.st.db.Exec(ctx, `DELETE FROM eval_run WHERE id = $1`, id)
		return "", err
	}
	return id, nil
}

// Run returns one run, Set one set with its cases, Rows a run's answers joined with their questions.
func (s *Service) Run(ctx context.Context, id string) (RunRow, error) { return s.st.getRun(ctx, id) }
func (s *Service) Set(ctx context.Context, id string) (SetRow, error) { return s.st.getSet(ctx, id) }
func (s *Service) Rows(ctx context.Context, id string) ([]Row, error) { return s.st.loadRows(ctx, id) }

// Cancel stops a queued or running run.
func (s *Service) Cancel(ctx context.Context, id string) error { return s.run.Cancel(ctx, id) }

// Tokens is what a run's answers and grades cost so far. A call that reported no usage counts a quarter of its text's
// length. ponytail: that estimate leaves out retrieved context that is not a tool result, and Kera's own side calls
// (query writing, compaction) are not counted; the provider's bill is the real figure.
func (s *Service) Tokens(ctx context.Context, id string) (int64, error) {
	rows, err := s.st.loadRows(ctx, id)
	if err != nil {
		return 0, err
	}
	var total int64
	for _, r := range rows {
		answer := r.Usage.total()
		if answer == 0 {
			chars := len(r.Q) + len(r.Answer)
			for _, t := range r.Tools {
				chars += len(t.Result)
			}
			answer = chars / 4
		}
		judge := r.Usage.JudgeTokens
		if judge == 0 && (r.JudgeScore != nil || r.JudgeNote != "") {
			judge = (len(r.Q) + len(r.Ref) + len(r.Answer)) / 4
		}
		total += int64(answer + judge)
	}
	return total, nil
}

// routes registers the handlers; admin wraps each in the access check.
func (s *Service) routes(h interface {
	Handle(pattern string, handler http.Handler)
}, admin func(http.HandlerFunc) http.Handler) {
	h.Handle("GET /api/v1/evals/sets", admin(s.listSets))
	h.Handle("POST /api/v1/evals/sets", admin(s.createSet))
	h.Handle("POST /api/v1/evals/sets/validate", admin(s.validateSet))
	h.Handle("GET /api/v1/evals/sets/{id}", admin(s.getSet))
	h.Handle("PUT /api/v1/evals/sets/{id}", admin(s.updateSet))
	h.Handle("DELETE /api/v1/evals/sets/{id}", admin(s.deleteSet))
	h.Handle("GET /api/v1/evals/runs", admin(s.listRuns))
	h.Handle("POST /api/v1/evals/runs", admin(s.createRun))
	h.Handle("POST /api/v1/evals/runs/import", admin(s.importRunHandler))
	h.Handle("GET /api/v1/evals/runs/{id}", admin(s.getRun))
	h.Handle("DELETE /api/v1/evals/runs/{id}", admin(s.deleteRun))
	h.Handle("POST /api/v1/evals/runs/{id}/cancel", admin(s.cancelRun))
	h.Handle("GET /api/v1/evals/runs/{id}/results", admin(s.results))
	h.Handle("GET /api/v1/evals/runs/{id}/export", admin(s.export))
	h.Handle("GET /api/v1/evals/compare", admin(s.compare))
	h.Handle("GET /api/v1/evals/checks", admin(s.listChecks))
	h.Handle("POST /api/v1/evals/checks", admin(s.startCheck))
	h.Handle("GET /api/v1/evals/checks/{id}", admin(s.getCheck))
	h.Handle("DELETE /api/v1/evals/checks/{id}", admin(s.deleteCheck))
	h.Handle("PUT /api/v1/evals/checks/{id}/items/{n}", admin(s.gradeItem))
	h.Handle("POST /api/v1/evals/checks/{id}/finish", admin(s.finishCheck))
}

func body(w http.ResponseWriter, r *http.Request) ([]byte, error) {
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<20))
	if err != nil {
		return nil, api.Errf(http.StatusRequestEntityTooLarge, "too_large", "the file is too large (64 MiB at most)")
	}
	return b, nil
}

func (s *Service) listSets(w http.ResponseWriter, r *http.Request) {
	out, err := s.st.listSets(r.Context())
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, http.StatusOK, out)
}

// createSet takes a question file (or {name, description, system, cases}); ?name= overrides the file's own name.
func (s *Service) createSet(w http.ResponseWriter, r *http.Request) {
	b, err := body(w, r)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	set, err := ParseSet(b, r.URL.Query().Get("name"))
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	id, err := s.st.createSet(r.Context(), s.st.db, auth.FromContext(r.Context()).ID, set)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	out, err := s.st.getSet(r.Context(), id)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, http.StatusCreated, out)
}

func (s *Service) getSet(w http.ResponseWriter, r *http.Request) {
	out, err := s.st.getSet(r.Context(), r.PathValue("id"))
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, http.StatusOK, out)
}

func (s *Service) updateSet(w http.ResponseWriter, r *http.Request) {
	b, err := body(w, r)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	set, err := ParseSet(b, r.URL.Query().Get("name"))
	if err == nil {
		err = s.st.updateSet(r.Context(), r.PathValue("id"), set)
	}
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	s.getSet(w, r)
}

func (s *Service) deleteSet(w http.ResponseWriter, r *http.Request) {
	if err := s.st.deleteSet(r.Context(), r.PathValue("id")); err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Service) listRuns(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit < 1 || limit > 500 {
		limit = 200
	}
	q := r.URL.Query()
	out, err := s.st.listRuns(r.Context(), limit, runFilter{SetID: q.Get("set_id"), ModelID: q.Get("model_id"), Status: q.Get("status"), Source: q.Get("source")})
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, http.StatusOK, out)
}

type startBody struct {
	SetID      string `json:"set_id"`
	ModelID    string `json:"model_id"`
	Repeats    int    `json:"repeats"`
	Judge      bool   `json:"judge"`
	JudgeModel string `json:"judge_model"`
}

func (s *Service) createRun(w http.ResponseWriter, r *http.Request) {
	var in startBody
	if err := api.Decode(r, &in); err != nil {
		api.Fail(w, r, err)
		return
	}
	ctx, u := r.Context(), auth.FromContext(r.Context())
	if in.Repeats == 0 {
		in.Repeats = 1
	}
	if in.ModelID == "" || in.Repeats < 1 || in.Repeats > 5 {
		api.Fail(w, r, api.Errf(http.StatusBadRequest, "bad_run", "pick a model and 1 to 5 repeats"))
		return
	}
	set, err := s.st.getSet(ctx, in.SetID)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	if err := needsFacts(set.Cases); err != nil {
		api.Fail(w, r, err)
		return
	}
	m, err := s.run.models()
	if err != nil {
		api.Fail(w, r, api.Errf(http.StatusServiceUnavailable, "unavailable", err.Error()))
		return
	}
	judge, err := resolveJudge(ctx, m, u, in.ModelID, in.Judge, in.JudgeModel)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	id, err := s.StartRun(ctx, u, RunSpec{SetID: set.ID, ModelID: in.ModelID, Repeats: in.Repeats, JudgeModel: judge})
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	run, err := s.st.getRun(ctx, id)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, http.StatusCreated, run)
}

func (s *Service) importRunHandler(w http.ResponseWriter, r *http.Request) {
	b, err := body(w, r)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	run, err := s.importRun(r.Context(), auth.FromContext(r.Context()).ID, b)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, http.StatusCreated, run)
}

// getRun returns the run and its summary, computed from the answers stored so far.
func (s *Service) getRun(w http.ResponseWriter, r *http.Request) {
	run, rows, err := s.runRows(r.Context(), r.PathValue("id"))
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"run": run, "summary": Summarize(rows)})
}

func (s *Service) runRows(ctx context.Context, id string) (RunRow, []Row, error) {
	run, err := s.st.getRun(ctx, id)
	if err != nil {
		return run, nil, err
	}
	rows, err := s.st.loadRows(ctx, id)
	return run, rows, err
}

func (s *Service) deleteRun(w http.ResponseWriter, r *http.Request) {
	if err := s.st.deleteRun(r.Context(), r.PathValue("id")); err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Service) cancelRun(w http.ResponseWriter, r *http.Request) {
	if err := s.run.Cancel(r.Context(), r.PathValue("id")); err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"ok": true})
}

// results lists the answers in the raw shape ({kb, bare}).
func (s *Service) results(w http.ResponseWriter, r *http.Request) {
	_, rows, err := s.runRows(r.Context(), r.PathValue("id"))
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	kb, bare := rawRows(rows)
	api.JSON(w, http.StatusOK, rawOut{KB: kb, Bare: bare})
}

// export is the run as the command-line harness's raw JSON, as a download.
func (s *Service) export(w http.ResponseWriter, r *http.Request) {
	run, rows, err := s.runRows(r.Context(), r.PathValue("id"))
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	kb, bare := rawRows(rows)
	w.Header().Set("Content-Disposition", `attachment; filename="kera-eval-raw.json"`)
	api.JSON(w, http.StatusOK, rawOut{Meta: exportMeta(run), KB: kb, Bare: bare})
}

// CaseDelta compares one question across two runs (kb answers, averaged over repeats).
type CaseDelta struct {
	ID     string   `json:"id"`
	Q      string   `json:"q"`
	Cat    string   `json:"cat,omitempty"`
	Split  string   `json:"split,omitempty"`
	AFacts *float64 `json:"a_facts"`
	BFacts *float64 `json:"b_facts"`
	Delta  *float64 `json:"delta"`
	AJudge *float64 `json:"a_judge"`
	BJudge *float64 `json:"b_judge"`
}

func perCase(rows []Row) (facts, judge map[string]float64, order []string, info map[string]Row) {
	fs, js := map[string][]float64{}, map[string][]float64{}
	info = map[string]Row{}
	for _, r := range rows {
		if r.System == "bare" {
			continue
		}
		if _, ok := info[r.CaseID]; !ok {
			order = append(order, r.CaseID)
			info[r.CaseID] = r
		}
		fs[r.CaseID] = append(fs[r.CaseID], r.Facts)
		if r.JudgeScore != nil {
			js[r.CaseID] = append(js[r.CaseID], float64(*r.JudgeScore)/2)
		}
	}
	facts, judge = map[string]float64{}, map[string]float64{}
	for k, v := range fs {
		facts[k] = mean(v)
	}
	for k, v := range js {
		judge[k] = mean(v)
	}
	return
}

// compare lines two runs up question by question (?a=&b=; delta = b - a).
func (s *Service) compare(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	ra, rowsA, err := s.runRows(ctx, r.URL.Query().Get("a"))
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	rb, rowsB, err := s.runRows(ctx, r.URL.Query().Get("b"))
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	fa, ja, orderA, infoA := perCase(rowsA)
	fb, jb, orderB, infoB := perCase(rowsB)
	seen := map[string]bool{}
	cases := []CaseDelta{}
	ptr := func(m map[string]float64, k string) *float64 {
		if v, ok := m[k]; ok {
			return &v
		}
		return nil
	}
	for _, id := range append(append([]string{}, orderA...), orderB...) {
		if seen[id] {
			continue
		}
		seen[id] = true
		info, ok := infoA[id]
		if !ok {
			info = infoB[id]
		}
		d := CaseDelta{ID: id, Q: info.Q, Cat: info.Cat, Split: info.Split, AFacts: ptr(fa, id), BFacts: ptr(fb, id), AJudge: ptr(ja, id), BJudge: ptr(jb, id)}
		if d.AFacts != nil && d.BFacts != nil {
			v := *d.BFacts - *d.AFacts
			d.Delta = &v
		}
		cases = append(cases, d)
	}
	api.JSON(w, http.StatusOK, map[string]any{"a": ra, "b": rb, "summary_a": Summarize(rowsA), "summary_b": Summarize(rowsB), "cases": cases})
}
