package artifacts

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/app"
	"github.com/cdmx-in/kera/internal/audit"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/config"
	"github.com/cdmx-in/kera/internal/secret"
	"github.com/cdmx-in/kera/internal/settings"
	"github.com/cdmx-in/kera/internal/testdb"
)

// rig is a real server (authenticator, audit scope, routes) with three people: ann owns chat c1 (message m1) and
// is allowed to share, bob is a signed-in user who is not the owner, root is an admin.
type rig struct {
	t    *testing.T
	pool *pgxpool.Pool
	srv  *httptest.Server
	tok  map[string]string
	st   *settings.Store
}

func newRig(t *testing.T, shareDefault bool) *rig {
	t.Helper()
	pool := testdb.New(t)
	ctx := context.Background()
	keys, err := secret.Derive(strings.Repeat("k", 32))
	if err != nil {
		t.Fatal(err)
	}
	s, err := api.New(config.Env{PublicURL: "https://chat.example.com"}, pool)
	if err != nil {
		t.Fatal(err)
	}
	st := settings.New(pool)
	if !shareDefault { // nobody may share unless a group says so
		if err := st.Set(ctx, "user.permissions", map[string]any{"chat": map[string]any{"share": false}}, true); err != nil {
			t.Fatal(err)
		}
	}
	a := &app.App{DB: pool, Keys: keys, Settings: st, Server: s, Auth: auth.New(pool, keys, st, false)}
	if err := Mount(a); err != nil {
		t.Fatal(err)
	}
	if err := audit.Mount(a); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(s.Handler())
	t.Cleanup(srv.Close)
	for _, q := range []string{
		`INSERT INTO "user" (id, name, email, role) VALUES ('ann', 'Ann Lee', 'ann@example.com', 'user'), ('bob', '', 'bob@example.com', 'user'), ('root', 'Root', 'root@example.com', 'admin')`,
		`INSERT INTO chat (id, user_id) VALUES ('c1', 'ann'), ('c2', 'bob')`,
		`INSERT INTO message (id, chat_id, role) VALUES ('m1', 'c1', 'assistant'), ('m2', 'c2', 'assistant')`,
	} {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	r := &rig{t: t, pool: pool, srv: srv, tok: map[string]string{}, st: st}
	for _, u := range []string{"ann", "bob", "root"} {
		if r.tok[u], err = auth.IssueToken(keys, u, time.Hour); err != nil {
			t.Fatal(err)
		}
	}
	return r
}

// call sends a request as user ("" is signed out) and returns the response and its body.
func (r *rig) call(user, method, path, body string) (*http.Response, []byte) {
	r.t.Helper()
	req, _ := http.NewRequest(method, r.srv.URL+path, strings.NewReader(body))
	if user != "" {
		req.Header.Set("Authorization", "Bearer "+r.tok[user])
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		r.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res, b
}

func (r *rig) status(user, method, path, body string) int {
	r.t.Helper()
	res, _ := r.call(user, method, path, body)
	return res.StatusCode
}

// mustHeader returns one response header of a GET as user.
func (r *rig) mustHeader(user, path, name string) string {
	r.t.Helper()
	res, _ := r.call(user, "GET", path, "")
	return res.Header.Get(name)
}

func pageBody(chat, msg, title, content string) string {
	b, _ := json.Marshal(map[string]string{"chat_id": chat, "message_id": msg, "title": title, "content": content})
	return string(b)
}

const page = `<!doctype html><title>Hi</title><script>alert(1)</script><h1>hello</h1>`

// publish creates a link as ann and returns its id.
func (r *rig) publish() string {
	r.t.Helper()
	res, b := r.call("ann", "POST", "/api/v1/artifacts", pageBody("c1", "m1", "Hi", page))
	var s summary
	if err := json.Unmarshal(b, &s); err != nil || res.StatusCode != 200 || s.ID == "" {
		r.t.Fatalf("publish: %d %s", res.StatusCode, b)
	}
	return s.ID
}

// allowPublic switches the setting artifacts.public.
func (r *rig) allowPublic(on bool) {
	r.t.Helper()
	if err := r.st.Set(context.Background(), "artifacts.public", on, false); err != nil {
		r.t.Fatal(err)
	}
}

func (r *rig) count(q string, args ...any) int {
	r.t.Helper()
	var n int
	if err := r.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		r.t.Fatal(err)
	}
	return n
}

func TestPublishAndRead(t *testing.T) {
	r := newRig(t, true)
	id := r.publish()

	res, b := r.call("bob", "GET", "/api/v1/artifacts/"+id, "")
	if res.StatusCode != 200 {
		t.Fatalf("a signed-in user reads the link: %d %s", res.StatusCode, b)
	}
	// JSON, never a document: the stored script is data inside a JSON string.
	if ct := res.Header.Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q", ct)
	}
	if v := res.Header.Get("X-Content-Type-Options"); v != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q", v)
	}
	if v := res.Header.Get("Cache-Control"); v != "private, no-store" {
		t.Errorf("Cache-Control = %q", v)
	}
	var got struct {
		ID, Title, Content, Owner, Visibility string
		Mine                                  bool
		CreatedAt                             time.Time `json:"created_at"`
		UpdatedAt                             time.Time `json:"updated_at"`
	}
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatalf("body is not JSON: %v\n%s", err, b)
	}
	if got.ID != id || got.Title != "Hi" || got.Content != page || got.Owner != "Ann Lee" || got.Visibility != "signed_in" || got.Mine || got.CreatedAt.IsZero() || got.UpdatedAt.IsZero() {
		t.Errorf("snapshot = %+v", got)
	}
	if bytes.HasPrefix(bytes.TrimSpace(b), []byte("<")) {
		t.Errorf("the body starts like a document: %.40s", b)
	}
	if _, b := r.call("ann", "GET", "/api/v1/artifacts/"+id, ""); !strings.Contains(string(b), `"mine":true`) {
		t.Errorf("the owner should see mine: %s", b)
	}
	// an owner without a name is shown by the part of the address before the @, never the address
	if _, err := r.pool.Exec(context.Background(), `UPDATE "user" SET name = '' WHERE id = 'ann'`); err != nil {
		t.Fatal(err)
	}
	if _, b := r.call("bob", "GET", "/api/v1/artifacts/"+id, ""); !strings.Contains(string(b), `"owner":"ann"`) || strings.Contains(string(b), "example.com") {
		t.Errorf("owner without a name: %s", b)
	}

	if c := r.status("", "GET", "/api/v1/artifacts/"+id, ""); c != 401 {
		t.Errorf("signed-out GET = %d, want 401", c)
	}
	if c := r.status("bob", "GET", "/api/v1/artifacts/nope", ""); c != 404 {
		t.Errorf("unknown id = %d, want 404", c)
	}
}

