// Package improver is Admin > Improvement: it measures an assistant on an eval set, and keeps or rolls back a changed
// version by a fixed rule on the held-out questions. Admin-only; docs/improver.md describes it.
package improver

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/app"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/engine"
	"github.com/cdmx-in/kera/internal/evals"
	"github.com/cdmx-in/kera/internal/ids"
	"github.com/cdmx-in/kera/internal/models"
)

func init() { app.Register("improver", Mount) }

// Service is the improver API and the rounds at work.
type Service struct {
	db     *pgxpool.Pool
	models *models.Registry
	engine func() *engine.Engine // set up by another feature's Mount
	evals  *evals.Service
	poll   time.Duration // how often a running eval is looked at

	mu   sync.Mutex
	jobs map[string]*job
	wg   sync.WaitGroup
}

func newService(db *pgxpool.Pool, reg *models.Registry, eng func() *engine.Engine, ev *evals.Service) *Service {
	return &Service{db: db, models: reg, engine: eng, evals: ev, poll: 2 * time.Second, jobs: map[string]*job{}}
}

// chat is the engine.
func (s *Service) chat() (*engine.Engine, error) {
	if e := s.engine(); e != nil {
		return e, nil
	}
	return nil, api.Errf(http.StatusServiceUnavailable, "unavailable", "the chat engine is not available")
}

// Mount registers the admin-only routes and ends the rounds a restart interrupted.
func Mount(a *app.App) error {
	ev := evals.For(a) // mounted before us: Go initialises the packages we import first
	if ev == nil {
		return errors.New("improver: evals is not mounted")
	}
	s := newService(a.DB, models.For(a), func() *engine.Engine { return engine.For(a) }, ev)
	if err := s.failInterrupted(context.Background()); err != nil {
		return err
	}
	s.routes(a.Server, a.Auth.Admin)
	return nil
}

// routes registers the handlers; every one goes through admin.
func (s *Service) routes(h interface {
	Handle(pattern string, handler http.Handler)
}, admin func(http.Handler) http.Handler) {
	for pattern, f := range map[string]func(*http.Request) (int, any, error){
		"GET /api/v1/improver/targets":              s.listTargets,
		"GET /api/v1/improver/new":                  s.newTarget,
		"GET /api/v1/improver/sets":                 s.listSets,
		"POST /api/v1/improver/targets":             s.createTarget,
		"GET /api/v1/improver/targets/{id}":         s.getTarget,
		"PUT /api/v1/improver/targets/{id}":         s.updateTarget,
		"DELETE /api/v1/improver/targets/{id}":      s.deleteTarget,
		"POST /api/v1/improver/targets/{id}/rounds": s.startRound,
		"POST /api/v1/improver/rounds/{id}/stop":    s.stopRound,

		"POST /api/v1/improver/versions/{id}/approve":      s.approveVersion,
		"POST /api/v1/improver/versions/{id}/reject":       s.rejectVersion,
		"POST /api/v1/improver/versions/{id}/keep":         s.keepAnyway,
		"POST /api/v1/improver/rounds/{id}/recipe/approve": s.approveRecipe,
		"POST /api/v1/improver/rounds/{id}/recipe/reject":  s.rejectRecipe,
	} {
		h.Handle(pattern, admin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			status, out, err := f(r)
			if err != nil {
				api.Fail(w, r, err)
				return
			}
			api.JSON(w, status, out)
		})))
	}
}

var done = map[string]any{"ok": true}

// TargetRow is a target in the list.
type TargetRow struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Ref     string `json:"ref"`
	Name    string `json:"name"`
	SetID   string `json:"set_id"`
	SetName string `json:"set_name"`
	Status  string `json:"round_status"` // of the last round, "" before the first
}

