// Admin > Evals > Check the judge: a person grades a sample of the answers one judge model graded on one set, without
// seeing the judge's grades, and Kera compares the two. Nothing here is exported, so Admin > Improvement cannot read a
// person's grades; nothing here calls a model.
package evals

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/ids"
)

const (
	checkSize = 40 // answers a check gives the person to grade
	checkMin  = 20 // fewer cannot start, finish or show a kappa
	noteMax   = 1000
)

// strata are the judge's grades, in the order the draw takes turns: the rare ones first. An answer the judge flagged
// for an invented detail is a stratum of its own, whatever its grade.
var strata = []string{"invented", "0", "1", "2"}

func stratumOf(score int, invented bool) string {
	if invented {
		return "invented"
	}
	return strconv.Itoa(score)
}

// pooled is one answer a check can draw.
type pooled struct {
	runID, system, caseID string
	rep                   int
	q, ref                string
	answerable            bool
	score                 int // the judge's
	invented              bool
}

// checkPool is the answers this judge graded on the set as last edited (as Improvement counts runs) that this person
// has not been given in an earlier check. Failed, empty and ungraded answers are left out.
func (s *Store) checkPool(ctx context.Context, setID, judge, graderID string) ([]pooled, error) {
	rows, err := s.db.Query(ctx, `SELECT r.run_id, r.system, r.case_id, r.rep, c->>'q', COALESCE(c->>'ref', ''),
			COALESCE((c->>'answerable')::boolean, true), r.judge_score, COALESCE(r.judge_invented, false)
		FROM eval_result r JOIN eval_run e ON e.id = r.run_id JOIN eval_set s ON s.id = e.set_id
			JOIN LATERAL jsonb_array_elements(s.cases) c ON c->>'id' = r.case_id
		WHERE e.set_id = $1 AND e.judge_model = $2 AND e.judge_model <> '' AND e.status = 'done' AND e.created_at >= s.updated_at
			AND r.judge_score BETWEEN 0 AND 2 AND r.error = '' AND r.answer ~ '\S'
			AND NOT EXISTS (SELECT 1 FROM judge_check_item i JOIN judge_check k ON k.id = i.check_id
				WHERE k.grader_id = $3 AND i.run_id = r.run_id AND i.system = r.system AND i.case_id = r.case_id AND i.rep = r.rep)
		ORDER BY r.run_id, r.system, r.case_id, r.rep`, setID, judge, graderID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (pooled, error) {
		var p pooled
		err := row.Scan(&p.runID, &p.system, &p.caseID, &p.rep, &p.q, &p.ref, &p.answerable, &p.score, &p.invented)
		return p, err
	})
}

// draw picks up to size answers, the strata taking turns: each gets an equal share, and one that runs out leaves its
// turns to the others. The picks are returned shuffled.
// ponytail: within its turn a stratum prefers a question not drawn yet, so the draw inside a stratum is not strictly
// random; a plain random draw per stratum is the upgrade.
func draw(pool []pooled, size int, rnd *rand.Rand) []pooled {
	shuffle := func(p []pooled) { rnd.Shuffle(len(p), func(i, j int) { p[i], p[j] = p[j], p[i] }) }
	pool = slices.Clone(pool)
	shuffle(pool)
	left := map[string][]pooled{}
	for _, p := range pool {
		k := stratumOf(p.score, p.invented)
		left[k] = append(left[k], p)
	}
	var out []pooled
	asked := map[string]bool{}
	for took := true; took; {
		took = false
		for _, k := range strata {
			if len(left[k]) == 0 || len(out) == size {
				continue
			}
			i := max(0, slices.IndexFunc(left[k], func(p pooled) bool { return !asked[p.caseID] }))
			p := left[k][i]
			left[k] = slices.Delete(left[k], i, i+1)
			out, asked[p.caseID], took = append(out, p), true, true
		}
	}
	shuffle(out)
	return out
}