func TestPublishChecks(t *testing.T) {
	r := newRig(t, true)
	big := strings.Repeat("a", maxContent+1)
	for name, tc := range map[string]struct {
		user string
		body string
		want int
	}{
		"signed out":          {"", pageBody("c1", "m1", "t", page), 401},
		"someone else's chat": {"bob", pageBody("c1", "m1", "t", page), 404},
		"unknown chat":        {"ann", pageBody("nope", "m1", "t", page), 404},
		"message of another":  {"ann", pageBody("c1", "m2", "t", page), 404},
		"temporary chat":      {"ann", pageBody("temp:abc", "m1", "t", page), 400},
		"no message":          {"ann", pageBody("c1", "", "t", page), 400},
		"empty content":       {"ann", pageBody("c1", "m1", "t", "  \n"), 400},
		"NUL in content":      {"ann", pageBody("c1", "m1", "t", "a\x00b"), 400},
		"over 1 MiB":          {"ann", pageBody("c1", "m1", "t", big), 413},
		"not json":            {"ann", `{`, 400},
	} {
		if got := r.status(tc.user, "POST", "/api/v1/artifacts", tc.body); got != tc.want {
			t.Errorf("%s: %d, want %d", name, got, tc.want)
		}
	}
	if n := r.count(`SELECT count(*) FROM artifact`); n != 0 {
		t.Fatalf("refused requests stored %d links", n)
	}
	// exactly 1 MiB is allowed
	if c := r.status("ann", "POST", "/api/v1/artifacts", pageBody("c1", "m1", "", strings.Repeat("a", maxContent))); c != 200 {
		t.Errorf("1 MiB = %d, want 200", c)
	}
	// a blank title becomes a placeholder, a long one is cut
	var title string
	_ = r.pool.QueryRow(context.Background(), `SELECT title FROM artifact`).Scan(&title)
	if title != "Untitled page" {
		t.Errorf("blank title stored as %q", title)
	}
	_, b := r.call("ann", "POST", "/api/v1/artifacts", pageBody("c1", "m1", strings.Repeat("é", 500), page))
	var s summary
	_ = json.Unmarshal(b, &s)
	if n := len([]rune(s.Title)); n != maxTitle {
		t.Errorf("long title kept %d characters", n)
	}
}