func (s *Service) listTargets(r *http.Request) (int, any, error) {
	rows, err := s.db.Query(r.Context(), `SELECT t.id, t.kind, t.ref, CASE WHEN t.kind = 'cowork' THEN '`+coworkName+`' ELSE COALESCE(NULLIF(m.name, ''), t.ref) END AS target_name, t.set_id, e.name,
		COALESCE((SELECT status FROM improver_round WHERE target_id = t.id ORDER BY created_at DESC LIMIT 1), '')
		FROM improver_target t JOIN eval_set e ON e.id = t.set_id LEFT JOIN model m ON m.id = t.ref ORDER BY target_name, t.id`)
	if err != nil {
		return 0, nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[TargetRow])
	if out == nil {
		out = []TargetRow{}
	}
	return http.StatusOK, out, err
}

// newTarget is what the page that adds a target starts from: what is live now, and the settings a target gets when
// none are given.
func (s *Service) newTarget(r *http.Request) (int, any, error) {
	kind := r.URL.Query().Get("kind")
	live, managed, err := s.live(r.Context(), kind, r.URL.Query().Get("ref"))
	if err != nil {
		return 0, nil, err
	}
	st := settingsFor(kind, live.Model)
	// the judge a round would use when none is picked; run_model matters for the Cowork prompt only. An error leaves
	// it empty: starting a round says what is wrong.
	probe := Target{Kind: kind, Ref: r.URL.Query().Get("ref"), Settings: st}
	probe.Settings.RunModel = r.URL.Query().Get("run_model")
	resolved, _ := s.resolve(r.Context(), auth.FromContext(r.Context()), probe)
	per, err := s.perAnswer(r.Context(), r.URL.Query().Get("set_id"), probe.modelID())
	if err != nil {
		return 0, nil, err
	}
	return http.StatusOK, map[string]any{"settings": st, "model": live.Model, "effort": live.Effort,
		"managed": managed, "min_spend_limit": minSpendLimit, "default_judge": resolved.JudgeModel, "tokens_per_answer": per}, nil
}

// perAnswer is about what one answer costs in tokens, its grade included: that of the last run of these questions to
// this model that finished here. 0 when there is none to go by; imported runs may lack usage, so they do not count.
func (s *Service) perAnswer(ctx context.Context, setID, model string) (int64, error) {
	var id string
	var answers int64
	err := s.db.QueryRow(ctx, `SELECT id, COALESCE((summary->>'answers')::bigint, 0) FROM eval_run
		WHERE set_id = $1 AND model_id = $2 AND status = 'done' AND source = 'live' ORDER BY created_at DESC LIMIT 1`,
		setID, model).Scan(&id, &answers)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && answers == 0) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	total, err := s.evals.Tokens(ctx, id)
	return total / answers, err
}

// settingsFor is the settings a new target starts with.
func settingsFor(kind, model string) Settings {
	st := defaultSettings(model)
	if kind == kindCowork {
		st.ModelsAllowed = []string{}
	}
	return st
}

// SetChoice is an eval set as the pages offer it: its counts, and whether a round can measure on it.
type SetChoice struct {
	ID                string `json:"id"`
	Name              string `json:"name"`
	Questions         int    `json:"questions"`
	Dev               int    `json:"dev"`
	Test              int    `json:"test"`       // held out
	WithFacts         int    `json:"with_facts"` // questions with required facts
	SplitWithoutFacts int    `json:"split_without_facts"`
	Runs              int    `json:"run_count"`
	InUse             bool   `json:"in_use"`  // measured against, so it cannot be edited
	Problem           string `json:"problem"` // "", no_split or no_facts, as starting a round would answer
}