// blindItem is what the grader sees: what the judge saw, and the grader's own grade. No field for the judge's grade
// or note, the model, the run, the version, the split or the question id, on purpose.
type blindItem struct {
	N          int    `json:"n"`
	Q          string `json:"q"`
	Ref        string `json:"ref"`
	Answer     string `json:"answer"`
	Answerable bool   `json:"answerable"`
	Score      *int   `json:"score"`
	Invented   bool   `json:"invented"`
	Note       string `json:"note"`
}

type judgeGrade struct {
	Score    int    `json:"score"`
	Invented bool   `json:"invented"`
	Note     string `json:"note"`
}

// judgedItem is an item of a finished check, with what the judge said.
type judgedItem struct {
	blindItem
	Judge judgeGrade `json:"judge"`
}

const blindCols = `i.n, i.q, i.ref, r.answer, i.answerable, i.score, i.invented, i.note`
const itemsFrom = ` FROM judge_check_item i JOIN eval_result r USING (run_id, system, case_id, rep) WHERE i.check_id = $1 ORDER BY i.n`

func (b *blindItem) dest() []any {
	return []any{&b.N, &b.Q, &b.Ref, &b.Answer, &b.Answerable, &b.Score, &b.Invented, &b.Note}
}

// blindItems reads nothing of the judge's from the database.
func (s *Store) blindItems(ctx context.Context, checkID string) ([]blindItem, error) {
	rows, err := s.db.Query(ctx, `SELECT `+blindCols+itemsFrom, checkID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (blindItem, error) {
		var b blindItem
		err := row.Scan(b.dest()...)
		return b, err
	})
}

// judgedItems is for finished checks only.
func (s *Store) judgedItems(ctx context.Context, checkID string) ([]judgedItem, error) {
	rows, err := s.db.Query(ctx, `SELECT `+blindCols+`, r.judge_score, COALESCE(r.judge_invented, false), r.judge_note`+itemsFrom, checkID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (judgedItem, error) {
		var it judgedItem
		err := row.Scan(append(it.dest(), &it.Judge.Score, &it.Judge.Invented, &it.Judge.Note)...)
		return it, err
	})
}

// checkBrief is one check in a list. The judge model and the numbers are filled in only once it is finished.
type checkBrief struct {
	ID         string      `json:"id"`
	SetID      string      `json:"set_id"`
	SetName    string      `json:"set_name"`
	JudgeModel string      `json:"judge_model,omitempty"`
	Grader     string      `json:"grader"`
	Mine       bool        `json:"mine"`
	Total      int         `json:"total"`
	Graded     int         `json:"graded"`
	Finished   bool        `json:"finished"`
	Stale      bool        `json:"stale"` // the set was edited since
	CreatedAt  int64       `json:"created_at"`
	FinishedAt *int64      `json:"finished_at"`
	Kappa      *float64    `json:"kappa"`
	CI         *[2]float64 `json:"ci"`

	graderID string
	pool     map[string]int
}

// checks lists checks matching where ($1 is the person asking): their open one first, then newest first, 20 at most.
func (s *Store) checks(ctx context.Context, userID, where string, args ...any) ([]checkBrief, error) {
	rows, err := s.db.Query(ctx, `SELECT c.id, c.set_id, s.name, c.judge_model, COALESCE(NULLIF(u.name, ''), u.email), c.grader_id,
			count(i.n), count(i.score), s.updated_at > c.created_at, extract(epoch FROM c.created_at)::bigint,
			extract(epoch FROM c.finished_at)::bigint, c.pool
		FROM judge_check c JOIN eval_set s ON s.id = c.set_id JOIN "user" u ON u.id = c.grader_id
			LEFT JOIN judge_check_item i ON i.check_id = c.id
		WHERE `+where+`
		GROUP BY c.id, s.id, u.id ORDER BY (c.finished_at IS NULL AND c.grader_id = $1) DESC, c.created_at DESC LIMIT 20`,
		append([]any{userID}, args...)...)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (checkBrief, error) {
		var b checkBrief
		var judge string
		err := row.Scan(&b.ID, &b.SetID, &b.SetName, &judge, &b.Grader, &b.graderID, &b.Total, &b.Graded, &b.Stale, &b.CreatedAt, &b.FinishedAt, &b.pool)
		b.Mine, b.Finished = b.graderID == userID, b.FinishedAt != nil
		if b.Finished {
			b.JudgeModel = judge
		}
		return b, err
	})
	if out == nil {
		out = []checkBrief{}
	}
	return out, err
}