// Publishing and updating need chat.share; reading and taking a link down do not.
func TestNeedsChatShare(t *testing.T) {
	r := newRig(t, false)
	if c := r.status("ann", "POST", "/api/v1/artifacts", pageBody("c1", "m1", "t", page)); c != 403 {
		t.Fatalf("publish without chat.share = %d, want 403", c)
	}
	if _, err := r.pool.Exec(context.Background(), `INSERT INTO "group" (id, name, permissions) VALUES ('g', 'sharers', '{"chat":{"share":true}}');
		INSERT INTO group_member (group_id, user_id) VALUES ('g', 'ann')`); err != nil {
		t.Fatal(err)
	}
	id := r.publish() // ann is in the group now
	if _, err := r.pool.Exec(context.Background(), `DELETE FROM group_member`); err != nil {
		t.Fatal(err)
	}
	if c := r.status("ann", "POST", "/api/v1/artifacts/"+id, `{"title":"x"}`); c != 403 {
		t.Errorf("update after losing chat.share = %d, want 403", c)
	}
	if c := r.status("bob", "GET", "/api/v1/artifacts/"+id, ""); c != 200 {
		t.Errorf("read = %d", c)
	}
	if c := r.status("ann", "DELETE", "/api/v1/artifacts/"+id, ""); c != 200 {
		t.Errorf("take down without chat.share = %d, want 200", c)
	}
}

func TestUpdate(t *testing.T) {
	r := newRig(t, true)
	id := r.publish()
	path := "/api/v1/artifacts/" + id

	if c := r.status("bob", "POST", path, `{"title":"mine now"}`); c != 404 {
		t.Errorf("update by another user = %d, want 404", c)
	}
	if c := r.status("root", "POST", path, `{"title":"admin edit"}`); c != 404 {
		t.Errorf("update by an admin = %d, want 404 (admins revoke, they do not edit)", c)
	}
	for name, body := range map[string]string{
		"other": `{"visibility":"everyone"}`,
		"empty": `{"visibility":""}`,
	} {
		if c := r.status("ann", "POST", path, body); c != 400 {
			t.Errorf("visibility %s = %d, want 400", name, c)
		}
	}
	// public is refused while the setting is off (its own test below covers the rest)
	for name, body := range map[string]string{"public": `{"visibility":"public"}`, "public + title": `{"title":"x","visibility":"public"}`} {
		if c := r.status("ann", "POST", path, body); c != 403 {
			t.Errorf("visibility %s with the setting off = %d, want 403", name, c)
		}
	}
	if c := r.status("ann", "POST", path, `{"content":""}`); c != 400 {
		t.Errorf("empty content = %d, want 400", c)
	}
	if c := r.status("ann", "POST", path, `{"content":"`+strings.Repeat("a", maxContent+1)+`"}`); c != 413 {
		t.Errorf("over 1 MiB = %d, want 413", c)
	}
	var title, content string
	read := func() {
		t.Helper()
		if err := r.pool.QueryRow(context.Background(), `SELECT title, content FROM artifact WHERE id = $1`, id).Scan(&title, &content); err != nil {
			t.Fatal(err)
		}
	}
	read()
	if title != "Hi" || content != page {
		t.Fatalf("refused updates changed the page: %q %q", title, content)
	}

	res, b := r.call("ann", "POST", path, `{"content":"<p>v2</p>","visibility":"signed_in"}`) // title left out stays
	if res.StatusCode != 200 {
		t.Fatalf("update: %d %s", res.StatusCode, b)
	}
	read()
	if title != "Hi" || content != "<p>v2</p>" {
		t.Errorf("after updating the content: %q %q", title, content)
	}
	if c := r.status("ann", "POST", path, `{"title":"  New name "}`); c != 200 {
		t.Fatalf("rename = %d", c)
	}
	read()
	if title != "New name" || content != "<p>v2</p>" {
		t.Errorf("after renaming: %q %q", title, content)
	}
	if n := r.count(`SELECT count(*) FROM artifact WHERE id = $1 AND updated_at > created_at`, id); n != 1 {
		t.Errorf("updated_at did not move")
	}
	if c := r.status("ann", "POST", "/api/v1/artifacts/nope", `{"title":"x"}`); c != 404 {
		t.Errorf("update of an unknown id = %d, want 404", c)
	}
}

