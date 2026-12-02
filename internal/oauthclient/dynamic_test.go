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

// A provider with client_id "dynamic": Connect registers a client, and that
// grant's exchange, refresh and revoke name it in the body, never in a Basic
// header (a client without a secret).
func TestDynamicClient(t *testing.T) {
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
	registered := make(chan map[string]any, 10)
	var as *httptest.Server
	as = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/oauth-authorization-server":
			_, _ = io.WriteString(w, `{"registration_endpoint":"`+as.URL+`/register"}`)
			return
		case "/register":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			registered <- body
			w.WriteHeader(http.StatusCreated)
			_, _ = io.WriteString(w, `{"client_id":"reg-1"}`)
			return
		}
		_ = r.ParseForm()
		calls <- call{r.URL.Path, r.Header.Get("Authorization"), r.PostForm}
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/token" { // expires inside the refresh window, so the first use refreshes
			_, _ = io.WriteString(w, `{"access_token":"at","refresh_token":"rt","token_type":"Bearer","expires_in":60}`)
		}
	}))
	t.Cleanup(as.Close)

	oc := For(a)
	exec := func(q string, args ...any) {
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO "user" (id, name, email, role) VALUES ('u1', 'Ana', 'ana@example.com', 'user')`)
	exec(`INSERT INTO oauth_provider (id, authorization_endpoint, token_endpoint, revocation_endpoint, client_id, pkce)
		VALUES ('mcp:pub', $1, $2, $3, $4, false)`, as.URL+"/authorize", as.URL+"/token", as.URL+"/revoke", DynamicClientID)
	const clientID = "reg-1"

	// browser flow: PKCE even though the row has it off
	jar, _ := cookiejar.New(nil)
	session, _ := auth.IssueToken(keys, "u1", time.Hour)
	base, _ := url.Parse(srv.URL)
	jar.SetCookies(base, []*http.Cookie{{Name: auth.CookieName, Value: session, Path: "/"}})
	browser := &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := browser.Get(srv.URL + "/oauth/clients/mcp:pub/authorize")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	loc, _ := url.Parse(resp.Header.Get("Location"))
	select {
	case body := <-registered:
		want := []any{srv.URL + "/oauth/clients/mcp:pub/callback"}
		if body["token_endpoint_auth_method"] != "none" || !reflect.DeepEqual(body["redirect_uris"], want) {
			t.Fatalf("registration %v", body)
		}
	default:
		t.Fatal("no registration")
	}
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