func (s *Store) check(ctx context.Context, userID, id string) (checkBrief, error) {
	out, err := s.checks(ctx, userID, `c.id = $2`, id)
	if err != nil {
		return checkBrief{}, err
	}
	if len(out) == 0 {
		return checkBrief{}, notFound("check")
	}
	return out[0], nil
}

// openCheck is the person's unfinished check of a set and judge, "" if none.
func (s *Store) openCheck(ctx context.Context, userID, setID, judge string) (string, error) {
	var id string
	err := s.db.QueryRow(ctx, `SELECT id FROM judge_check WHERE grader_id = $1 AND set_id = $2 AND judge_model = $3 AND finished_at IS NULL`,
		userID, setID, judge).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return id, err
}

func (s *Store) createCheck(ctx context.Context, userID, setID, judge string, pool, picked []pooled) (string, error) {
	counts := map[string]int{}
	for _, p := range pool {
		counts[stratumOf(p.score, p.invented)]++
	}
	id := ids.New()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO judge_check (id, set_id, judge_model, grader_id, pool) VALUES ($1, $2, $3, $4, $5)`,
			id, setID, judge, userID, counts); err != nil {
			return err
		}
		for n, p := range picked {
			if _, err := tx.Exec(ctx, `INSERT INTO judge_check_item (check_id, n, run_id, system, case_id, rep, q, ref, answerable)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, id, n+1, p.runID, p.system, p.caseID, p.rep, p.q, p.ref, p.answerable); err != nil {
				return err
			}
		}
		return nil
	})
	return id, err
}

// checkResult compares the person's grades with the judge's over the graded items.
type checkResult struct {
	N          int         `json:"n"`
	Same       int         `json:"same"`
	Lenient    int         `json:"lenient"` // the judge graded higher
	Harsh      int         `json:"harsh"`   // the judge graded lower
	Kappa      *float64    `json:"kappa"`   // linear-weighted
	CI         *[2]float64 `json:"ci"`
	PlainKappa *float64    `json:"plain_kappa"`
	ByJudge    [3]struct {
		Agree int `json:"agree"`
		N     int `json:"n"`
	} `json:"by_judge"` // index: the judge's grade
	Invented struct {
		Both       int `json:"both"`
		JudgeOnly  int `json:"judge_only"`
		PersonOnly int `json:"person_only"`
		Neither    int `json:"neither"`
	} `json:"invented"`
	Pool          int          `json:"pool"` // answers the sample was drawn from
	Disagreements []judgedItem `json:"disagreements"`
}

// agreement counts the sample as it is, and weights each stratum back to its share of the pool for kappa, so that a
// sample rich in rare grades still describes the judge's grades as they fall.
func agreement(items []judgedItem, pool map[string]int) checkResult {
	out := checkResult{Disagreements: []judgedItem{}}
	by := map[string][]graded{}
	for _, it := range items {
		if it.Score == nil {
			continue
		}
		p, j := *it.Score, it.Judge.Score
		k := stratumOf(j, it.Judge.Invented)
		by[k] = append(by[k], graded{person: p, judge: j})
		out.N++
		out.ByJudge[j].N++
		switch {
		case p == j:
			out.Same++
			out.ByJudge[j].Agree++
		case j > p:
			out.Lenient++
		default:
			out.Harsh++
		}
		switch {
		case it.Invented && it.Judge.Invented:
			out.Invented.Both++
		case it.Judge.Invented:
			out.Invented.JudgeOnly++
		case it.Invented:
			out.Invented.PersonOnly++
		default:
			out.Invented.Neither++
		}
		if p != j || it.Invented != it.Judge.Invented {
			out.Disagreements = append(out.Disagreements, it)
		}
	}
	far := func(it judgedItem) int { return max(*it.Score-it.Judge.Score, it.Judge.Score-*it.Score) }
	slices.SortStableFunc(out.Disagreements, func(a, b judgedItem) int { return far(b) - far(a) })
	var m [3][3]float64
	var groups [][]graded
	for _, k := range strata {
		out.Pool += pool[k]
		g := by[k]
		for i := range g {
			g[i].weight = float64(pool[k]) / float64(len(g))
			m[g[i].person][g[i].judge] += g[i].weight
		}
		if len(g) > 0 {
			groups = append(groups, g)
		}
	}
	if out.N >= checkMin {
		if out.Kappa = kappa(m, true); out.Kappa != nil {
			out.PlainKappa, out.CI = kappa(m, false), kappaCI(groups)
		}
	}
	return out
}