func TestUnpublish(t *testing.T) {
	r := newRig(t, true)
	id := r.publish()
	path := "/api/v1/artifacts/" + id
	if c := r.status("", "DELETE", path, ""); c != 401 {
		t.Errorf("signed-out revoke = %d, want 401", c)
	}
	if c := r.status("bob", "DELETE", path, ""); c != 404 {
		t.Errorf("revoke by another user = %d, want 404", c)
	}
	if c := r.status("bob", "GET", path, ""); c != 200 {
		t.Fatalf("the refused revoke removed the link: %d", c)
	}
	if c := r.status("ann", "DELETE", path, ""); c != 200 {
		t.Fatalf("owner revoke = %d", c)
	}
	for _, u := range []string{"ann", "bob"} {
		if c := r.status(u, "GET", path, ""); c != 404 {
			t.Errorf("GET after revoke as %s = %d, want 404", u, c)
		}
	}
	if c := r.status("ann", "DELETE", path, ""); c != 404 {
		t.Errorf("second revoke = %d, want 404", c)
	}
	// an admin may take down anyone's link
	id = r.publish()
	if c := r.status("root", "DELETE", "/api/v1/artifacts/"+id, ""); c != 200 {
		t.Errorf("admin revoke = %d", c)
	}
	if c := r.status("bob", "GET", "/api/v1/artifacts/"+id, ""); c != 404 {
		t.Errorf("GET after admin revoke = %d", c)
	}
}

// The chat asks which of its messages already have a link (after a reload); only its owner may ask.
func TestListForChat(t *testing.T) {
	r := newRig(t, true)
	ctx := context.Background()
	if _, err := r.pool.Exec(ctx, `INSERT INTO message (id, chat_id, role) VALUES ('m1b', 'c1', 'assistant')`); err != nil {
		t.Fatal(err)
	}
	type item struct {
		ID         string    `json:"id"`
		Title      string    `json:"title"`
		MessageID  string    `json:"message_id"`
		Visibility string    `json:"visibility"`
		UpdatedAt  time.Time `json:"updated_at"`
	}
	list := func(user, chat string) (int, []item, []byte) {
		t.Helper()
		res, b := r.call(user, "GET", "/api/v1/artifacts?chat_id="+chat, "")
		var out []item
		if res.StatusCode == 200 {
			if err := json.Unmarshal(b, &out); err != nil {
				t.Fatalf("body is not a JSON list: %v\n%s", err, b)
			}
		}
		return res.StatusCode, out, b
	}

	if c, got, b := list("ann", "c1"); c != 200 || len(got) != 0 || strings.TrimSpace(string(b)) != "[]" {
		t.Fatalf("a chat without links: %d %s, want 200 []", c, b)
	}
	first := r.publish() // m1, "Hi"
	res, b := r.call("ann", "POST", "/api/v1/artifacts", pageBody("c1", "m1b", "Second", page))
	var s summary
	if err := json.Unmarshal(b, &s); err != nil || res.StatusCode != 200 {
		t.Fatalf("publish: %d %s", res.StatusCode, b)
	}
	if c := r.status("bob", "POST", "/api/v1/artifacts", pageBody("c2", "m2", "Bob's", page)); c != 200 {
		t.Fatalf("bob publish = %d", c)
	}

	c, got, body := list("ann", "c1")
	if c != 200 || len(got) != 2 {
		t.Fatalf("list = %d %s", c, body)
	}
	if got[0].ID != s.ID || got[0].Title != "Second" || got[0].MessageID != "m1b" || got[1].ID != first || got[1].Title != "Hi" || got[1].MessageID != "m1" || got[0].UpdatedAt.IsZero() {
		t.Errorf("list = %+v", got)
	}
	// a summary: no page text, and nothing about other chats' links
	var raw []map[string]any
	_ = json.Unmarshal(body, &raw)
	for _, m := range raw {
		if len(m) != 5 || m["visibility"] != "signed_in" {
			t.Errorf("fields = %v, want id, title, message_id, visibility, updated_at", m)
		}
	}
	if strings.Contains(string(body), "script") || strings.Contains(string(body), "Bob's") {
		t.Errorf("the list holds page text or another chat's link: %s", body)
	}
	if v := r.mustHeader("ann", "/api/v1/artifacts?chat_id=c1", "Cache-Control"); v != "private, no-store" {
		t.Errorf("Cache-Control = %q", v)
	}

	// the most recently changed link comes first
	if c := r.status("ann", "POST", "/api/v1/artifacts/"+first, `{"content":"<p>v2</p>"}`); c != 200 {
		t.Fatalf("update = %d", c)
	}
	if _, got, _ := list("ann", "c1"); len(got) != 2 || got[0].ID != first {
		t.Errorf("after updating the first link: %+v", got)
	}

	// only the chat's owner: another user, an admin, an unknown or temporary chat all get 404; nothing is leaked
	for name, tc := range map[string]struct {
		user, chat string
		want       int
	}{
		"signed out":   {"", "c1", 401},
		"another user": {"bob", "c1", 404},
		"an admin":     {"root", "c1", 404},
		"unknown chat": {"ann", "nope", 404},
		"temporary":    {"ann", "temp:abc", 404},
		"no chat_id":   {"ann", "", 400},
		"bob's own":    {"bob", "c2", 200},
		"ann on bob's": {"ann", "c2", 404},
	} {
		if got, _, b := list(tc.user, tc.chat); got != tc.want {
			t.Errorf("%s: %d %s, want %d", name, got, b, tc.want)
		}
	}

	// a taken-down link leaves the list
	if c := r.status("ann", "DELETE", "/api/v1/artifacts/"+s.ID, ""); c != 200 {
		t.Fatalf("revoke = %d", c)
	}
	if _, got, _ := list("ann", "c1"); len(got) != 1 || got[0].ID != first {
		t.Errorf("after revoking the second link: %+v", got)
	}
}

