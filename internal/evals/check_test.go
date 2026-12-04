package evals

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/cdmx-in/kera/internal/auth"
)

const judgeID = "judge-model-canary"

// checkRaw is an imported run of n questions: 0 and 1 grades are rare, answer 20 is flagged as invented.
func checkRaw(title, judge string, n int, extra ...map[string]any) string {
	var kb []map[string]any
	for i := range n {
		score := 2
		if i < 4 {
			score = 0
		} else if i < 10 {
			score = 1
		}
		kb = append(kb, map[string]any{"i": i, "id": fmt.Sprintf("q%02d", i), "q": fmt.Sprintf("Question %d?", i), "ref": fmt.Sprintf("Reference %d", i),
			"ans": fmt.Sprintf("Answer %d", i), "answerable": i != 3,
			"judge": map[string]any{"score": score, "invented": i == 20, "note": "JUDGE-CANARY"}})
	}
	b, _ := json.Marshal(map[string]any{"meta": map[string]any{"title": title, "judge": judge, "model": "model-canary"}, "kb": append(kb, extra...)})
	return string(b)
}

type checkView struct {
	Check  checkBrief   `json:"check"`
	Items  []blindItem  `json:"items"`
	Result *checkResult `json:"result"`
}

func newCheckRig(t *testing.T) (*rig, RunRow) {
	t.Helper()
	g := newRig(t)
	if _, err := g.s.st.db.Exec(context.Background(), `INSERT INTO "user" (id, name, email, role) VALUES
		('u1', 'Ada', 'ada@example.com', 'admin'), ('u2', 'Grace', 'grace@example.com', 'admin')`); err != nil {
		t.Fatal(err)
	}
	g.u = &auth.User{ID: "u1", Role: "admin"}
	var run RunRow
	g.ok("POST", "/api/v1/evals/runs/import", checkRaw("Support", judgeID, 30), &run)
	return g, run
}

func startBodyFor(setID string) string {
	return `{"set_id":"` + setID + `","judge_model":"` + judgeID + `"}`
}

func listFor(setID string) string {
	return "/api/v1/evals/checks?set_id=" + setID + "&judge_model=" + judgeID
}

// grade gives every item the score pick returns for the question behind it.
func (g *rig) grade(id string, items []blindItem, pick func(question int) int) {
	g.t.Helper()
	for _, it := range items {
		var q int
		if _, err := fmt.Sscanf(it.Q, "Question %d?", &q); err != nil {
			g.t.Fatal(err)
		}
		g.ok("PUT", fmt.Sprintf("/api/v1/evals/checks/%s/items/%d", id, it.N), fmt.Sprintf(`{"score":%d,"invented":false,"note":"mine %d"}`, pick(q), q), nil)
	}
}

func judgeOf(q int) int {
	switch {
	case q < 4:
		return 0
	case q < 10:
		return 1
	}
	return 2
}