// The handlers. For a check that is not finished, nothing of the judge's leaves the server.

// listChecks answers ?set_id=&judge_model= with the answers a new check could draw from and the checks so far.
func (s *Service) listChecks(w http.ResponseWriter, r *http.Request) {
	ctx, u := r.Context(), auth.FromContext(r.Context())
	setID, judge := r.URL.Query().Get("set_id"), r.URL.Query().Get("judge_model")
	pool, err := s.st.checkPool(ctx, setID, judge, u.ID)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	checks, err := s.st.checks(ctx, u.ID, `c.set_id = $2 AND c.judge_model = $3`, setID, judge)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	for i := range checks {
		if c := &checks[i]; c.Finished {
			items, err := s.st.judgedItems(ctx, c.ID)
			if err != nil {
				api.Fail(w, r, err)
				return
			}
			res := agreement(items, c.pool)
			c.Kappa, c.CI = res.Kappa, res.CI
		}
	}
	api.JSON(w, http.StatusOK, map[string]any{"pool": len(pool), "checks": checks})
}

// startCheck draws a new check, or answers with the one the person has open.
func (s *Service) startCheck(w http.ResponseWriter, r *http.Request) {
	var in struct {
		SetID      string `json:"set_id"`
		JudgeModel string `json:"judge_model"`
	}
	if err := api.Decode(r, &in); err != nil {
		api.Fail(w, r, err)
		return
	}
	ctx, userID := r.Context(), auth.FromContext(r.Context()).ID
	id, status, err := s.openOrDraw(ctx, userID, in.SetID, in.JudgeModel)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	b, err := s.st.check(ctx, userID, id)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, status, b)
}

func (s *Service) openOrDraw(ctx context.Context, userID, setID, judge string) (string, int, error) {
	if strings.TrimSpace(judge) == "" {
		return "", 0, api.FieldErr("judge_model", "bad_check", "pick a judge model")
	}
	if _, err := s.st.getSet(ctx, setID); err != nil {
		return "", 0, err
	}
	if id, err := s.st.openCheck(ctx, userID, setID, judge); err != nil || id != "" {
		return id, http.StatusOK, err
	}
	pool, err := s.st.checkPool(ctx, setID, judge, userID)
	if err != nil {
		return "", 0, err
	}
	if len(pool) < checkMin {
		return "", 0, api.Errf(http.StatusBadRequest, "too_few", fmt.Sprintf("this judge has only %d graded answers on this set as it is now that you have not been given before; a check needs %d", len(pool), checkMin))
	}
	id, err := s.st.createCheck(ctx, userID, setID, judge, pool, draw(pool, checkSize, rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))))
	if isUnique(err) { // started twice at once
		id, err = s.st.openCheck(ctx, userID, setID, judge)
		return id, http.StatusOK, err
	}
	return id, http.StatusCreated, err
}