// Listing needs no chat.share: the permission is for making a link, and the chat has to show one it already has.
func TestListNeedsNoChatShare(t *testing.T) {
	r := newRig(t, false)
	if c := r.status("ann", "GET", "/api/v1/artifacts?chat_id=c1", ""); c != 200 {
		t.Errorf("list without chat.share = %d, want 200", c)
	}
}

func TestChatAndUserDeleteRemoveLinks(t *testing.T) {
	r := newRig(t, true)
	ctx := context.Background()
	id := r.publish()
	if _, err := r.pool.Exec(ctx, `DELETE FROM chat WHERE id = 'c1'`); err != nil {
		t.Fatal(err)
	}
	if c := r.status("bob", "GET", "/api/v1/artifacts/"+id, ""); c != 404 {
		t.Errorf("GET after the chat was deleted = %d, want 404", c)
	}
	// and with the user
	if _, err := r.pool.Exec(ctx, `INSERT INTO chat (id, user_id) VALUES ('c3', 'ann'); INSERT INTO message (id, chat_id, role) VALUES ('m3', 'c3', 'assistant')`); err != nil {
		t.Fatal(err)
	}
	if c := r.status("ann", "POST", "/api/v1/artifacts", pageBody("c3", "m3", "t", page)); c != 200 {
		t.Fatalf("publish = %d", c)
	}
	if _, err := r.pool.Exec(ctx, `DELETE FROM "user" WHERE id = 'ann'`); err != nil {
		t.Fatal(err)
	}
	if n := r.count(`SELECT count(*) FROM artifact`); n != 0 {
		t.Errorf("%d links left after the user was deleted", n)
	}
}

