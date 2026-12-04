package distill

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// A question that cannot be answered can be dropped in review: the resume then asks nothing and the job reaches review.
func TestDroppedRowIsNotAskedAndJobReachesReview(t *testing.T) {
	g := newRig(t)
	g.fm.fail["bravo question"] = errors.New("provider said no")
	j := g.job(`{"name":"j","teacher_model":"local","settings":{"parallel":1},"source":{"kind":"paste","text":"alpha question\nbravo question\ncharlie question"}}`)
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/start", "", nil)
	j = g.wait(j.ID, "review", "failed")
	if j.Status != "failed" {
		t.Fatalf("%+v", j)
	}
	b := g.examples(j.ID, "")[1]
	g.ok("PATCH", "/api/v1/distill/examples/"+b.ID, `{"status":"dropped"}`, nil)
	g.fm.mu.Lock()
	g.fm.asked = nil
	g.fm.mu.Unlock()
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/start", "", nil)
	j = g.wait(j.ID, "review", "failed")
	if j.Status != "review" || j.Done != 2 || j.Error != "" || g.fm.askedCount() != 0 || j.Counts.Dropped != 1 {
		t.Fatalf("%+v asked %d", j, g.fm.askedCount())
	}
	// the review feed: answered rows only, total counts the filtered rows
	var out struct {
		Items []Example `json:"items"`
		Total int       `json:"total"`
	}
	g.ok("GET", "/api/v1/distill/jobs/"+j.ID+"/examples?answered=1&offset=1&limit=8", "", &out)
	if out.Total != 2 || len(out.Items) != 1 || out.Items[0].Question != "charlie question" {
		t.Fatalf("%+v", out)
	}

	// review clicks are traceable to their job and carry no text: an edit that changes the answer, then one that does not
	var ex Example
	g.ok("PATCH", "/api/v1/distill/examples/"+out.Items[0].ID, `{"answer":"my edited secret answer"}`, &ex)
	g.ok("PATCH", "/api/v1/distill/examples/"+out.Items[0].ID, `{"answer":"my edited secret answer","status":"kept"}`, &ex)
	rows, err := g.pool.Query(context.Background(), `SELECT to_jsonb(a)::text, meta->>'job', meta->>'answer_edited' FROM audit_event a WHERE action = 'distill.review' ORDER BY at`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var edited []string
	for rows.Next() {
		var row, job, ed string
		if err := rows.Scan(&row, &job, &ed); err != nil {
			t.Fatal(err)
		}
		if job != j.ID {
			t.Errorf("review event without its job: %s", row)
		}
		for _, text := range []string{"alpha question", "bravo question", "charlie question", "my edited secret answer", "A: alpha"} {
			if strings.Contains(row, text) {
				t.Errorf("audit row carries %q: %s", text, row)
			}
		}
		edited = append(edited, ed)
	}
	// the drop changed no answer, the first edit did, the second repeated it
	if strings.Join(edited, ",") != "false,true,false" {
		t.Fatalf("answer_edited %v", edited)
	}
}

// With nothing left to ask, a job that stopped at its limit starts without a higher one and goes to review.
func TestStartNeedsNoLimitWhenNothingIsLeftToAsk(t *testing.T) {
	g := newRig(t)
	j := g.job(paste("j", "a", "b"))
	g.sql(`UPDATE distill_example SET answer = 'paid' WHERE job_id = $1 AND position = 0`, j.ID)
	g.sql(`UPDATE distill_example SET status = 'dropped' WHERE job_id = $1 AND position = 1`, j.ID)
	g.sql(`UPDATE distill_job SET status = 'failed', tokens = 50000 WHERE id = $1`, j.ID)
	g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/start", "", nil)
	if j = g.wait(j.ID, "review", "failed"); j.Status != "review" || g.fm.askedCount() != 0 {
		t.Fatalf("%+v", j)
	}
}

// A graceful shutdown ends a running job as failed with the restart message, answers kept; it is not "cancelled".
func TestShutdownFailsRunningJob(t *testing.T) {
	g := newRig(t)
	g.fm.block = make(chan struct{})
	ctx, stop := context.WithCancel(context.Background())
	s, err := New(ctx, g.pool, func() (Models, error) { return g.fm, nil })
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	s.routes(mux, func(h http.Handler) http.Handler { return h })
	do := func(method, path, body string) {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, path, strings.NewReader(body)).WithContext(g.ctx()))
		if w.Code/100 != 2 {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body)
		}
	}
	j := g.job(paste("j", "a", "b"))
	do("POST", "/api/v1/distill/jobs/"+j.ID+"/start", "")
	for end := time.Now().Add(5 * time.Second); g.fm.askedCount() == 0 && time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
	}
	stop()
	j = g.wait(j.ID, "failed", "cancelled")
	if j.Status != "failed" || !strings.Contains(j.Error, "restarted") {
		t.Fatalf("%+v", j)
	}
}

// A job started again the moment it ended keeps its user: it must not stay queued.
func TestResumeRightAfterFailureIsNotStuck(t *testing.T) {
	g := newRig(t)
	for i := range 15 {
		g.fm.mu.Lock()
		g.fm.fail["b"] = errors.New("provider said no")
		g.fm.mu.Unlock()
		j := g.job(paste("j", "a", "b"))
		g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/start", "", nil)
		g.wait(j.ID, "failed")
		g.fm.mu.Lock()
		delete(g.fm.fail, "b")
		g.fm.mu.Unlock()
		g.ok("POST", "/api/v1/distill/jobs/"+j.ID+"/start", "", nil) // straight away
		if got := g.wait(j.ID, "review", "failed"); got.Status != "review" {
			t.Fatalf("round %d: %+v", i, got)
		}
		g.ok("DELETE", "/api/v1/distill/jobs/"+j.ID, "", nil)
	}
}

func TestNewSaysTheMinimumSpendLimit(t *testing.T) {
	g := newRig(t)
	var n struct {
		MinSpendLimit int `json:"min_spend_limit"`
	}
	g.ok("GET", "/api/v1/distill/new", "", &n)
	if n.MinSpendLimit != 10000 {
		t.Fatalf("%+v", n)
	}
}

// The export says how many kept questions it left out because they are held out now, so the page can tell the admin.
func TestExportSaysHowManyWereLeftOut(t *testing.T) {
	g := newRig(t)
	j := g.job(`{"name":"j","source":{"kind":"import","jsonl":"{\"question\":\"Fine?\",\"answer\":\"a\"}\n{\"question\":\"Later held out?\",\"answer\":\"b\"}"}}`)
	for _, e := range g.examples(j.ID, "") {
		g.ok("PATCH", "/api/v1/distill/examples/"+e.ID, `{"status":"kept"}`, nil)
	}
	export := func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		g.mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/v1/distill/jobs/"+j.ID+"/export", nil).WithContext(g.ctx()))
		return w
	}
	if w := export(); w.Header().Get("X-Distill-Blocked") != "0" || strings.Count(w.Body.String(), "\n") != 2 {
		t.Fatalf("%q %s", w.Header().Get("X-Distill-Blocked"), w.Body)
	}
	g.set("late", [3]string{"Later held out?", "", "test"}, [3]string{"x?", "", "dev"})
	if w := export(); w.Header().Get("X-Distill-Blocked") != "1" || strings.Count(w.Body.String(), "\n") != 1 {
		t.Fatalf("%q %s", w.Header().Get("X-Distill-Blocked"), w.Body)
	}
}
