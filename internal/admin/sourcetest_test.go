package admin

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

const (
	spendTest = "/api/v1/configs/spend/test"
	codeTest  = "/api/v1/configs/code_interpreter/test"
)

func TestSourceTestsAdminOnly(t *testing.T) {
	e := setup(t)
	for _, p := range []string{spendTest, codeTest} {
		if code, _ := e.do("POST", p, e.user, map[string]any{}); code != http.StatusForbidden {
			t.Errorf("%s as user = %d, want 403", p, code)
		}
		if code, _ := e.do("POST", p, "", map[string]any{}); code != http.StatusUnauthorized {
			t.Errorf("%s anonymous = %d, want 401", p, code)
		}
	}
}

// raw posts as admin and returns the response body, to check it holds no secret.
func (e *env) raw(path string, body any) string {
	e.t.Helper()
	code, b := e.do("POST", path, e.admin, body)
	if code != http.StatusOK {
		e.t.Fatalf("POST %s = %d %s", path, code, b)
	}
	return string(b)
}

func TestSpendSourceTest(t *testing.T) {
	e := setup(t)
	good := e.a.DB.Config().ConnString()
	ctx := context.Background()

	// no table yet: a readable database that is not LiteLLM's
	if r := e.probe(spendTest, map[string]any{"dsn": good}); r.OK || !strings.Contains(r.Error, "not found") {
		t.Fatalf("no table = %+v", r)
	}
	e.exec(`CREATE TABLE "LiteLLM_SpendLogs" (end_user text, model text, "startTime" timestamp, spend float8, prompt_tokens int, completion_tokens int)`)
	if r := e.probe(spendTest, map[string]any{"dsn": good}); !r.OK || len(r.Checks) != 2 || !strings.Contains(r.Checks[1].Detail, "no spend rows") {
		t.Fatalf("empty table = %+v", r)
	}
	e.exec(`INSERT INTO "LiteLLM_SpendLogs" VALUES ('a', 'm', '2026-12-19 10:00', 0.1, 1, 2), ('b', 'm', '2026-12-20 09:00', 0.2, 3, 4)`)
	if r := e.probe(spendTest, map[string]any{"dsn": good}); !r.OK || r.Checks[1].Detail != "2 spend rows, latest entry 2026-12-20" {
		t.Fatalf("typed = %+v", r)
	}

	// nothing typed: the stored URL is used; nothing stored: asks for one
	if r := e.probe(spendTest, map[string]any{}); r.OK || r.Error != "Enter the database URL first" {
		t.Fatalf("nothing stored = %+v", r)
	}
	e.ok("POST", "/api/v1/configs/settings", map[string]any{"spend.source.dsn": good}, nil)
	if r := e.probe(spendTest, map[string]any{}); !r.OK {
		t.Fatalf("stored = %+v", r)
	}

	// a typed value wins over the stored one; the password never comes back
	u, _ := url.Parse(good)
	u.User = url.UserPassword(u.User.Username(), "wrong-pw-91f3")
	body := e.raw(spendTest, map[string]any{"dsn": u.String()})
	if !strings.Contains(body, "Password rejected") || strings.Contains(body, "wrong-pw-91f3") || strings.Contains(body, u.Host) {
		t.Fatalf("wrong password = %s", body)
	}
	for dsn, want := range map[string]string{
		"postgres://u:pw-77@127.0.0.1:1/x?sslmode=disable": "Host unreachable",
		"postgres://u:pw-77@%zz/x":                         "Not a valid postgres:// URL",
	} {
		if b := e.raw(spendTest, map[string]any{"dsn": dsn}); !strings.Contains(b, want) || strings.Contains(b, "pw-77") {
			t.Errorf("%s = %s, want %q", dsn, b, want)
		}
	}

	// a server that accepts and never answers runs into the timeout
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			defer c.Close()
		}
	}()
	old := sourceTestTimeout
	sourceTestTimeout = 300 * time.Millisecond
	defer func() { sourceTestTimeout = old }()
	start := time.Now()
	if r := e.probe(spendTest, map[string]any{"dsn": "postgres://u:p@" + ln.Addr().String() + "/x?sslmode=disable"}); r.OK || r.Error != "Timed out" || time.Since(start) > 3*time.Second {
		t.Fatalf("hung server = %+v after %s", r, time.Since(start))
	}

	// the audit log says a test ran and whether it passed, never the URL
	var n, passed int
	var leak bool
	if err := e.a.DB.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE meta->>'ok' = 'true'), bool_or(meta::text LIKE '%postgres%' OR meta::text LIKE '%pw-%')
		FROM audit_event WHERE action = 'spend_source.test'`).Scan(&n, &passed, &leak); err != nil || n < 8 || passed != 3 || leak {
		t.Fatalf("audit: n=%d passed=%d leak=%v err=%v", n, passed, leak, err)
	}
}

func TestCodeInterpreterTest(t *testing.T) {
	e := setup(t)
	jup := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "token jt-good" {
			http.Error(w, "Forbidden "+r.Header.Get("Authorization"), http.StatusForbidden)
			return
		}
		if r.URL.Path != "/api/status" {
			http.NotFound(w, r)
			return
		}
		io.WriteString(w, `{"started":"x","last_activity":"y","connections":0,"kernels":1}`)
	}))
	defer jup.Close()

	if r := e.probe(codeTest, map[string]any{"url": jup.URL + "/", "token": "jt-good"}); !r.OK || r.Checks[0].Detail != "reachable, 1 kernel running" {
		t.Fatalf("typed = %+v", r)
	}
	if b := e.raw(codeTest, map[string]any{"url": jup.URL, "token": "jt-wrong"}); !strings.Contains(b, "Token rejected") || strings.Contains(b, "jt-wrong") {
		t.Fatalf("wrong token = %s", b)
	}
	// stored URL and token are used when nothing is typed; a typed token wins
	e.ok("POST", "/api/v1/configs/settings", map[string]any{"code_interpreter.url": jup.URL, "code_interpreter.token": "jt-good"}, nil)
	if r := e.probe(codeTest, map[string]any{}); !r.OK {
		t.Fatalf("stored = %+v", r)
	}
	if r := e.probe(codeTest, map[string]any{"token": "jt-wrong"}); r.OK || r.Error != "Token rejected" {
		t.Fatalf("typed token = %+v", r)
	}
	if r := e.probe(codeTest, map[string]any{"url": "http://127.0.0.1:1"}); r.OK || r.Error != "Unreachable" {
		t.Fatalf("unreachable = %+v", r)
	}
	if r := e.probe(codeTest, map[string]any{"url": "http://169.254.169.254"}); r.OK || !strings.Contains(r.Error, "not allowed") {
		t.Fatalf("metadata = %+v", r)
	}
}

func TestThousands(t *testing.T) {
	for n, want := range map[int64]string{0: "0", 999: "999", 1000: "1,000", 1234567: "1,234,567", -1: "-1"} {
		if got := thousands(n); got != want {
			t.Errorf("thousands(%d) = %q, want %q", n, got, want)
		}
	}
}