// The log names the link and the chat, never the page.
func TestAudit(t *testing.T) {
	r := newRig(t, true)
	id := r.publish()
	r.call("ann", "POST", "/api/v1/artifacts/"+id, `{"content":"<p>v2 secret-looking text</p>"}`)
	r.call("root", "DELETE", "/api/v1/artifacts/"+id, "")
	r.call("bob", "GET", "/api/v1/artifacts/"+id, "") // reads leave nothing

	rows, err := r.pool.Query(context.Background(), `SELECT action, actor_id, target_type, target_id, meta::text FROM audit_event ORDER BY at, id`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	type ev struct{ action, actor, ttype, target, meta string }
	var got []ev
	for rows.Next() {
		var e ev
		if err := rows.Scan(&e.action, &e.actor, &e.ttype, &e.target, &e.meta); err != nil {
			t.Fatal(err)
		}
		got = append(got, e)
	}
	want := []struct{ action, actor string }{{"artifact.publish", "ann"}, {"artifact.update", "ann"}, {"artifact.unpublish", "root"}}
	if len(got) != len(want) {
		t.Fatalf("events = %+v", got)
	}
	for i, w := range want {
		e := got[i]
		if e.action != w.action || e.actor != w.actor || e.ttype != "artifact" || e.target != id || !strings.Contains(e.meta, `"chat_id": "c1"`) {
			t.Errorf("event %d = %+v", i, e)
		}
		if strings.Contains(e.meta, "script") || strings.Contains(e.meta, "secret-looking") {
			t.Errorf("event %d holds page text: %s", i, e.meta)
		}
	}
}

// A link's address is its only protection once it is public: 128 bits or more from crypto/rand, not a time-ordered id.
func TestIDsCannotBeGuessed(t *testing.T) {
	seen := map[string]bool{}
	for range 1000 {
		id := newID()
		if len(id) < 26 || strings.Trim(id, "abcdefghijklmnopqrstuvwxyz234567") != "" { // 26 base32 characters = 130 bits
			t.Fatalf("id %q is not 26+ lowercase base32 characters", id)
		}
		if seen[id] {
			t.Fatalf("duplicate id %q", id)
		}
		seen[id] = true
	}
	r := newRig(t, true)
	if id := r.publish(); len(id) < 26 || strings.Contains(id, "-") {
		t.Errorf("a published link has id %q", id)
	}
}

// makePublic publishes a link as ann and sets it public (the setting is on while it happens).
func (r *rig) makePublic() string {
	r.t.Helper()
	id := r.publish()
	r.allowPublic(true)
	if c := r.status("ann", "POST", "/api/v1/artifacts/"+id, `{"visibility":"public"}`); c != 200 {
		r.t.Fatalf("make public = %d", c)
	}
	return id
}

// Who may set a link public: the owner, holding chat.share, while the setting is on. Going back is always allowed.
func TestMakePublic(t *testing.T) {
	r := newRig(t, true)
	id := r.publish()
	path := "/api/v1/artifacts/" + id
	vis := func() string {
		var v string
		if err := r.pool.QueryRow(context.Background(), `SELECT visibility FROM artifact WHERE id = $1`, id).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	// setting off (the default): the owner is told why, nothing changes
	res, b := r.call("ann", "POST", path, `{"visibility":"public"}`)
	if res.StatusCode != 403 || !strings.Contains(string(b), "switched off") || vis() != "signed_in" {
		t.Fatalf("setting off: %d %s, visibility %s", res.StatusCode, b, vis())
	}
	r.allowPublic(true)
	for name, tc := range map[string]struct {
		user string
		want int
	}{"signed out": {"", 401}, "another user": {"bob", 404}, "an admin": {"root", 404}} {
		if c := r.status(tc.user, "POST", path, `{"visibility":"public"}`); c != tc.want || vis() != "signed_in" {
			t.Errorf("%s: %d (visibility %s), want %d and no change", name, c, vis(), tc.want)
		}
	}
	// the owner needs chat.share, like any change that widens who reads
	if err := r.st.Set(context.Background(), "user.permissions", map[string]any{"chat": map[string]any{"share": false}}, true); err != nil {
		t.Fatal(err)
	}
	if c := r.status("ann", "POST", path, `{"visibility":"public"}`); c != 403 || vis() != "signed_in" {
		t.Errorf("without chat.share: %d (visibility %s), want 403 and no change", c, vis())
	}
	if err := r.st.Set(context.Background(), "user.permissions", map[string]any{"chat": map[string]any{"share": true}}, true); err != nil {
		t.Fatal(err)
	}

	res, b = r.call("ann", "POST", path, `{"visibility":"public"}`)
	var s summary
	if err := json.Unmarshal(b, &s); err != nil || res.StatusCode != 200 || s.Visibility != "public" || vis() != "public" {
		t.Fatalf("owner makes it public: %d %s (stored %s)", res.StatusCode, b, vis())
	}
	// the setting going off does not stop the owner closing the link again
	r.allowPublic(false)
	if c := r.status("ann", "POST", path, `{"visibility":"signed_in"}`); c != 200 || vis() != "signed_in" {
		t.Errorf("back to signed_in with the setting off: %d (visibility %s)", c, vis())
	}
	// updating the page does not change who can open it
	r.allowPublic(true)
	r.status("ann", "POST", path, `{"visibility":"public"}`)
	r.allowPublic(false)
	if c := r.status("ann", "POST", path, `{"content":"<p>v2</p>"}`); c != 200 || vis() != "public" {
		t.Errorf("content update with the setting off: %d (visibility %s), want 200 and still public", c, vis())
	}
}

// A signed-out caller reads a link only when it is public and the setting is on; then the owner's controls are absent.
func TestPublicRead(t *testing.T) {
	r := newRig(t, true)
	id := r.makePublic()
	path := "/api/v1/artifacts/" + id
	other := r.publish() // a second link that stays signed_in

	res, b := r.call("", "GET", path, "")
	if res.StatusCode != 200 {
		t.Fatalf("signed-out read of a public link = %d %s", res.StatusCode, b)
	}
	for name, want := range map[string]string{
		"Content-Type":           "application/json",
		"X-Content-Type-Options": "nosniff",
		"Cache-Control":          "private, no-store",
		"X-Robots-Tag":           "noindex, nofollow",
	} {
		if got := res.Header.Get(name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
	var got map[string]any
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatalf("not JSON: %v\n%s", err, b)
	}
	if got["id"] != id || got["title"] != "Hi" || got["content"] != page || got["owner"] != "Ann Lee" {
		t.Errorf("public answer = %v", got)
	}
	// no owner-only fields at all, not even as false: only these keys
	for k := range got {
		if !map[string]bool{"id": true, "title": true, "content": true, "owner": true, "created_at": true, "updated_at": true}[k] {
			t.Errorf("a signed-out answer carries %q: %s", k, b)
		}
	}
	if bytes.HasPrefix(bytes.TrimSpace(b), []byte("<")) {
		t.Errorf("the body starts like a document: %.40s", b)
	}
	// a bad or expired credential is the same as none: the public link still opens, the private one does not
	req, _ := http.NewRequest("GET", r.srv.URL+path, nil)
	req.Header.Set("Authorization", "Bearer not-a-token")
	if res, err := http.DefaultClient.Do(req); err != nil || res.StatusCode != 200 {
		t.Errorf("public link with a bad token: %v %v", res, err)
	}

	// signed in: the same page with the owner's controls
	for user, mine := range map[string]string{"ann": `"mine":true`, "bob": `"mine":false`} {
		if _, b := r.call(user, "GET", path, ""); !strings.Contains(string(b), mine) || !strings.Contains(string(b), `"visibility":"public"`) {
			t.Errorf("%s: %s", user, b)
		}
	}

	// every other signed-out case is the same 401: a signed_in link, an unknown id, a removed link
	for name, p := range map[string]string{"signed_in link": "/api/v1/artifacts/" + other, "unknown id": "/api/v1/artifacts/nope"} {
		res, b := r.call("", "GET", p, "")
		if res.StatusCode != 401 {
			t.Errorf("%s signed out = %d, want 401", name, res.StatusCode)
		}
		if strings.Contains(string(b), "script") || strings.Contains(string(b), "Hi") {
			t.Errorf("%s: the refusal holds page text: %s", name, b)
		}
		if res.Header.Get("X-Robots-Tag") != "noindex, nofollow" || !strings.Contains(res.Header.Get("Cache-Control"), "no-store") {
			t.Errorf("%s: the refusal lacks the headers: %v", name, res.Header)
		}
	}
	if c := r.status("bob", "GET", "/api/v1/artifacts/nope", ""); c != 404 {
		t.Errorf("signed-in unknown id = %d, want 404", c)
	}
	// the signed-out viewer cannot list or change anything
	for name, tc := range map[string][2]string{"list": {"GET", "/api/v1/artifacts?chat_id=c1"}, "update": {"POST", path}, "revoke": {"DELETE", path}, "publish": {"POST", "/api/v1/artifacts"}, "admin list": {"GET", "/api/v1/admin/artifacts"}} {
		if c := r.status("", tc[0], tc[1], `{"title":"x"}`); c != 401 {
			t.Errorf("signed-out %s = %d, want 401", name, c)
		}
	}
	if c := r.status("", "GET", path, ""); c != 200 {
		t.Errorf("the public link stopped opening: %d", c)
	}
}

// Turning the setting off hides every public link from signed-out callers at once, without changing or deleting them;
// turning it on brings them back.
func TestSettingOffHidesPublicLinks(t *testing.T) {
	r := newRig(t, true)
	id := r.makePublic()
	path := "/api/v1/artifacts/" + id
	if c := r.status("", "GET", path, ""); c != 200 {
		t.Fatalf("public link with the setting on = %d", c)
	}
	r.allowPublic(false)
	if c := r.status("", "GET", path, ""); c != 401 {
		t.Errorf("signed out, setting off = %d, want 401", c)
	}
	if c := r.status("bob", "GET", path, ""); c != 200 {
		t.Errorf("signed in, setting off = %d, want 200 (it behaves as a signed-in link)", c)
	}
	var v string
	if err := r.pool.QueryRow(context.Background(), `SELECT visibility FROM artifact WHERE id = $1`, id).Scan(&v); err != nil || v != "public" {
		t.Errorf("the link was changed: %q %v", v, err)
	}
	// a setting that was never set (no row) is off too
	if _, err := r.pool.Exec(context.Background(), `DELETE FROM config WHERE key = 'artifacts.public'`); err != nil {
		t.Fatal(err)
	}
	r.st.Invalidate("artifacts.public")
	if c := r.status("", "GET", path, ""); c != 401 {
		t.Errorf("signed out, setting never set = %d, want 401", c)
	}
	r.allowPublic(true)
	if c := r.status("", "GET", path, ""); c != 200 {
		t.Errorf("signed out, setting back on = %d, want 200", c)
	}
}

// The admin list: admins only, every link, never page text; revoking goes through the same DELETE as the owner's.
func TestAdminList(t *testing.T) {
	r := newRig(t, true)
	pub := r.makePublic()
	r.status("bob", "POST", "/api/v1/artifacts", pageBody("c2", "m2", "Bob's", "<p>bob secret page</p>"))

	for name, tc := range map[string]struct {
		user string
		want int
	}{"signed out": {"", 401}, "a user": {"ann", 403}, "the owner of a link": {"bob", 403}, "an admin": {"root", 200}} {
		if c := r.status(tc.user, "GET", "/api/v1/admin/artifacts", ""); c != tc.want {
			t.Errorf("%s = %d, want %d", name, c, tc.want)
		}
	}
	res, b := r.call("root", "GET", "/api/v1/admin/artifacts", "")
	if v := res.Header.Get("Cache-Control"); v != "private, no-store" {
		t.Errorf("Cache-Control = %q", v)
	}
	var got struct {
		PublicEnabled bool `json:"public_enabled"`
		Truncated     bool
		Items         []map[string]any
	}
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatalf("%v\n%s", err, b)
	}
	if !got.PublicEnabled || got.Truncated || len(got.Items) != 2 {
		t.Fatalf("list = %s", b)
	}
	for _, it := range got.Items {
		if len(it) != 6 { // id, title, owner, visibility, created_at, updated_at
			t.Errorf("fields = %v, want id, title, owner, visibility, created_at, updated_at", it)
		}
		if it["id"] == pub && (it["owner"] != "Ann Lee" || it["visibility"] != "public" || it["title"] != "Hi") {
			t.Errorf("public item = %v", it)
		}
	}
	if got.Items[0]["owner"] != "bob@example.com" { // bob has no name: an admin sees the address
		t.Errorf("newest item owner = %v", got.Items[0]["owner"])
	}
	if strings.Contains(string(b), "secret page") || strings.Contains(string(b), "script") || strings.Contains(string(b), `"content"`) {
		t.Errorf("the list holds page text: %s", b)
	}
	r.allowPublic(false)
	if _, b := r.call("root", "GET", "/api/v1/admin/artifacts", ""); !strings.Contains(string(b), `"public_enabled":false`) {
		t.Errorf("the list does not say public links are off: %s", b)
	}

	// revoke by an admin: the link stops opening for everyone, the chat stays, and the log says who
	r.allowPublic(true)
	if c := r.status("root", "DELETE", "/api/v1/artifacts/"+pub, ""); c != 200 {
		t.Fatalf("admin revoke = %d", c)
	}
	for _, u := range []string{"", "ann", "bob"} {
		if c := r.status(u, "GET", "/api/v1/artifacts/"+pub, ""); c != 401 && c != 404 {
			t.Errorf("GET after revoke as %q = %d", u, c)
		}
	}
	if c := r.status("ann", "GET", "/api/v1/artifacts/"+pub, ""); c != 404 {
		t.Errorf("GET after revoke as ann = %d, want 404", c)
	}
	if n := r.count(`SELECT count(*) FROM chat WHERE id = 'c1'`); n != 1 {
		t.Errorf("revoking removed the chat")
	}
	if n := r.count(`SELECT count(*) FROM audit_event WHERE action = 'artifact.unpublish' AND actor_id = 'root' AND target_id = $1`, pub); n != 1 {
		t.Errorf("admin revoke left %d audit events", n)
	}
}

// Making a link public (and closing it) is written to the log with the new visibility, never the page.
func TestAuditVisibility(t *testing.T) {
	r := newRig(t, true)
	id := r.publish()
	r.allowPublic(true)
	r.call("ann", "POST", "/api/v1/artifacts/"+id, `{"visibility":"public"}`)
	r.call("ann", "POST", "/api/v1/artifacts/"+id, `{"content":"<p>text only</p>"}`)
	r.call("ann", "POST", "/api/v1/artifacts/"+id, `{"visibility":"signed_in"}`)
	r.allowPublic(false)
	r.call("ann", "POST", "/api/v1/artifacts/"+id, `{"visibility":"public"}`) // refused: no event
	r.call("", "GET", "/api/v1/artifacts/"+id, "")                            // reads leave nothing

	rows, err := r.pool.Query(context.Background(), `SELECT action, meta::text FROM audit_event WHERE action LIKE 'artifact.%' ORDER BY at, id`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var a, m string
		if err := rows.Scan(&a, &m); err != nil {
			t.Fatal(err)
		}
		got = append(got, a+" "+m)
	}
	if len(got) != 4 {
		t.Fatalf("events = %q", got)
	}
	for i, want := range []string{`"visibility": "public"`, "", `"visibility": "signed_in"`} {
		e := got[i+1]
		if !strings.HasPrefix(e, "artifact.update") || (want != "" && !strings.Contains(e, want)) || (want == "" && strings.Contains(e, "visibility")) || strings.Contains(e, "text only") {
			t.Errorf("event %d = %s, want an update with %q", i, e, want)
		}
	}
}
