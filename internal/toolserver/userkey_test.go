package toolserver

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"golang.org/x/oauth2"

	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/tools"
)

// fakeKeyAPI is an OpenAPI server whose spec and calls need a personal key.
// "ro-key" may read but not write, like a read-only key.
func fakeKeyAPI(t *testing.T) (url string, lastBearer func() string) {
	last := make(chan string, 1)
	last <- ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := r.Header.Get("Authorization")
		<-last
		last <- got
		if got != "Bearer good-key" && got != "Bearer ro-key" {
			http.Error(w, `{"error":"Invalid key"}`, http.StatusUnauthorized)
			return
		}
		switch {
		case r.URL.Path == "/openapi.json":
			_, _ = io.WriteString(w, `{"openapi":"3.0.0","paths":{
				"/me":{"get":{"operationId":"getMe"}},
				"/notes":{"post":{"operationId":"postNotes"}}}}`)
		case r.Method == http.MethodPost && got == "Bearer ro-key":
			w.WriteHeader(http.StatusForbidden)
			_, _ = io.WriteString(w, `{"error":"This key is read-only"}`)
		default:
			_, _ = io.WriteString(w, `{"name":"Ana"}`)
		}
	}))
	t.Cleanup(srv.Close)
	return srv.URL, func() string { v := <-last; last <- v; return v }
}