func TestCheckIsBlindUntilFinished(t *testing.T) {
	g, run := newCheckRig(t)
	var seen []string // every body the browser gets before finishing
	call := func(method, path, body string, want int) []byte {
		t.Helper()
		code, b := g.do(method, path, body)
		if code != want {
			t.Fatalf("%s %s: %d %s", method, path, code, b)
		}
		seen = append(seen, method+" "+path+" "+string(b))
		return b
	}
	call("GET", listFor(run.SetID), "", 200)
	var brief checkBrief
	if err := json.Unmarshal(call("POST", "/api/v1/evals/checks", startBodyFor(run.SetID), 201), &brief); err != nil || brief.Total != 30 || brief.Graded != 0 {
		t.Fatalf("%v %+v", err, brief)
	}
	one := "/api/v1/evals/checks/" + brief.ID
	var view checkView
	if err := json.Unmarshal(call("GET", one, "", 200), &view); err != nil || len(view.Items) != 30 || view.Result != nil {
		t.Fatalf("%v %+v", err, view)
	}
	// the question and reference are the ones the answer was graded against, and an unanswerable one says so
	for _, it := range view.Items {
		var n int
		fmt.Sscanf(it.Q, "Question %d?", &n)
		if it.Ref != fmt.Sprintf("Reference %d", n) || it.Answer != fmt.Sprintf("Answer %d", n) || it.Answerable != (n != 3) || it.Score != nil {
			t.Fatalf("%+v", it)
		}
	}
	var again checkBrief
	if err := json.Unmarshal(call("POST", "/api/v1/evals/checks", startBodyFor(run.SetID), 200), &again); err != nil || again.ID != brief.ID {
		t.Fatalf("starting again resumes: %v %+v", err, again)
	}
	call("PUT", one+"/items/1", `{"score":2}`, 200)
	call("POST", one+"/finish", "", 409)
	for _, bad := range []string{`{}`, `{"score":3}`, `{"score":-1}`, `{"score":1,"note":"` + strings.Repeat("x", 1001) + `"}`, `{"score":1,"note":"a\u0000"}`} {
		call("PUT", one+"/items/1", bad, 400)
	}
	call("PUT", one+"/items/99", `{"score":1}`, 404)
	call("PUT", one+"/items/x", `{"score":1}`, 404)
	// three disagreements: question 0 by two grades, questions 5 and 15 by one
	g.grade(brief.ID, view.Items, func(q int) int {
		switch q {
		case 0:
			return 2
		case 5:
			return 2
		case 15:
			return 1
		}
		return judgeOf(q)
	})
	call("GET", one, "", 200)
	call("GET", listFor(run.SetID), "", 200)
	for _, b := range seen {
		_, body, _ := strings.Cut(b[strings.Index(b, " ")+1:], " ")
		for _, secret := range []string{"JUDGE-CANARY", "judge", "model-canary", run.ID, "\"result\""} {
			if strings.Contains(body, secret) {
				t.Fatalf("%q reached the browser before finishing: %s", secret, b)
			}
		}
	}

	var done checkView
	g.ok("POST", one+"/finish", "", &done)
	res := done.Result
	// the invented flag the person did not set is a fourth difference
	if res == nil || res.Kappa == nil || res.CI == nil || res.N != 30 || res.Same != 27 || res.Lenient != 1 || res.Harsh != 2 || len(res.Disagreements) != 4 {
		t.Fatalf("%+v", res)
	}
	if res.Invented.JudgeOnly != 1 || res.Invented.Neither != 29 || res.Pool != 30 || done.Check.JudgeModel != judgeID || !done.Check.Finished || len(done.Items) != 0 {
		t.Fatalf("%+v %+v", res, done.Check)
	}
	if d := res.Disagreements[0]; d.Q != "Question 0?" || d.Judge.Note != "JUDGE-CANARY" || d.Note != "mine 0" || *d.Score != 2 || d.Judge.Score != 0 {
		t.Fatalf("the largest disagreement first: %+v", d)
	}
	var list struct{ Checks []checkBrief }
	g.ok("GET", listFor(run.SetID), "", &list)
	if len(list.Checks) != 1 || list.Checks[0].Kappa == nil || *list.Checks[0].Kappa != *res.Kappa || list.Checks[0].Grader != "Ada" {
		t.Fatalf("%+v", list.Checks)
	}
	call("PUT", one+"/items/1", `{"score":0}`, 409)
	call("POST", one+"/finish", "", 409)
}

func TestCheckGraderOnly(t *testing.T) {
	g, run := newCheckRig(t)
	var brief checkBrief
	g.ok("POST", "/api/v1/evals/checks", startBodyFor(run.SetID), &brief)
	one := "/api/v1/evals/checks/" + brief.ID
	g.u = &auth.User{ID: "u2", Role: "admin"}
	code, b := g.do("GET", one, "")
	if code != 200 || strings.Contains(string(b), "items") || strings.Contains(string(b), "Question ") || strings.Contains(string(b), "judge") || !strings.Contains(string(b), `"mine":false`) {
		t.Fatalf("someone else's open check: %d %s", code, b)
	}
	if code, b := g.do("PUT", one+"/items/1", `{"score":1}`); code != http.StatusForbidden {
		t.Fatalf("%d %s", code, b)
	}
	if code, b := g.do("POST", one+"/finish", ""); code != http.StatusForbidden {
		t.Fatalf("%d %s", code, b)
	}
	// their own check is another one
	var own checkBrief
	g.ok("POST", "/api/v1/evals/checks", startBodyFor(run.SetID), &own)
	if own.ID == brief.ID || own.Grader != "Grace" {
		t.Fatalf("%+v", own)
	}
	// any admin can delete a check
	g.ok("DELETE", one, "", nil)
	for _, c := range [][2]string{{"GET", one}, {"DELETE", one}, {"PUT", one + "/items/1"}, {"POST", one + "/finish"}} {
		if code, b := g.do(c[0], c[1], `{"score":1}`); code != http.StatusNotFound {
			t.Errorf("%s %s: %d %s", c[0], c[1], code, b)
		}
	}
}

