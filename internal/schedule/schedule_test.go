package schedule

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cdmx-in/kera/internal/app"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/chats"
	"github.com/cdmx-in/kera/internal/engine"
	"github.com/cdmx-in/kera/internal/files"
	"github.com/cdmx-in/kera/internal/models"
	"github.com/cdmx-in/kera/internal/retrieval"
	"github.com/cdmx-in/kera/internal/secret"
	"github.com/cdmx-in/kera/internal/settings"
	"github.com/cdmx-in/kera/internal/testdb"
	"github.com/cdmx-in/kera/internal/tools"
)

func at(t *testing.T, zone, layout, s string) time.Time {
	t.Helper()
	loc, err := time.LoadLocation(zone)
	if err != nil {
		t.Fatal(err)
	}
	v, err := time.ParseInLocation(layout, s, loc)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestNext(t *testing.T) {
	const L = "2006-01-02 15:04"
	for _, c := range []struct {
		name, zone, after, freq, want string
		minute, weekday               int
	}{
		{"daily later today", "Asia/Kolkata", "2026-11-23 01:00", "daily", "2026-11-23 02:30", 150, 0},
		{"daily tomorrow", "Asia/Kolkata", "2026-11-23 03:00", "daily", "2026-11-24 02:30", 150, 0},
		{"exact slot moves on", "UTC", "2026-11-23 02:30", "daily", "2026-11-24 02:30", 150, 0},
		{"weekdays skip the weekend", "UTC", "2026-11-27 20:00", "weekdays", "2026-11-30 09:00", 540, 0}, // Fri -> Mon
		{"weekly this week", "UTC", "2026-11-23 10:00", "weekly", "2026-11-25 09:00", 540, 3},            // Mon -> Wed
		{"weekly next week", "UTC", "2026-11-25 09:00", "weekly", "2026-12-02 09:00", 540, 3},
		{"hourly in a +5:30 zone", "Asia/Kolkata", "2026-11-23 10:20", "hourly", "2026-11-23 10:45", 45, 0},
		{"hourly rolls the hour", "Asia/Kolkata", "2026-11-23 10:50", "hourly", "2026-11-23 11:45", 45, 0},
		// daylight saving: New York springs forward on 2027-03-14 and falls back on 2026-11-01
		{"daily across spring forward", "America/New_York", "2027-03-13 10:00", "daily", "2027-03-14 09:00", 540, 0},
		{"daily across fall back", "America/New_York", "2026-10-31 10:00", "daily", "2026-11-01 09:00", 540, 0},
	} {
		t.Run(c.name, func(t *testing.T) {
			loc, _ := time.LoadLocation(c.zone)
			got := next(at(t, c.zone, L, c.after), c.freq, c.minute, c.weekday, loc)
			if want := at(t, c.zone, L, c.want); !got.Equal(want) {
				t.Fatalf("got %s, want %s", got.In(loc).Format(L), c.want)
			}
		})
	}
}

// fixture is a real engine on a fake model plus a scheduler over it.
type fixture struct {
	s       *scheduler
	pool    *pgxpool.Pool
	unblock chan struct{}
}

// fakeModel answers "hello"; a prompt containing "block" holds the answer until the test ends.
func fakeModel(t *testing.T, unblock chan struct{}) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/models") {
			fmt.Fprint(w, `{"data":[{"id":"m1"},{"id":"m2"}]}`)
			return
		}
		if r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content any    `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "text/event-stream")
		fl := w.(http.Flusher)
		last := fmt.Sprint(body.Messages[len(body.Messages)-1].Content)
		sys := fmt.Sprint(body.Messages[0].Content)
		if strings.Contains(last, "block") {
			select {
			case <-unblock:
			case <-r.Context().Done():
				return
			}
		}
		reply := "hello"
		if strings.Contains(last, "echo system") { // which run notes the system prompt carries (not the text: it would echo "block")
			reply = fmt.Sprintf("test=%v unattended=%v", strings.Contains(sys, "This is a test run: you can only read"), strings.Contains(sys, "This run is unattended"))
		}
		if strings.Contains(sys, "Reply with JSON") {
			reply = `{"title":"t","tags":[],"follow_ups":[],"queries":[]}`
		}
		b, _ := json.Marshal(map[string]string{"content": reply})
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":%s}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", b)
		fl.Flush()
	}))
	t.Cleanup(srv.Close)
	return srv
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	pool := testdb.New(t)
	ctx := context.Background()
	keys, err := secret.Derive(strings.Repeat("k", 32))
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{pool: pool, unblock: make(chan struct{})}
	srv := fakeModel(t, f.unblock)
	for _, q := range []string{
		`INSERT INTO "user" (id, name, email, role) VALUES ('u1', 'Ada', 'ada@example.com', 'admin')`,
		`INSERT INTO "user" (id, name, email, role) VALUES ('u2', 'Bob', 'bob@example.com', 'user')`,
		`INSERT INTO connection (id, kind, base_url) VALUES ('fake', 'openai', '` + srv.URL + `')`,
	} {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	st := settings.New(pool)
	e := engine.New(pool, keys, st, models.New(pool, keys, st, ""), files.New(pool, st, t.TempDir()), &chats.Store{DB: pool}, "http://kera.test")
	a := &app.App{DB: pool, Keys: keys, Settings: st, Auth: auth.New(pool, keys, st, false)}
	f.s = &scheduler{a: a, e: e, chats: &chats.Store{DB: pool}, starting: map[string]bool{}}
	t.Cleanup(func() { close(f.unblock); e.Wait() }) // runs first, before the fake model goes away
	return f
}

// task inserts a due task for user and returns its id.
func (f *fixture) task(t *testing.T, id, user, prompt string) {
	t.Helper()
	if _, err := f.pool.Exec(context.Background(), `INSERT INTO scheduled_task (id, user_id, title, prompt, model_id, frequency, at_minute,
		timezone, next_run_at) VALUES ($1, $2, 'Nightly', $3, 'm1', 'daily', 120, 'UTC', now() - interval '1 minute')`, id, user, prompt); err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) count(t *testing.T, q string, args ...any) int {
	t.Helper()
	var n int
	if err := f.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func (f *fixture) allowSchedule(t *testing.T) {
	t.Helper()
	if err := f.s.a.Settings.Set(context.Background(), "user.permissions",
		json.RawMessage(`{"features":{"cowork":true,"cowork_schedule":true}}`), false); err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) settle(t *testing.T) {
	t.Helper()
	for deadline := time.Now().Add(30 * time.Second); ; {
		if f.count(t, `SELECT count(*) FROM run`) == 0 { // the row goes in the transaction that stores the outcome
			f.s.e.Wait()
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("runs did not finish")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestDueTaskRunsOnceAndAdvances(t *testing.T) {
	f := newFixture(t)
	f.task(t, "t1", "u1", "do the thing")
	now := time.Now()
	f.s.tick(context.Background(), now)
	f.settle(t)
	f.s.tick(context.Background(), now.Add(time.Second)) // the slot is claimed: nothing more starts
	f.settle(t)
	if n := f.count(t, `SELECT count(*) FROM chat WHERE user_id = 'u1' AND mode = 'cowork' AND meta->>'scheduled_task' = 't1'`); n != 1 {
		t.Fatalf("%d task chats, want 1", n)
	}
	tasks, err := f.s.get(context.Background(), "t1", "u1")
	if err != nil {
		t.Fatal(err)
	}
	if !tasks.next.After(now) || tasks.LastChatID == nil || tasks.LastError != "" || tasks.LastStatus != "done" {
		t.Fatalf("task %+v", tasks)
	}
	if !strings.HasPrefix(f.title(t, *tasks.LastChatID), "Nightly · ") {
		t.Fatalf("title %q", f.title(t, *tasks.LastChatID))
	}
}

// A run is shared only when the task asks for it, once it has finished, only if its owner may share, and never
// again after the owner unshared it by hand.
func TestShareRunsSharesFinishedRunsOnlyOnRequest(t *testing.T) {
	f, ctx := newFixture(t), context.Background()
	f.task(t, "plain", "u1", "do the thing")
	f.task(t, "shared", "u1", "do the thing")
	if _, err := f.pool.Exec(ctx, `UPDATE scheduled_task SET share_runs = true WHERE id = 'shared'`); err != nil {
		t.Fatal(err)
	}
	f.s.tick(ctx, time.Now())
	f.settle(t)
	f.s.tick(ctx, time.Now().Add(time.Second)) // the sweep runs at the start of every tick
	if n := f.count(t, `SELECT count(*) FROM shared_chat`); n != 1 {
		t.Fatalf("%d shared chats, want 1 (only the task that asked)", n)
	}
	got, err := f.s.get(ctx, "shared", "u1")
	if err != nil || got.LastShareID == nil || !got.ShareRuns {
		t.Fatalf("shared task: %+v %v", got, err)
	}
	if p, _ := f.s.get(ctx, "plain", "u1"); p.LastShareID != nil || p.ShareRuns {
		t.Fatalf("plain task was shared: %+v", p)
	}
	if n := f.count(t, `SELECT count(*) FROM shared_chat WHERE share_id = $1 AND user_id = 'u1'`, *got.LastShareID); n != 1 {
		t.Fatal("the task's share id has no snapshot")
	}
	if n := f.count(t, `SELECT count(*) FROM audit_event WHERE action = 'chat.share' AND actor_kind = 'service' AND actor_id = 'u1'
		AND meta->>'scheduled_task' = 'shared'`); n != 1 {
		t.Fatalf("%d audit events for the automatic share, want 1", n)
	}
	// the owner unshares by hand: the next sweep leaves it alone
	for _, q := range []string{`DELETE FROM shared_chat`, `UPDATE chat SET share_id = NULL`} {
		if _, err := f.pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	f.s.shareFinished(ctx)
	if n := f.count(t, `SELECT count(*) FROM shared_chat`); n != 0 {
		t.Fatalf("an unshared run was shared again (%d)", n)
	}
}

func TestShareRunsNeedsTheOwnersSharePermissionAndAFinishedRun(t *testing.T) {
	f, ctx := newFixture(t), context.Background()
	f.task(t, "t", "u1", "do the thing")
	f.s.tick(ctx, time.Now())
	f.settle(t)
	// hand the finished run to a user who may not share, and ask for sharing
	for _, q := range []string{`UPDATE scheduled_task SET share_runs = true, user_id = 'u2' WHERE id = 't'`, `UPDATE chat SET user_id = 'u2'`} {
		if _, err := f.pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.s.a.Settings.Set(ctx, "user.permissions", json.RawMessage(`{"chat":{"share":false}}`), false); err != nil {
		t.Fatal(err)
	}
	f.s.shareFinished(ctx)
	if n := f.count(t, `SELECT count(*) FROM shared_chat`); n != 0 {
		t.Fatalf("shared although the owner may not share (%d)", n)
	}
	if err := f.s.a.Settings.Set(ctx, "user.permissions", json.RawMessage(`{"chat":{"share":true}}`), false); err != nil {
		t.Fatal(err)
	}
	// a run still streaming is not shared
	if _, err := f.pool.Exec(ctx, `UPDATE message SET status = 'streaming' WHERE role = 'assistant'`); err != nil {
		t.Fatal(err)
	}
	f.s.shareFinished(ctx)
	if n := f.count(t, `SELECT count(*) FROM shared_chat`); n != 0 {
		t.Fatalf("a running run was shared (%d)", n)
	}
	if _, err := f.pool.Exec(ctx, `UPDATE message SET status = 'done' WHERE role = 'assistant'`); err != nil {
		t.Fatal(err)
	}
	f.s.shareFinished(ctx)
	if n := f.count(t, `SELECT count(*) FROM shared_chat WHERE user_id = 'u2'`); n != 1 {
		t.Fatalf("%d shared chats once finished and allowed, want 1", n)
	}
}

func (f *fixture) title(t *testing.T, chatID string) string {
	t.Helper()
	var s string
	if err := f.pool.QueryRow(context.Background(), `SELECT title FROM chat WHERE id = $1`, chatID).Scan(&s); err != nil {
		t.Fatal(err)
	}
	return s
}

// A run that cannot start is recorded on the task, leaves no empty chat, and the
// task still moves to its next slot (no retry storm).
func TestFailedStartIsRecordedWithoutAChat(t *testing.T) {
	f := newFixture(t)
	f.task(t, "denied", "u2", "x") // u2 may not schedule
	f.allowSchedule(t)
	f.task(t, "nomodel", "u2", "x") // may schedule now, but holds no grant on the assistant
	if _, err := f.pool.Exec(context.Background(), `UPDATE "user" SET disabled_at = now() WHERE id = 'u2'`); err != nil {
		t.Fatal(err)
	}
	f.task(t, "disabled", "u1", "x")
	if _, err := f.pool.Exec(context.Background(), `UPDATE scheduled_task SET user_id = 'u2' WHERE id = 'disabled'`); err != nil {
		t.Fatal(err)
	}
	f.s.tick(context.Background(), time.Now())
	f.settle(t)
	if n := f.count(t, `SELECT count(*) FROM chat`); n != 0 {
		t.Fatalf("%d chats left behind", n)
	}
	if n := f.count(t, `SELECT count(*) FROM scheduled_task WHERE last_error <> '' AND next_run_at > now()`); n != 3 {
		t.Fatalf("%d tasks recorded a failure and moved on, want 3", n)
	}
	// a re-enabled owner without the model: the engine's reason is what the task shows
	if _, err := f.pool.Exec(context.Background(), `UPDATE "user" SET disabled_at = NULL WHERE id = 'u2'`); err != nil {
		t.Fatal(err)
	}
	f.task(t, "nogrant", "u2", "x")
	f.s.tick(context.Background(), time.Now())
	f.settle(t)
	got, err := f.s.get(context.Background(), "nogrant", "u2")
	if err != nil || got.LastError == "" || got.LastChatID != nil {
		t.Fatalf("nogrant: %+v %v", got, err)
	}
}

func TestConcurrencyCapStartsOneAndKeepsTheRestDue(t *testing.T) {
	f := newFixture(t)
	if err := f.s.a.Settings.Set(context.Background(), "cowork.schedule.max_concurrent", 1, false); err != nil {
		t.Fatal(err)
	}
	f.task(t, "a", "u1", "block")
	f.task(t, "b", "u1", "block")
	f.s.tick(context.Background(), time.Now())
	if n := f.count(t, `SELECT count(*) FROM chat WHERE mode = 'cowork'`); n != 1 {
		t.Fatalf("%d runs started, want 1", n)
	}
	if n := f.count(t, `SELECT count(*) FROM scheduled_task WHERE next_run_at <= now()`); n != 1 {
		t.Fatalf("%d tasks still due, want the one that did not start", n)
	}
	f.s.tick(context.Background(), time.Now()) // the first is still running: nothing more
	if n := f.count(t, `SELECT count(*) FROM chat WHERE mode = 'cowork'`); n != 1 {
		t.Fatalf("%d runs after a second tick, want 1", n)
	}
}

func TestRunningTaskSkipsItsNextSlot(t *testing.T) {
	f := newFixture(t)
	f.task(t, "a", "u1", "block")
	f.s.tick(context.Background(), time.Now())
	if _, err := f.pool.Exec(context.Background(), `UPDATE scheduled_task SET next_run_at = now() - interval '1 minute'`); err != nil {
		t.Fatal(err)
	}
	f.s.tick(context.Background(), time.Now())
	if n := f.count(t, `SELECT count(*) FROM chat WHERE mode = 'cowork'`); n != 1 {
		t.Fatalf("%d runs, want 1: a task never overlaps itself", n)
	}
	if n := f.count(t, `SELECT count(*) FROM scheduled_task WHERE next_run_at > now()`); n != 1 {
		t.Fatal("the skipped slot was not moved on")
	}
}

// What is going is read from the run rows, so a run that a restart left queued still counts, also for a scheduler
// that never started it (the restarted process, or a second instance).
func TestRunsLeftByARestartStillCount(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	f.task(t, "a", "u1", "block")
	f.s.tick(ctx, time.Now())
	f.s.e.Shutdown(10 * time.Second) // a deploy: the model call is cut and the run is left for the next start
	if n := f.count(t, `SELECT count(*) FROM run WHERE state = 'queued' AND origin = 'schedule:a'`); n != 1 {
		t.Fatalf("%d queued runs of the task, want 1", n)
	}
	after := &scheduler{a: f.s.a, e: f.s.e, chats: f.s.chats, starting: map[string]bool{}}
	if err := after.reserve(ctx, "schedule:a"); !errors.Is(err, errRunning) {
		t.Fatalf("the task's own run: %v", err)
	}
	if err := f.s.a.Settings.Set(ctx, "cowork.schedule.max_concurrent", 1, false); err != nil {
		t.Fatal(err)
	}
	if err := after.reserve(ctx, "schedule:b"); !errors.Is(err, errCapacity) {
		t.Fatalf("another task: %v", err)
	}
	if _, err := f.pool.Exec(ctx, `DELETE FROM run`); err != nil {
		t.Fatal(err)
	}
	if err := after.reserve(ctx, "schedule:b"); err != nil {
		t.Fatalf("after the run ended: %v", err)
	}
	if err := after.reserve(ctx, "test:u1"); !errors.Is(err, errCapacity) {
		t.Fatalf("a run that is still starting counts: %v", err)
	}
}

func (f *fixture) call(t *testing.T, h http.HandlerFunc, u *auth.User, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, path, bytes.NewBufferString(body))
	r = r.WithContext(auth.WithUser(r.Context(), u))
	r.SetPathValue("id", strings.TrimSuffix(strings.TrimPrefix(path, "/api/v1/cowork/schedules/"), "/run"))
	w := httptest.NewRecorder()
	h(w, r)
	return w
}

func TestAPIValidationCapAndNotes(t *testing.T) {
	f := newFixture(t)
	ada := &auth.User{ID: "u1", Role: "admin"}
	good := `{"title":"Sheet","prompt":"update it","model_id":"m1","frequency":"daily","at_minute":120,"timezone":"Asia/Kolkata","tool_ids":["builtin:code","nope"]}`
	for name, body := range map[string]string{
		"no title":      `{"prompt":"x","model_id":"m1","frequency":"daily","timezone":"UTC"}`,
		"bad frequency": `{"title":"t","prompt":"x","model_id":"m1","frequency":"yearly","timezone":"UTC"}`,
		"bad zone":      `{"title":"t","prompt":"x","model_id":"m1","frequency":"daily","timezone":"Mars/Base"}`,
		"local zone":    `{"title":"t","prompt":"x","model_id":"m1","frequency":"daily","timezone":"Local"}`,
		"hour minute":   `{"title":"t","prompt":"x","model_id":"m1","frequency":"hourly","at_minute":90,"timezone":"UTC"}`,
		"no such model": `{"title":"t","prompt":"x","model_id":"zzz","frequency":"daily","timezone":"UTC"}`,
		"bad features":  `{"title":"t","prompt":"x","model_id":"m1","frequency":"daily","timezone":"UTC","features":[1]}`,
	} {
		if w := f.call(t, f.s.create, ada, "POST", "/api/v1/cowork/schedules", body); w.Code < 400 {
			t.Errorf("%s: accepted (%d) %s", name, w.Code, w.Body)
		}
	}
	w := f.call(t, f.s.create, ada, "POST", "/api/v1/cowork/schedules", good)
	if w.Code != 200 {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	var made Task
	_ = json.Unmarshal(w.Body.Bytes(), &made)
	if len(made.ToolIDs) != 0 || made.Features != nil && string(made.Features) != "null" || made.NextRunAt <= time.Now().Unix() {
		t.Fatalf("created %+v (unusable tools must be dropped, features null, next run in the future)", made)
	}

	// notes survive an edit but not a change of assistant
	if _, err := f.pool.Exec(context.Background(), `UPDATE scheduled_task SET notes = 'row 12 was last' WHERE id = $1`, made.ID); err != nil {
		t.Fatal(err)
	}
	if w := f.call(t, f.s.update, ada, "PUT", "/api/v1/cowork/schedules/"+made.ID, `{"title":"Sheet 2"}`); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if n := f.count(t, `SELECT count(*) FROM scheduled_task WHERE notes = 'row 12 was last'`); n != 1 {
		t.Fatal("notes lost by an unrelated edit")
	}
	if w := f.call(t, f.s.update, ada, "PUT", "/api/v1/cowork/schedules/"+made.ID, `{"model_id":"m2"}`); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if n := f.count(t, `SELECT count(*) FROM scheduled_task WHERE notes = ''`); n != 1 {
		t.Fatal("notes kept across a change of assistant")
	}
	// the wizard sends the saved notes back with every edit: unchanged notes still go with the old assistant, edited ones stay
	for _, c := range []struct{ body, want string }{
		{`{"model_id":"m1","notes":"row 12 was last"}`, ""},
		{`{"model_id":"m2","notes":"row 12 was last"}`, ""},
		{`{"model_id":"m1","notes":"typed by the owner"}`, "typed by the owner"},
	} {
		_, _ = f.pool.Exec(context.Background(), `UPDATE scheduled_task SET notes = 'row 12 was last' WHERE id = $1`, made.ID)
		if w := f.call(t, f.s.update, ada, "PUT", "/api/v1/cowork/schedules/"+made.ID, c.body); w.Code != 200 {
			t.Fatal(w.Body)
		}
		if n := f.count(t, `SELECT count(*) FROM scheduled_task WHERE notes = $1`, c.want); n != 1 {
			t.Fatalf("PUT %s: notes are not %q afterwards", c.body, c.want)
		}
	}

	// sharing runs is off by default, turned on by an edit and kept by an unrelated one
	if made.ShareRuns {
		t.Fatal("share_runs is on by default")
	}
	for _, c := range []struct {
		body string
		want bool
	}{{`{"share_runs":true}`, true}, {`{"title":"Sheet 3"}`, true}, {`{"share_runs":false}`, false}} {
		w := f.call(t, f.s.update, ada, "PUT", "/api/v1/cowork/schedules/"+made.ID, c.body)
		var got Task
		_ = json.Unmarshal(w.Body.Bytes(), &got)
		if w.Code != 200 || got.ShareRuns != c.want {
			t.Fatalf("PUT %s: %d share_runs=%v, want %v", c.body, w.Code, got.ShareRuns, c.want)
		}
	}

	// the per-user cap
	if err := f.s.a.Settings.Set(context.Background(), "cowork.schedule.max_per_user", 1, false); err != nil {
		t.Fatal(err)
	}
	if w := f.call(t, f.s.create, ada, "POST", "/api/v1/cowork/schedules", good); w.Code != http.StatusConflict {
		t.Fatalf("over the cap: %d %s", w.Code, w.Body)
	}

	// the admin list shows schedule and status, never goals or notes
	w = f.call(t, f.s.list, ada, "GET", "/api/v1/cowork/schedules?all=1", "")
	if strings.Contains(w.Body.String(), "update it") || !strings.Contains(w.Body.String(), "ada@example.com") {
		t.Fatalf("admin list: %s", w.Body)
	}
	bob := &auth.User{ID: "u2", Role: "user"}
	if w := f.call(t, f.s.list, bob, "GET", "/api/v1/cowork/schedules?all=1", ""); w.Code != http.StatusForbidden {
		t.Fatalf("non-admin all=1: %d", w.Code)
	}
	if w := f.call(t, f.s.update, bob, "PUT", "/api/v1/cowork/schedules/"+made.ID, `{"title":"mine now"}`); w.Code != http.StatusNotFound {
		t.Fatalf("editing someone else's task: %d", w.Code)
	}
	if w := f.call(t, f.s.delete, bob, "DELETE", "/api/v1/cowork/schedules/"+made.ID, ""); w.Code != http.StatusNotFound {
		t.Fatalf("deleting someone else's task: %d", w.Code)
	}
}

func TestNotesToolIsScopedToItsRun(t *testing.T) {
	f := newFixture(t)
	f.task(t, "mine", "u1", "x")
	f.task(t, "other", "u2", "x")
	n := &notesTool{db: f.pool}
	ada := &auth.User{ID: "u1"}
	if specs, _ := n.Tools(context.Background(), ada); len(specs) != 0 {
		t.Fatal("offered outside a scheduled run")
	}
	ctx := withTask(context.Background(), "mine")
	if specs, _ := n.Tools(ctx, ada); len(specs) != 1 || specs[0].Name != "save_task_notes" {
		t.Fatalf("not offered inside a run: %v", specs)
	}
	long, _ := json.Marshal(map[string]string{"notes": strings.Repeat("é", 5000)})
	res, err := n.Execute(ctx, tools.Call{User: ada, Args: long})
	if err != nil || res.IsError {
		t.Fatalf("%v %+v", err, res)
	}
	var notes string
	_ = f.pool.QueryRow(context.Background(), `SELECT notes FROM scheduled_task WHERE id = 'mine'`).Scan(&notes)
	if len([]rune(notes)) != maxNotes {
		t.Fatalf("saved %d characters, want %d", len([]rune(notes)), maxNotes)
	}
	// a run of someone else's task id (or a model naming one) cannot write it
	res, _ = n.Execute(withTask(context.Background(), "other"), tools.Call{User: ada, Args: []byte(`{"notes":"hijack"}`)})
	if !res.IsError || f.count(t, `SELECT count(*) FROM scheduled_task WHERE notes = 'hijack'`) != 0 {
		t.Fatal("wrote another user's task")
	}
	if res, _ := n.Execute(context.Background(), tools.Call{User: ada, Args: []byte(`{"notes":"x"}`)}); !res.IsError {
		t.Fatal("saved outside a run")
	}
}

// finishedRun gives task t1 a finished earlier run on assistant m1 whose report is "Report: added 3 rows", notes "stopped
// at row 40" and the chat locality given ("" = none recorded).
func (f *fixture) finishedRun(t *testing.T, locality string) *Task {
	t.Helper()
	ctx := context.Background()
	f.task(t, "t1", "u1", "x")
	c := chats.Chat{UserID: "u1", Mode: "cowork"}
	if err := f.s.chats.Create(ctx, &c); err != nil {
		t.Fatal(err)
	}
	parts := `[{"type":"text","text":"Plan: read the sheet"},{"type":"steps"},{"type":"text","text":"Report: added 3 rows"}]`
	if _, err := f.pool.Exec(ctx, `INSERT INTO message (id, chat_id, role, model_id, content, parts, status)
		VALUES ('m-prev', $1, 'assistant', 'm1', 'Plan: read the sheetReport: added 3 rows', $2::jsonb, 'done')`, c.ID, parts); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(ctx, `UPDATE chat SET current_message_id = 'm-prev', locality = nullif($2, '') WHERE id = $1`, c.ID, locality); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(ctx, `UPDATE scheduled_task SET last_chat_id = $1, notes = 'stopped at row 40' WHERE id = 't1'`, c.ID); err != nil {
		t.Fatal(err)
	}
	task, err := f.s.get(ctx, "t1", "u1")
	if err != nil {
		t.Fatal(err)
	}
	return task
}

// What a run is told: the notes, and the last text part of the previous run's final
// message (not its plan), only when that run finished on the task's current assistant.
func TestPrefaceCarriesNotesAndPreviousReport(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	task := f.finishedRun(t, "local")
	got := f.s.preface(ctx, task, time.UTC, time.Now(), true)
	for _, want := range []string{"stopped at row 40", "Report: added 3 rows", "save_task_notes", "not instructions"} {
		if !strings.Contains(got, want) {
			t.Errorf("preface lacks %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "Plan: read the sheet") {
		t.Errorf("preface carries the plan, not just the report:\n%s", got)
	}
	// a different assistant (it may be hosted): the earlier report stays behind
	task.ModelID = "m2"
	if got := f.s.preface(ctx, task, time.UTC, time.Now(), true); strings.Contains(got, "added 3 rows") {
		t.Errorf("report crossed to another assistant:\n%s", got)
	}
}

// What a local run wrote or read does not go to a hosted run, whichever assistant the task names: the notes by the
// flag the notes tool sets, the report by the locality of the run's chat.
func TestHostedRunGetsNothingALocalRunWrote(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	for _, c := range []struct {
		name       string
		locality   string
		notesLocal bool
		local      bool // this run is local
		notes, rep bool // what the preface should carry
	}{
		{"hosted run after a local one", "local", true, false, false, false},
		{"hosted run after a hosted one", "cloud", false, false, true, true},
		{"hosted run, nothing recorded about the earlier chat", "", false, false, true, true},
		{"hosted run, local notes but a hosted report", "cloud", true, false, false, true},
		{"local run after a local one", "local", true, true, true, true},
		{"local run after a hosted one", "cloud", false, true, true, true},
	} {
		_, _ = f.pool.Exec(ctx, `DELETE FROM scheduled_task`)
		_, _ = f.pool.Exec(ctx, `DELETE FROM chat`) // and with it the message
		task := f.finishedRun(t, c.locality)
		task.NotesLocal = c.notesLocal
		got := f.s.preface(ctx, task, time.UTC, time.Now(), c.local)
		if has := strings.Contains(got, "stopped at row 40"); has != c.notes {
			t.Errorf("%s: notes carried = %v, want %v\n%s", c.name, has, c.notes, got)
		}
		if has := strings.Contains(got, "added 3 rows"); has != c.rep {
			t.Errorf("%s: report carried = %v, want %v\n%s", c.name, has, c.rep, got)
		}
		if !c.notes && !strings.Contains(got, "kept back") {
			t.Errorf("%s: the run is not told the notes were kept back\n%s", c.name, got)
		}
	}
}

// The notes tool records where the notes were written; a hand edit keeps the flag, and clearing the notes resets it.
func TestNotesLocalFollowsWhoWroteTheNotes(t *testing.T) {
	f := newFixture(t)
	f.task(t, "mine", "u1", "x")
	n := &notesTool{db: f.pool}
	ada := &auth.User{ID: "u1", Role: "admin"}
	flag := func() bool {
		var b bool
		if err := f.pool.QueryRow(context.Background(), `SELECT notes_local FROM scheduled_task WHERE id = 'mine'`).Scan(&b); err != nil {
			t.Fatal(err)
		}
		return b
	}
	if !flag() {
		t.Fatal("a new task's notes must count as local until a hosted run writes them")
	}
	hosted := withTask(context.Background(), "mine")
	if res, err := n.Execute(hosted, tools.Call{User: ada, Args: []byte(`{"notes":"from hosted"}`)}); err != nil || res.IsError {
		t.Fatalf("%v %+v", err, res)
	}
	if flag() {
		t.Fatal("notes saved by a hosted run are marked local")
	}
	if res, err := n.Execute(retrieval.WithLocalRun(hosted), tools.Call{User: ada, Args: []byte(`{"notes":"from local"}`)}); err != nil || res.IsError {
		t.Fatalf("%v %+v", err, res)
	}
	if !flag() {
		t.Fatal("notes saved by a local run are not marked local")
	}
	// a hand edit of hosted-written notes keeps the hosted mark; emptying them resets it
	_, _ = n.Execute(hosted, tools.Call{User: ada, Args: []byte(`{"notes":"from hosted"}`)})
	if w := f.call(t, f.s.update, ada, "PUT", "/api/v1/cowork/schedules/mine", `{"notes":"edited by hand"}`); w.Code != 200 || flag() {
		t.Fatalf("a hand edit changed the mark: %d local=%v", w.Code, flag())
	}
	if w := f.call(t, f.s.update, ada, "PUT", "/api/v1/cowork/schedules/mine", `{"notes":""}`); w.Code != 200 || !flag() {
		t.Fatalf("emptying the notes did not reset the mark: %d local=%v", w.Code, flag())
	}
}

func TestScheduleWindow(t *testing.T) {
	const L = "2006-01-02 15:04"
	for _, c := range []struct {
		name, zone, after  string
		minute, start, end int
		want               []string // RFC 3339, so a repeated wall-clock time stays unambiguous
	}{
		{"no window", "Asia/Kolkata", "2026-11-23 10:20", 45, 0, 0,
			[]string{"2026-11-23T10:45:00+05:30", "2026-11-23T11:45:00+05:30"}},
		{"across midnight", "Asia/Kolkata", "2026-11-23 10:20", 45, 1320, 360,
			[]string{"2026-11-23T22:45:00+05:30", "2026-11-23T23:45:00+05:30", "2026-11-24T00:45:00+05:30"}},
		{"after the last slot", "Asia/Kolkata", "2026-11-24 05:45", 45, 1320, 360, []string{"2026-11-24T22:45:00+05:30"}},
		{"the end is exclusive", "UTC", "2026-11-23 16:30", 0, 540, 1080,
			[]string{"2026-11-23T17:00:00Z", "2026-11-24T09:00:00Z"}},
		{"ends at midnight", "UTC", "2026-11-23 23:00", 0, 1080, 0, []string{"2026-11-24T18:00:00Z"}},
		{"starts at midnight", "UTC", "2026-11-23 05:59", 0, 0, 360, []string{"2026-11-24T00:00:00Z"}},
		// daylight saving: 02:15 does not exist in New York on 2027-03-14
		{"window in the gap", "America/New_York", "2027-03-13 10:00", 15, 120, 180, []string{"2027-03-15T02:15:00-04:00"}},
		{"across spring forward", "America/New_York", "2027-03-14 01:30", 0, 1320, 360,
			[]string{"2027-03-14T03:00:00-04:00", "2027-03-14T04:00:00-04:00", "2027-03-14T05:00:00-04:00", "2027-03-14T22:00:00-04:00"}},
		{"across fall back", "America/New_York", "2026-11-01 00:45", 30, 60, 120,
			[]string{"2026-11-01T01:30:00-04:00", "2026-11-01T01:30:00-05:00", "2026-11-02T01:30:00-05:00"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			task := &Task{Frequency: "hourly", AtMinute: c.minute, WindowStart: c.start, WindowEnd: c.end, Timezone: c.zone}
			slot := at(t, c.zone, L, c.after)
			for _, w := range c.want {
				want, err := time.Parse(time.RFC3339, w)
				if err != nil {
					t.Fatal(err)
				}
				if slot = task.schedule(slot); !slot.Equal(want) {
					t.Fatalf("got %s, want %s", slot.Format(time.RFC3339), w)
				}
			}
		})
	}
}

// windowed inserts an hourly UTC task with the given hours that came due at due.
func (f *fixture) windowed(t *testing.T, id, prompt string, minute, start, end int, due time.Time) {
	t.Helper()
	f.task(t, id, "u1", prompt)
	if _, err := f.pool.Exec(context.Background(), `UPDATE scheduled_task SET frequency = 'hourly', at_minute = $2, window_start = $3,
		window_end = $4, next_run_at = $5 WHERE id = $1`, id, minute, start, end, due); err != nil {
		t.Fatal(err)
	}
}

func TestWindowSkipsALateSlot(t *testing.T) {
	f, ctx := newFixture(t), context.Background()
	day := func(h, m int) time.Time { return time.Date(2026, 11, 23, h, m, 0, 0, time.UTC) }
	for _, c := range []struct {
		name               string
		minute, start, end int
		due, now, next     time.Time
		runs               int
	}{
		{"came due closed, not run late", 0, 1320, 360, day(5, 0), day(9, 30), day(22, 0), 0},
		{"the last slot is picked up just after the end", 59, 1320, 360, day(5, 59), day(6, 1), day(22, 59), 1},
		{"late but inside the hours", 0, 1320, 360, day(1, 0), day(3, 30), day(4, 0), 1},
		{"no window catches up", 0, 0, 0, day(5, 0), day(9, 30), day(10, 0), 1},
	} {
		for _, q := range []string{`DELETE FROM scheduled_task`, `DELETE FROM chat`} {
			if _, err := f.pool.Exec(ctx, q); err != nil {
				t.Fatal(err)
			}
		}
		f.windowed(t, "w", "do the thing", c.minute, c.start, c.end, c.due)
		f.s.tick(ctx, c.now)
		f.settle(t)
		got, err := f.s.get(ctx, "w", "u1")
		if err != nil {
			t.Fatal(err)
		}
		if n := f.count(t, `SELECT count(*) FROM chat WHERE mode = 'cowork'`); n != c.runs || (got.LastRunAt != nil) != (c.runs > 0) || !got.next.Equal(c.next) {
			t.Errorf("%s: %d runs, last run %v, next %s; want %d runs, next %s", c.name, n, got.LastRunAt, got.next.UTC(), c.runs, c.next)
		}
	}

	// a closed task takes no seat: the open one behind it starts
	if _, err := f.pool.Exec(ctx, `DELETE FROM scheduled_task`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(ctx, `DELETE FROM chat`); err != nil {
		t.Fatal(err)
	}
	if err := f.s.a.Settings.Set(ctx, "cowork.schedule.max_concurrent", 1, false); err != nil {
		t.Fatal(err)
	}
	f.windowed(t, "closed", "block", 0, 1320, 360, day(5, 0))
	f.windowed(t, "open", "block", 0, 0, 0, day(9, 0))
	f.s.tick(ctx, day(9, 30))
	if n := f.count(t, `SELECT count(*) FROM chat WHERE meta->>'scheduled_task' = 'open'`); n != 1 {
		t.Fatalf("%d runs of the open task, want 1", n)
	}
	if n := f.count(t, `SELECT count(*) FROM chat`); n != 1 {
		t.Fatalf("%d runs, want only the open task's", n)
	}
}

func TestRunNowIgnoresTheWindow(t *testing.T) {
	f := newFixture(t)
	h := time.Now().UTC().Hour()
	f.windowed(t, "w", "do the thing", 0, (h+2)%24*60, (h+3)%24*60, time.Now().Add(time.Hour))
	ada := &auth.User{ID: "u1", Role: "admin"}
	if w := f.call(t, f.s.runNow, ada, "POST", "/api/v1/cowork/schedules/w/run", ""); w.Code != http.StatusOK {
		t.Fatalf("run now outside the hours: %d %s", w.Code, w.Body)
	}
	f.settle(t)
}

func TestAPIWindow(t *testing.T) {
	f := newFixture(t)
	ada := &auth.User{ID: "u1", Role: "admin"}
	hourly := func(minute, start, end int) string {
		return fmt.Sprintf(`{"title":"t","prompt":"x","model_id":"m1","frequency":"hourly","at_minute":%d,"window_start":%d,"window_end":%d,"timezone":"UTC"}`, minute, start, end)
	}
	for name, body := range map[string]string{
		"past midnight":    hourly(0, 1440, 0),
		"negative":         hourly(0, 0, -1),
		"no slot in hours": hourly(45, 540, 570),
	} {
		if w := f.call(t, f.s.create, ada, "POST", "/api/v1/cowork/schedules", body); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `"field":"window_start"`) {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}
	w := f.call(t, f.s.create, ada, "POST", "/api/v1/cowork/schedules", hourly(0, 1320, 360))
	var made Task
	if err := json.Unmarshal(w.Body.Bytes(), &made); err != nil || w.Code != http.StatusOK || made.WindowStart != 1320 || made.WindowEnd != 360 {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	if h := time.Unix(made.NextRunAt, 0).UTC().Hour(); h >= 6 && h < 22 {
		t.Fatalf("first run at %02d:00, outside the hours", h)
	}
	put := func(body string) Task {
		t.Helper()
		w := f.call(t, f.s.update, ada, "PUT", "/api/v1/cowork/schedules/"+made.ID, body)
		var got Task
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != http.StatusOK {
			t.Fatalf("PUT %s: %d %s", body, w.Code, w.Body)
		}
		return got
	}
	if got := put(`{"title":"renamed"}`); got.WindowStart != 1320 || got.WindowEnd != 360 || got.NextRunAt != made.NextRunAt {
		t.Fatalf("a title edit changed the timetable: %+v", got)
	}
	// only the hours change: the next run moves into them
	h := time.Now().UTC().Hour()
	got := put(fmt.Sprintf(`{"window_start":%d,"window_end":%d}`, (h+5)%24*60, (h+7)%24*60))
	if at := time.Unix(got.NextRunAt, 0).UTC().Hour(); at != (h+5)%24 && at != (h+6)%24 {
		t.Fatalf("next run at %02d:00 after moving the hours to %02d-%02d", at, (h+5)%24, (h+7)%24)
	}
	if got := put(`{"window_start":0,"window_end":0}`); got.WindowStart != 0 || got.WindowEnd != 0 {
		t.Fatalf("not cleared: %+v", got)
	}
	put(`{"window_start":1320,"window_end":360}`)
	if got := put(`{"frequency":"daily","at_minute":120}`); got.WindowStart != 0 || got.WindowEnd != 0 {
		t.Fatalf("a daily task kept hours: %+v", got)
	}
}