// getCheck: finished, the result; open, the blind items for its grader and only the brief for anyone else.
func (s *Service) getCheck(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	b, err := s.st.check(ctx, auth.FromContext(ctx).ID, r.PathValue("id"))
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	out := map[string]any{"check": &b}
	switch {
	case b.Finished:
		items, err := s.st.judgedItems(ctx, b.ID)
		if err != nil {
			api.Fail(w, r, err)
			return
		}
		res := agreement(items, b.pool)
		b.Kappa, b.CI = res.Kappa, res.CI
		out["result"] = res
	case b.Mine:
		if out["items"], err = s.st.blindItems(ctx, b.ID); err != nil {
			api.Fail(w, r, err)
			return
		}
	}
	api.JSON(w, http.StatusOK, out)
}

// refused says why a change to a check by userID did nothing; nil when none of the usual reasons.
func (s *Service) refused(ctx context.Context, userID, id string) error {
	b, err := s.st.check(ctx, userID, id)
	switch {
	case err != nil:
		return err
	case !b.Mine:
		return api.Errf(http.StatusForbidden, "not_yours", "only the person grading this check can do that")
	case b.Finished:
		return api.Errf(http.StatusConflict, "finished", "this check is finished: its grades cannot change")
	}
	return nil
}

// gradeItem stores one grade. The answer carries nothing back.
func (s *Service) gradeItem(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Score    *int   `json:"score"`
		Invented bool   `json:"invented"`
		Note     string `json:"note"`
	}
	if err := api.Decode(r, &in); err != nil {
		api.Fail(w, r, err)
		return
	}
	if in.Score == nil || *in.Score < 0 || *in.Score > 2 || utf8.RuneCountInString(in.Note) > noteMax || strings.ContainsRune(in.Note, 0) {
		api.Fail(w, r, api.Errf(http.StatusBadRequest, "bad_grade", "a grade is a score of 0, 1 or 2 and a note of up to 1000 characters"))
		return
	}
	ctx, userID, id := r.Context(), auth.FromContext(r.Context()).ID, r.PathValue("id")
	n, err := strconv.ParseInt(r.PathValue("n"), 10, 32)
	if err != nil {
		api.Fail(w, r, notFound("answer"))
		return
	}
	// FOR SHARE: a grade cannot land after a finish that is committing
	tag, err := s.st.db.Exec(ctx, `UPDATE judge_check_item i SET score = $4, invented = $5, note = $6, graded_at = now()
		FROM (SELECT id FROM judge_check WHERE id = $1 AND grader_id = $3 AND finished_at IS NULL FOR SHARE) c
		WHERE i.check_id = c.id AND i.n = $2`, id, n, userID, *in.Score, in.Invented, in.Note)
	if err == nil && tag.RowsAffected() == 0 {
		if err = s.refused(ctx, userID, id); err == nil {
			err = notFound("answer")
		}
	}
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"ok": true})
}

// finishCheck freezes the grades and answers with the result.
func (s *Service) finishCheck(w http.ResponseWriter, r *http.Request) {
	ctx, userID, id := r.Context(), auth.FromContext(r.Context()).ID, r.PathValue("id")
	tag, err := s.st.db.Exec(ctx, `UPDATE judge_check c SET finished_at = now() WHERE id = $1 AND grader_id = $2 AND finished_at IS NULL
		AND (SELECT count(score) FROM judge_check_item WHERE check_id = c.id) >= $3`, id, userID, checkMin)
	if err == nil && tag.RowsAffected() == 0 {
		if err = s.refused(ctx, userID, id); err == nil {
			var b checkBrief
			if b, err = s.st.check(ctx, userID, id); err == nil {
				err = api.Errf(http.StatusConflict, "too_few_graded", fmt.Sprintf("grade %d more", max(1, checkMin-b.Graded)))
			}
		}
	}
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	s.getCheck(w, r)
}

func (s *Service) deleteCheck(w http.ResponseWriter, r *http.Request) {
	tag, err := s.st.db.Exec(r.Context(), `DELETE FROM judge_check WHERE id = $1`, r.PathValue("id"))
	if err == nil && tag.RowsAffected() == 0 {
		err = notFound("check")
	}
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"ok": true})
}