func (s *Service) listSets(r *http.Request) (int, any, error) {
	rows, err := s.db.Query(r.Context(), `SELECT e.id, e.name, e.cases, (SELECT count(*) FROM eval_run r WHERE r.set_id = e.id),
		EXISTS (SELECT 1 FROM improver_target WHERE set_id = e.id) OR EXISTS (SELECT 1 FROM improver_round
			WHERE settings->>'set_id' = e.id AND `+openRound+`)
		FROM eval_set e ORDER BY e.name`)
	if err != nil {
		return 0, nil, err
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (SetChoice, error) {
		var c SetChoice
		var cases []evals.Case
		if err := row.Scan(&c.ID, &c.Name, &cases, &c.Runs, &c.InUse); err != nil {
			return c, err
		}
		info := setInfo(evals.SetRow{Cases: cases})
		c.Questions, c.Dev, c.Test = len(cases), info.Dev, info.Test
		for _, q := range cases {
			if len(q.Facts) > 0 {
				c.WithFacts++
			} else if q.Split != "" {
				c.SplitWithoutFacts++
			}
		}
		c.Problem, _ = unusable(cases)
		return c, nil
	})
	if out == nil {
		out = []SetChoice{}
	}
	return http.StatusOK, out, err
}

// unusable says why a round cannot measure on these questions; "" when it can. Questions without a split are not
// asked, so they need no facts.
func unusable(cases []evals.Case) (code, msg string) {
	if info := setInfo(evals.SetRow{Cases: cases}); info.Dev == 0 || info.Test == 0 {
		return "no_split", `the set needs questions with split "dev" and questions with split "test"`
	}
	for _, c := range cases {
		if c.Split != "" && len(c.Facts) == 0 {
			return "no_facts", "question " + c.ID + " has no required facts"
		}
	}
	return "", ""
}

func (s *Service) createTarget(r *http.Request) (int, any, error) {
	var in struct {
		Kind  string `json:"kind"`
		Ref   string `json:"ref"`
		SetID string `json:"set_id"`

		RunModel string `json:"run_model"`
		// Settings, as PUT takes them; the defaults when absent
		Settings *Settings `json:"settings"`
	}
	if err := api.Decode(r, &in); err != nil {
		return 0, nil, err
	}
	ctx, u := r.Context(), auth.FromContext(r.Context())
	if (in.Kind != kindAssistant && in.Kind != kindCowork) || (in.Kind == kindCowork && in.Ref != "") {
		return 0, nil, api.Errf(http.StatusBadRequest, "bad_kind", `kind must be assistant, or cowork without a ref`)
	}
	if _, err := s.evals.Set(ctx, in.SetID); err != nil {
		return 0, nil, err
	}
	live, _, err := s.live(ctx, in.Kind, in.Ref)
	if err != nil {
		return 0, nil, err
	}
	t := Target{ID: ids.New(), Kind: in.Kind, Ref: in.Ref, SetID: in.SetID, Settings: settingsFor(in.Kind, live.Model)}
	if in.Settings != nil {
		t.Settings = *in.Settings
		t.Settings.SetID = ""
		if t.Settings.ModelsAllowed == nil {
			t.Settings.ModelsAllowed = []string{}
		}
	}
	if in.Kind == kindCowork && t.Settings.RunModel == "" {
		t.Settings.RunModel = in.RunModel
	}
	if err := s.check(ctx, u, t, t.Settings, live.Model); err != nil {
		return 0, nil, err
	}
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO improver_target (id, kind, ref, set_id, settings) VALUES ($1, $2, $3, $4, $5)`,
			t.ID, t.Kind, t.Ref, t.SetID, t.Settings); err != nil {
			return err
		}
		v, err := insertVersion(ctx, tx, Version{TargetID: t.ID, Instructions: live.Instructions, Model: live.Model, Effort: live.Effort,
			Origin: "live", Status: "measured", Applied: true})
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE improver_target SET current_version_id = $2 WHERE id = $1`, t.ID, v)
		return err
	})
	if pgCode(err) == "23505" {
		return 0, nil, api.Errf(http.StatusConflict, "conflict", "there is already a target for this")
	}
	if err != nil {
		return 0, nil, err
	}
	return http.StatusCreated, map[string]string{"id": t.ID}, nil
}

// SetInfo is what the page says about a target's questions.
type SetInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Dev  int    `json:"dev"`
	Test int    `json:"test"` // held out
}

