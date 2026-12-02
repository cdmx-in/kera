package oauthclient

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/app"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/config"
	"github.com/cdmx-in/kera/internal/secret"
	"github.com/cdmx-in/kera/internal/settings"
	"github.com/cdmx-in/kera/internal/testdb"
)

// A provider whose client_id is Kera's own metadata URL and has no secret:
// the document is public, and exchange, refresh and revoke name the client in
// the body, never in a Basic header.
func TestPublicClient(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	keys, err := secret.Derive(strings.Repeat("k", 32))
	if err != nil {
		t.Fatal(err)
	}
	var root http.Handler
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { root.ServeHTTP(w, r) }))
	t.Cleanup(srv.Close)
	cfg := config.Env{PublicURL: srv.URL}
	s, err := api.New(cfg, pool)
	if err != nil {
		t.Fatal(err)
	}
	st := settings.New(pool)
	a := &app.App{Env: cfg, DB: pool, Keys: keys, Settings: st, Server: s, Auth: auth.New(pool, keys, st, false)}
	if err := Mount(a); err != nil {
		t.Fatal(err)
	}
	root = s.Handler()

	type call struct {
		path, authz string
		form        url.Values
	}
	calls := make(chan call, 10)
	as := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		calls <- call{r.URL.Path, r.Header.Get("Authorization"), r.PostForm}
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/token" { // expires inside the refresh window, so the first use refreshes
			_, _ = io.WriteString(w, `{"access_token":"at","refresh_token":"rt","token_type":"Bearer","expires_in":60}`)
		}
	}))
	t.Cleanup(as.Close)

	oc := For(a)
	clientID := srv.URL + "/oauth/clients/mcp:pub/metadata.json"
	if got := oc.MetadataURL("mcp:pub"); got != clientID {
		t.Fatalf("MetadataURL %s", got)
	}
	exec := func(q string, args ...any) {
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO "user" (id, name, email, role) VALUES ('u1', 'Ana', 'ana@example.com', 'user')`)
	add := `INSERT INTO oauth_provider (id, authorization_endpoint, token_endpoint, revocation_endpoint, client_id, pkce, options)
		VALUES ($1, $2, $3, $4, $5, false, $6)`
	exec(add, "mcp:pub", as.URL+"/authorize", as.URL+"/token", as.URL+"/revoke", clientID, `{}`)
	exec(add, "registered", as.URL+"/authorize", as.URL+"/token", "", "cid", `{}`)
	exec(add, "copycat", as.URL+"/authorize", as.URL+"/token", "", clientID, `{}`)
	exec(add, "signin", as.URL+"/authorize", as.URL+"/token", "", srv.URL+"/oauth/clients/signin/metadata.json", `{"login": true}`)

	// the document is public, and only for a provider that names it as its client id
	resp, err := http.Get(clientID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&doc)
	resp.Body.Close()
	want := map[string]any{"client_id": clientID, "client_name": "Kera", "client_uri": srv.URL,
		"redirect_uris": []any{srv.URL + "/oauth/clients/mcp:pub/callback"}, "grant_types": []any{"authorization_code", "refresh_token"},
		"response_types": []any{"code"}, "token_endpoint_auth_method": "none"}
	if resp.StatusCode != http.StatusOK || !reflect.DeepEqual(doc, want) {
		t.Fatalf("metadata %d %v", resp.StatusCode, doc)
	}
	for _, id := range []string{"registered", "copycat", "signin", "ghost"} {
		resp, err := http.Get(oc.MetadataURL(id))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Errorf("metadata of %s: %d", id, resp.StatusCode)
		}
	}

	// browser flow: PKCE even though the row has it off
	jar, _ := cookiejar.New(nil)
	session, _ := auth.IssueToken(keys, "u1", time.Hour)
	base, _ := url.Parse(srv.URL)
	jar.SetCookies(base, []*http.Cookie{{Name: auth.CookieName, Value: session, Path: "/"}})
	browser := &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err = browser.Get(srv.URL + "/oauth/clients/mcp:pub/authorize")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	loc, _ := url.Parse(resp.Header.Get("Location"))
	if q := loc.Query(); q.Get("client_id") != clientID || q.Get("code_challenge") == "" {
		t.Fatalf("authorize %s", loc)
	}
	resp, err = browser.Get(srv.URL + "/oauth/clients/mcp:pub/callback?code=c1&state=" + url.QueryEscape(loc.Query().Get("state")))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	public := func(what, path string) url.Values {
		t.Helper()
		select {
		case c := <-calls:
			if c.path != path || c.authz != "" || c.form.Get("client_id") != clientID || c.form.Has("client_secret") {
				t.Fatalf("%s: %s authz %q form %v", what, c.path, c.authz, c.form)
			}
			return c.form
		default:
			t.Fatalf("%s: no request", what)
			return nil
		}
	}
	if f := public("exchange", "/token"); f.Get("code_verifier") == "" || f.Get("grant_type") != "authorization_code" {
		t.Fatalf("exchange form %v", f)
	}
	if tok, err := oc.AccessToken(ctx, "u1", "mcp:pub"); err != nil || tok != "at" {
		t.Fatalf("access token %q %v", tok, err)
	}
	if f := public("refresh", "/token"); f.Get("grant_type") != "refresh_token" {
		t.Fatalf("refresh form %v", f)
	}
	if err := oc.Disconnect(ctx, "u1", "mcp:pub"); err != nil {
		t.Fatal(err)
	}
	if f := public("revoke", "/revoke"); f.Get("token") != "rt" {
		t.Fatalf("revoke form %v", f)
	}

	// a client with a secret is as before
	enc, _ := keys.EncryptString("shh")
	exec(`UPDATE oauth_provider SET client_secret_enc = $1, client_id = 'cid' WHERE id = 'mcp:pub'`, enc)
	p, err := oc.Provider(ctx, "mcp:pub")
	if err != nil || p.PKCE || p.Conf.Endpoint.AuthStyle != 0 {
		t.Fatalf("confidential provider %+v %v", p, err)
	}
	if err := oc.revoke(ctx, p, stored{AccessToken: "at"}); err != nil {
		t.Fatal(err)
	}
	if c := <-calls; !strings.HasPrefix(c.authz, "Basic ") || c.form.Has("client_id") {
		t.Fatalf("confidential revoke authz %q form %v", c.authz, c.form)
	}
}