func TestCheckPoolRules(t *testing.T) {
	g, run := newCheckRig(t)
	ctx := context.Background()
	count := func() int {
		t.Helper()
		pool, err := g.s.st.checkPool(ctx, run.SetID, judgeID, g.u.ID)
		if err != nil {
			t.Fatal(err)
		}
		return len(pool)
	}
	// on the same set: another judge, then a run of this judge with answers that cannot be drawn
	var other, holes RunRow
	g.ok("POST", "/api/v1/evals/runs/import", checkRaw("Support", "other-judge", 30), &other)
	g.ok("POST", "/api/v1/evals/runs/import", checkRaw("Support", judgeID, 0,
		map[string]any{"id": "q00", "q": "Question 0?", "ans": "x", "error": "boom", "judge": map[string]any{"score": 0}},
		map[string]any{"id": "q01", "q": "Question 1?", "ans": " \n\t", "judge": map[string]any{"score": 0}},
		map[string]any{"id": "q02", "q": "Question 2?", "ans": "x", "judge": map[string]any{"score": nil}},
		map[string]any{"id": "q03", "q": "Question 3?", "ans": "x", "judge": map[string]any{"score": 7}}), &holes)
	if _, err := g.s.st.db.Exec(ctx, `UPDATE eval_result SET error = 'boom' WHERE run_id = $1 AND case_id = 'q00'`, holes.ID); err != nil {
		t.Fatal(err)
	}
	if other.SetID != run.SetID || holes.SetID != run.SetID || count() != 30 {
		t.Fatalf("pool %d", count())
	}
	if code, b := g.do("POST", "/api/v1/evals/checks", `{"set_id":"`+run.SetID+`","judge_model":""}`); code != 400 {
		t.Fatalf("%d %s", code, b)
	}
	if code, b := g.do("POST", "/api/v1/evals/checks", startBodyFor("missing")); code != 404 {
		t.Fatalf("%d %s", code, b)
	}

	var first checkBrief
	g.ok("POST", "/api/v1/evals/checks", startBodyFor(run.SetID), &first)
	if count() != 0 {
		t.Fatalf("answers already given are not offered again: %d", count())
	}
	var view checkView
	g.ok("GET", "/api/v1/evals/checks/"+first.ID, "", &view)
	g.grade(first.ID, view.Items, judgeOf)
	g.ok("POST", "/api/v1/evals/checks/"+first.ID+"/finish", "", nil)
	if code, b := g.do("POST", "/api/v1/evals/checks", startBodyFor(run.SetID)); code != 400 || !strings.Contains(string(b), "too_few") {
		t.Fatalf("%d %s", code, b)
	}
	// a second run brings new answers
	var more RunRow
	g.ok("POST", "/api/v1/evals/runs/import", checkRaw("Support", judgeID, 25), &more)
	if more.SetID != run.SetID || count() != 25 {
		t.Fatalf("%d", count())
	}

	// deleting a run removes its items, and the number goes when too few are left
	g.ok("DELETE", "/api/v1/evals/runs/"+run.ID, "", nil)
	g.ok("GET", "/api/v1/evals/checks/"+first.ID, "", &view)
	if view.Check.Total != 0 || view.Result.N != 0 || view.Result.Kappa != nil {
		t.Fatalf("%+v %+v", view.Check, view.Result)
	}

	// editing the set marks checks stale, empties the pool and leaves an open check showing what the judge saw
	var open checkBrief
	g.ok("POST", "/api/v1/evals/checks", startBodyFor(run.SetID), &open)
	if open.Total != 25 || open.Stale {
		t.Fatalf("%+v", open)
	}
	g.ok("PUT", "/api/v1/evals/sets/"+run.SetID, `{"title":"Support","cases":[{"id":"q00","q":"Rewritten?","ref":"New","facts":[["x"]]}]}`, nil)
	g.u = &auth.User{ID: "u2", Role: "admin"}
	if count() != 0 {
		t.Fatalf("pool after an edit: %d", count())
	}
	g.u = &auth.User{ID: "u1", Role: "admin"}
	g.ok("GET", "/api/v1/evals/checks/"+open.ID, "", &view)
	if !view.Check.Stale || len(view.Items) != 25 || !strings.HasPrefix(view.Items[0].Ref, "Reference ") {
		t.Fatalf("%+v", view.Check)
	}
}

// A person's grades change nothing about the run: no row, summary or export.
func TestGradesDoNotTouchRows(t *testing.T) {
	g, run := newCheckRig(t)
	snapshot := func() string {
		_, a := g.do("GET", "/api/v1/evals/runs/"+run.ID, "")
		_, b := g.do("GET", "/api/v1/evals/runs/"+run.ID+"/export", "")
		rows, err := g.s.Rows(context.Background(), run.ID)
		if err != nil {
			t.Fatal(err)
		}
		c, _ := json.Marshal(rows)
		return string(a) + string(b) + string(c)
	}
	before := snapshot()
	var brief checkBrief
	g.ok("POST", "/api/v1/evals/checks", startBodyFor(run.SetID), &brief)
	var view checkView
	g.ok("GET", "/api/v1/evals/checks/"+brief.ID, "", &view)
	g.grade(brief.ID, view.Items, func(int) int { return 0 })
	g.ok("POST", "/api/v1/evals/checks/"+brief.ID+"/finish", "", nil)
	if after := snapshot(); after != before || strings.Contains(after, "mine ") {
		t.Fatal("grading changed what the run reports")
	}
}