// TargetPage is everything the target's page shows.
type TargetPage struct {
	Target
	Name     string    `json:"name"`
	Managed  bool      `json:"managed"`
	Set      SetInfo   `json:"set"`
	Rule     string    `json:"rule"`
	Problem  string    `json:"problem"` // why a round cannot start now
	Versions []Version `json:"versions"`
	Rounds   []Round   `json:"rounds"`
	Open     *Round    `json:"open_round"`
	Judge    string    `json:"judge"` // the judge model a round would use now
	// the eval runs of the versions, with how each answer did: what a round's stages are drawn from
	Runs []evals.RunProgress `json:"runs"`
	// about what the next round needs to reach a verdict, in tokens; 0 when there is nothing to go by
	RoundTokens int64 `json:"round_tokens"`

	BuiltinRecipe string `json:"builtin_recipe"`
}

func (s *Service) getTarget(r *http.Request) (int, any, error) {
	ctx, u := r.Context(), auth.FromContext(r.Context())
	t, err := s.target(ctx, r.PathValue("id"))
	if err != nil {
		return 0, nil, err
	}
	out := TargetPage{Target: t, Name: t.Ref, Rule: RuleText(t.Settings), BuiltinRecipe: builtinRecipe}
	set, err := s.evals.Set(ctx, t.SetID)
	if err != nil {
		return 0, nil, err
	}
	out.Set = setInfo(set)
	// a target whose assistant is gone, or whose settings no longer hold, still shows its history
	if _, managed, err := s.live(ctx, t.Kind, t.Ref); err != nil {
		out.Problem = err.Error()
	} else {
		out.Managed = managed
	}
	_ = s.db.QueryRow(ctx, `SELECT name FROM model WHERE id = $1 AND name <> ''`, t.Ref).Scan(&out.Name)
	if t.Kind == kindCowork {
		out.Name = coworkName
	}
	resolved, err := s.resolve(ctx, u, t)
	if err != nil && out.Problem == "" {
		out.Problem = err.Error()
	}
	out.Judge = resolved.JudgeModel
	if out.Versions, err = s.versionsWhere(ctx, `target_id = $1`, t.ID); err != nil {
		return 0, nil, err
	}
	for i := range out.Versions {
		v := &out.Versions[i]
		if v.Dev, err = s.scores(ctx, v.ID, "dev", t.SetID, t.modelID(), resolved.JudgeModel); err != nil {
			return 0, nil, err
		}
		if v.Test, err = s.scores(ctx, v.ID, "test", t.SetID, t.modelID(), resolved.JudgeModel); err != nil {
			return 0, nil, err
		}
	}
	versionIDs := make([]string, len(out.Versions))
	for i, v := range out.Versions {
		versionIDs[i] = v.ID
	}
	if out.Runs, err = s.evals.VersionRuns(ctx, versionIDs); err != nil {
		return 0, nil, err
	}
	per, err := s.perAnswer(ctx, t.SetID, t.modelID())
	if err != nil {
		return 0, nil, err
	}
	for _, v := range out.Versions {
		if v.ID == t.CurrentID {
			out.RoundTokens = per * int64(roundAnswers(out.Set, v))
		}
	}
	if out.Rounds, err = s.roundsWhere(ctx, `target_id = $1`, t.ID); err != nil {
		return 0, nil, err
	}
	if open, err := s.roundsWhere(ctx, `target_id = $1 AND `+openRound, t.ID); err != nil {
		return 0, nil, err
	} else if len(open) > 0 {
		out.Open = &open[0]
	}
	return http.StatusOK, out, nil
}

func setInfo(set evals.SetRow) SetInfo {
	out := SetInfo{ID: set.ID, Name: set.Name}
	for _, c := range set.Cases {
		switch c.Split {
		case "dev":
			out.Dev++
		case "test":
			out.Test++
		}
	}
	return out
}