func (e *env) putKey(userID, serverID, key string) (int, string) {
	e.t.Helper()
	tok, _ := auth.IssueToken(e.a.Keys, userID, time.Hour)
	body, _ := json.Marshal(map[string]string{"key": key})
	req, _ := http.NewRequest(http.MethodPut, e.srv.URL+"/api/v1/tools/"+serverID+"/key", strings.NewReader(string(body)))
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	var out struct {
		Code string `json:"code"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out.Code
}

func TestUserKeyLifecycle(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	url, bearer := fakeKeyAPI(t)
	e.exec(`INSERT INTO tool_server (id, kind, name, url, auth) VALUES
		('notes', 'openapi', 'Notes', $1, '{"type":"user_key"}'),
		('hidden-notes', 'openapi', 'Hidden', $1, '{"type":"user_key"}'),
		('down', 'openapi', 'Down', 'http://127.0.0.1:1', '{"type":"user_key"}')`, url)
	e.exec(`INSERT INTO access_grant (id, resource_type, resource_id, principal_type, principal_id, permission)
		VALUES ('k1', 'tool_server', 'notes', 'user', '*', 'read'), ('k2', 'tool_server', 'down', 'user', '*', 'read')`)
	s := e.server("notes")
	ana, bo := e.user("u1"), e.user("u2")
	call := func(u *auth.User, name string) tools.Result {
		res, err := s.Execute(ctx, tools.Call{Name: name, User: u, Emit: func(tools.Event) {}})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}

	// before a key: listed so the user can connect, but no tools
	if got := e.list("u1")["notes"]; got.Authenticated || got.AuthType != "user_key" || got.Provider != "key:notes" || len(got.Functions) != 0 {
		t.Fatalf("list before %+v", got)
	}
	if res := call(ana, "getMe"); !res.IsError || !strings.Contains(res.Content, "connect Notes first") {
		t.Fatalf("execute before %+v", res)
	}

	// refused keys store nothing
	for _, c := range []struct {
		id, key string
		status  int
		code    string
	}{
		{"notes", "wrong-key", 400, "key_rejected"},
		{"notes", "  ", 400, "bad_key"},
		{"notes", "good-key\nX-Evil: 1", 400, "bad_key"},
		{"notes", strings.Repeat("a", maxKey+1), 400, "bad_key"},
		{"hidden-notes", "good-key", 404, "not_found"}, // no grant
		{"mcp:fake", "good-key", 404, "not_found"},     // not a user_key server
		{"down", "good-key", 409, "server_unavailable"},
	} {
		if status, code := e.putKey("u1", c.id, c.key); status != c.status || code != c.code {
			t.Errorf("put %s %q: %d %q, want %d %q", c.id, c.key[:min(len(c.key), 20)], status, code, c.status, c.code)
		}
	}
	if e.tokenRows("u1") != 0 {
		t.Fatal("a refused key was stored")
	}

	// an accepted key is stored encrypted (surrounding space trimmed) and sent as the user's Bearer
	if status, _ := e.putKey("u1", "notes", " good-key\n"); status != 200 || e.tokenRows("u1") != 1 {
		t.Fatalf("put good key: %d rows %d", status, e.tokenRows("u1"))
	}
	var enc []byte
	_ = e.a.DB.QueryRow(ctx, `SELECT token_enc FROM oauth_token WHERE user_id = 'u1' AND provider = 'key:notes'`).Scan(&enc)
	if len(enc) == 0 || strings.Contains(string(enc), "good-key") {
		t.Fatalf("key not stored encrypted: %q", enc)
	}
	if got := e.list("u1")["notes"]; !got.Authenticated || got.ConnectedAt == 0 || len(got.Functions) != 2 {
		t.Fatalf("list after %+v", got)
	}
	if res := call(ana, "getMe"); res.IsError || !strings.Contains(res.Content, "Ana") || bearer() != "Bearer good-key" {
		t.Fatalf("call %+v bearer %q", res, bearer())
	}

	// another user does not get it
	if e.list("u2")["notes"].Authenticated {
		t.Fatal("another user sees the key")
	}
	if res := call(bo, "getMe"); !res.IsError || !strings.Contains(res.Content, "connect Notes first") {
		t.Fatalf("u2 execute %+v", res)
	}

	// replacing the key takes effect at once, and a refused write keeps the server's own words
	if status, _ := e.putKey("u1", "notes", "ro-key"); status != 200 || e.tokenRows("u1") != 1 {
		t.Fatalf("replace: %d", status)
	}
	if res := call(ana, "postNotes"); !res.IsError || !strings.Contains(res.Content, "This key is read-only") || bearer() != "Bearer ro-key" {
		t.Fatalf("read-only write %+v", res)
	}

	// disconnect is the OAuth session route
	tok, _ := auth.IssueToken(e.a.Keys, "u1", time.Hour)
	req, _ := http.NewRequest(http.MethodDelete, e.srv.URL+"/api/v1/oauth/clients/key:notes/session", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("disconnect %v %v", resp, err)
	}
	resp.Body.Close()
	if e.tokenRows("u1") != 0 {
		t.Fatal("key kept after disconnect")
	}
	if specs, _ := s.Tools(ctx, ana); specs != nil {
		t.Fatal("tools still listed after disconnect (cache not dropped)")
	}
}

// An MCP server takes the pasted key the same way.
func TestUserKeyMCP(t *testing.T) {
	e := setup(t)
	e.mcp.setToken("mcp-key")
	e.exec(`INSERT INTO tool_server (id, kind, name, url, auth) VALUES ('wiki', 'mcp', 'Wiki', $1, '{"type":"user_key"}')`, e.mcp.URL)
	e.exec(`INSERT INTO access_grant (id, resource_type, resource_id, principal_type, principal_id, permission)
		VALUES ('k3', 'tool_server', 'wiki', 'user', '*', 'read')`)
	s := e.server("wiki")
	if status, code := e.putKey("u1", "wiki", "nope"); status != 400 || code != "key_rejected" {
		t.Fatalf("wrong key: %d %q", status, code)
	}
	if status, _ := e.putKey("u1", "wiki", "mcp-key"); status != 200 {
		t.Fatalf("put: %d", status)
	}
	res, err := s.Execute(context.Background(), tools.Call{Name: "echo", Args: json.RawMessage(`{"text":"hi"}`), User: e.user("u1"), Emit: func(tools.Event) {}})
	if err != nil || res.IsError || res.Content != "hi" {
		t.Fatalf("execute %+v %v", res, err)
	}
	if _, _, h, _ := e.mcp.stats(); h.Get("Authorization") != "Bearer mcp-key" {
		t.Fatalf("bearer %q", h.Get("Authorization"))
	}
}

// A key the server no longer accepts (rotated or revoked) is listed as rejected,
// not Connected, and a new key puts it right.
func TestUserKeyRotated(t *testing.T) {
	e := setup(t)
	url, _ := fakeKeyAPI(t)
	e.exec(`INSERT INTO tool_server (id, kind, name, url, auth) VALUES ('notes', 'openapi', 'Notes', $1, '{"type":"user_key"}')`, url)
	e.exec(`INSERT INTO access_grant (id, resource_type, resource_id, principal_type, principal_id, permission)
		VALUES ('k1', 'tool_server', 'notes', 'user', '*', 'read')`)
	e.server("notes") // load the rows
	if status, _ := e.putKey("u1", "notes", "good-key"); status != 200 {
		t.Fatalf("put good key: %d", status)
	}
	if got := e.list("u1")["notes"]; !got.Authenticated || got.Rejected {
		t.Fatalf("working key %+v", got)
	}
	// the owner rotates the key at the service: what we hold is now refused
	if err := e.m.oauth.Save(context.Background(), "u1", "key:notes", &oauth2.Token{AccessToken: "old-key"}); err != nil {
		t.Fatal(err)
	}
	e.m.forget("u1", "key:notes")
	if got := e.list("u1")["notes"]; got.Authenticated || !got.Rejected || got.ConnectedAt != 0 || got.Error != "" {
		t.Fatalf("rotated key %+v", got)
	}
	if status, _ := e.putKey("u1", "notes", "good-key"); status != 200 {
		t.Fatalf("put new key: %d", status)
	}
	if got := e.list("u1")["notes"]; !got.Authenticated || got.Rejected {
		t.Fatalf("new key %+v", got)
	}
}