func (s *Service) updateTarget(r *http.Request) (int, any, error) {
	ctx, u := r.Context(), auth.FromContext(r.Context())
	t, err := s.target(ctx, r.PathValue("id"))
	if err != nil {
		return 0, nil, err
	}
	var in struct {
		SetID    string   `json:"set_id"`
		Settings Settings `json:"settings"`
	}
	if err := api.Decode(r, &in); err != nil {
		return 0, nil, err
	}
	if _, err := s.evals.Set(ctx, in.SetID); err != nil {
		return 0, nil, err
	}
	live, _, err := s.live(ctx, t.Kind, t.Ref)
	if err != nil {
		return 0, nil, err
	}
	in.Settings.SetID = ""
	if err := s.check(ctx, u, t, in.Settings, live.Model); err != nil {
		return 0, nil, err
	}
	_, err = s.db.Exec(ctx, `UPDATE improver_target SET set_id = $2, settings = $3, updated_at = now() WHERE id = $1`, t.ID, in.SetID, in.Settings)
	return http.StatusOK, done, err
}

func (s *Service) deleteTarget(r *http.Request) (int, any, error) {
	ctx, id := r.Context(), r.PathValue("id")
	tag, err := s.db.Exec(ctx, `DELETE FROM improver_target WHERE id = $1 AND NOT EXISTS
		(SELECT 1 FROM improver_round WHERE target_id = $1 AND `+openRound+`)`, id)
	if err != nil {
		return 0, nil, err
	}
	if tag.RowsAffected() == 0 {
		if _, err := s.target(ctx, id); err != nil {
			return 0, nil, err
		}
		return 0, nil, api.Errf(http.StatusConflict, "round_open", "stop the round first")
	}
	return http.StatusOK, done, nil
}

func (s *Service) startRound(r *http.Request) (int, any, error) {
	ctx, u := r.Context(), auth.FromContext(r.Context())
	t, err := s.target(ctx, r.PathValue("id"))
	if err != nil {
		return 0, nil, err
	}
	set, err := s.evals.Set(ctx, t.SetID)
	if err != nil {
		return 0, nil, err
	}
	if code, msg := unusable(set.Cases); code != "" {
		return 0, nil, api.Errf(http.StatusBadRequest, code, msg)
	}
	if _, _, err := s.live(ctx, t.Kind, t.Ref); err != nil {
		return 0, nil, err
	}
	st, err := s.resolve(ctx, u, t)
	if err != nil {
		return 0, nil, err
	}
	if err := s.notEvaluable(ctx, u, t, engine.AskOptions{}); err != nil {
		return 0, nil, err
	}
	id := ids.New()
	_, err = s.db.Exec(ctx, `INSERT INTO improver_round (id, target_id, settings, recipe, started_by) VALUES ($1, $2, $3, $4, $5)`,
		id, t.ID, st, t.Recipe, u.ID)
	if pgCode(err) == "23505" { // improver_round_one_open
		return 0, nil, api.Errf(http.StatusConflict, "round_open", "a round is already open; only one runs at a time")
	}
	if err != nil {
		return 0, nil, err
	}
	// only now: no other round can be changing versions
	err = s.reconcile(ctx, t, id)
	if err == nil {
		// the current version may be one that is not live (kept for a config file), on another model than the live one
		var cur Version
		if t, err = s.target(ctx, t.ID); err == nil {
			cur, err = s.version(ctx, t.CurrentID)
		}
		if err == nil {
			err = s.checkLocal(ctx, u, t, st, cur.Model)
		}
	}
	if err != nil {
		_ = s.finish(context.WithoutCancel(ctx), id, "failed", err.Error()) // also when the caller gave up
		return 0, nil, err
	}
	round, err := s.round(ctx, id)
	if err != nil {
		return 0, nil, err
	}
	s.resume(id, u)
	return http.StatusCreated, round, nil
}

func (s *Service) stopRound(r *http.Request) (int, any, error) {
	ctx, id := r.Context(), r.PathValue("id")
	if _, err := s.round(ctx, id); err != nil {
		return 0, nil, err
	}
	err := s.finish(ctx, id, "stopped", "")
	if errors.Is(err, errStopped) {
		return 0, nil, api.Errf(http.StatusConflict, "conflict", "this round has already ended")
	}
	s.interrupt(id)
	return http.StatusOK, done, err
}
