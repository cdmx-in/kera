package admin

// Test buttons of Admin > Settings > Spend and Code interpreter. Each takes the
// value typed in the form (absent = the stored one), checks it read-only with
// a short timeout and answers a probe.Result. Errors are mapped to a short
// reason: driver and HTTP error text can echo the URL or its password, so it is
// never returned or logged.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/apply"
	"github.com/cdmx-in/kera/internal/audit"
	"github.com/cdmx-in/kera/internal/probe"
)

// sourceTestTimeout bounds a whole test (connect and queries).
var sourceTestTimeout = 5 * time.Second

// testSpendSource connects to the spend database, runs SELECT 1 and checks
// that LiteLLM's spend log can be read: {dsn?}.
func (h *handler) testSpendSource(w http.ResponseWriter, r *http.Request) {
	var f struct {
		DSN *string `json:"dsn"`
	}
	if err := api.Decode(r, &f); err != nil {
		api.Fail(w, r, err)
		return
	}
	dsn := ""
	if f.DSN != nil {
		dsn = strings.TrimSpace(*f.DSN)
	} else {
		var err error
		if dsn, err = apply.ReadSecret(r.Context(), h.a.Settings, h.a.Keys, "spend.source.dsn"); err != nil {
			api.Fail(w, r, err)
			return
		}
	}
	start, res := time.Now(), &probe.Result{}
	if dsn == "" {
		res.Error = "Enter the database URL first"
		answerTest(w, r, res.Since(start))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), sourceTestTimeout)
	defer cancel()
	detail, err := checkSpendDB(ctx, dsn)
	if err != nil {
		res.Error = pgReason(ctx, err)
	} else {
		res.OK = true
		res.Checks = []probe.Check{{Name: "Database", OK: true, Detail: "connected"}, {Name: "Spend log", OK: true, Detail: detail}}
	}
	answerTest(w, r, res.Since(start))
}

// answerTest sends a test result; the audit event says whether it passed, nothing more.
func answerTest(w http.ResponseWriter, r *http.Request, res *probe.Result) {
	audit.Record(r.Context(), audit.Event{Meta: map[string]any{"ok": res.OK}})
	api.JSON(w, http.StatusOK, res)
}

// checkSpendDB answers e.g. "1,234 spend rows, latest entry 2026-12-20".
func checkSpendDB(ctx context.Context, dsn string) (string, error) {
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		return "", errBadDSN
	}
	cfg.ConnectTimeout = sourceTestTimeout
	cfg.RuntimeParams["default_transaction_read_only"] = "on"
	cfg.RuntimeParams["statement_timeout"] = "3000"
	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		return "", err
	}
	defer conn.Close(context.WithoutCancel(ctx))
	if _, err := conn.Exec(ctx, "SELECT 1"); err != nil {
		return "", err
	}
	// the columns getSpend reads; LIMIT 0 checks they exist and may be read without reading a row
	if _, err := conn.Exec(ctx, `SELECT end_user, model, "startTime", spend, prompt_tokens, completion_tokens FROM "LiteLLM_SpendLogs" LIMIT 0`); err != nil {
		return "", err
	}
	// planner estimate first: a count(*) on a big log is a full scan
	var est float64
	_ = conn.QueryRow(ctx, `SELECT reltuples FROM pg_class WHERE oid = '"LiteLLM_SpendLogs"'::regclass`).Scan(&est)
	rows := fmt.Sprintf("about %s spend rows", thousands(int64(est)))
	if est < 10000 {
		var n int64
		if err := conn.QueryRow(ctx, `SELECT count(*) FROM (SELECT 1 FROM "LiteLLM_SpendLogs" LIMIT 100000) s`).Scan(&n); err != nil {
			return "", err
		}
		rows = fmt.Sprintf("%s spend %s", thousands(n), map[bool]string{true: "row", false: "rows"}[n == 1])
		if n == 0 {
			return "no spend rows yet (chat once through LiteLLM)", nil
		}
	}
	// LiteLLM indexes startTime; statement_timeout caps it where it does not
	var latest time.Time
	if conn.QueryRow(ctx, `SELECT "startTime" FROM "LiteLLM_SpendLogs" ORDER BY "startTime" DESC LIMIT 1`).Scan(&latest) == nil {
		rows += ", latest entry " + latest.Format(time.DateOnly)
	}
	return rows, nil
}

var errBadDSN = errors.New("bad dsn")

// pgReason maps a connect or query error to a short reason without its text.
func pgReason(ctx context.Context, err error) string {
	var pg *pgconn.PgError
	var dns *net.DNSError
	switch {
	case errors.Is(err, errBadDSN):
		return "Not a valid postgres:// URL"
	case errors.As(err, &pg):
		switch pg.Code {
		case "28P01":
			return "Password rejected"
		case "28000":
			return "Login refused for this user or host (pg_hba.conf)"
		case "3D000":
			return "Database not found"
		case "42P01", "42703":
			return `Table "LiteLLM_SpendLogs" not found: is this LiteLLM's database, and has LiteLLM started once?`
		case "42501":
			return `This user may not read "LiteLLM_SpendLogs" (GRANT SELECT)`
		case "57014":
			return "Timed out"
		}
		return "The database refused the check (SQLSTATE " + pg.Code + ")"
	case ctx.Err() != nil || errors.Is(err, context.DeadlineExceeded) || isTimeout(err):
		return "Timed out"
	case errors.As(err, &dns):
		return "Host not found"
	case strings.Contains(strings.ToLower(err.Error()), "tls"):
		return "TLS failed: check sslmode in the URL"
	}
	var op *net.OpError
	if errors.As(err, &op) {
		return "Host unreachable"
	}
	return "Could not connect"
}

func isTimeout(err error) bool {
	var ne net.Error
	return errors.As(err, &ne) && ne.Timeout()
}

func thousands(n int64) string {
	s := fmt.Sprint(n)
	for i := len(s) - 3; i > 0 && s[i-1] != '-'; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return s
}

// testCodeInterpreter calls GET {url}/api/status with the Jupyter token:
// {url?, token?}.
func (h *handler) testCodeInterpreter(w http.ResponseWriter, r *http.Request) {
	var f struct {
		URL   *string `json:"url"`
		Token *string `json:"token"`
	}
	if err := api.Decode(r, &f); err != nil {
		api.Fail(w, r, err)
		return
	}
	ctx := r.Context()
	var url string
	if f.URL != nil {
		url = *f.URL
	} else {
		_ = h.a.Settings.Get(ctx, "code_interpreter.url", &url)
	}
	tok := ""
	if f.Token != nil {
		tok = *f.Token
	} else {
		var err error
		if tok, err = apply.ReadSecret(ctx, h.a.Settings, h.a.Keys, "code_interpreter.token"); err != nil {
			api.Fail(w, r, err)
			return
		}
	}
	url = strings.TrimRight(strings.TrimSpace(url), "/")
	start, res := time.Now(), &probe.Result{Via: "GET /api/status"}
	if url == "" {
		res.Error = "Enter the Jupyter URL first"
		answerTest(w, r, res.Since(start))
		return
	}
	ctx, cancel := context.WithTimeout(ctx, sourceTestTimeout)
	defer cancel()
	hdr := http.Header{}
	if tok != "" {
		hdr.Set("Authorization", "token "+tok)
	}
	status, body, err := get(ctx, probe.Client(), http.MethodGet, url+"/api/status", hdr, nil)
	res.Status = status
	switch {
	case err != nil && (ctx.Err() != nil || isTimeout(err)):
		res.Error = "Timed out"
	case err != nil && errors.Is(err, probe.ErrBlocked):
		res.Error = "Address not allowed (link-local or cloud metadata)"
	case err != nil:
		var dns *net.DNSError
		res.Error = map[bool]string{true: "Host not found", false: "Unreachable"}[errors.As(err, &dns)]
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		res.Error = "Token rejected"
	case status != http.StatusOK:
		res.Error = fmt.Sprintf("Not a Jupyter server? HTTP %d from /api/status", status)
	default:
		var st struct {
			Kernels *int `json:"kernels"`
		}
		if json.Unmarshal(body, &st) != nil || st.Kernels == nil {
			res.Error = "Answered, but not like a Jupyter server"
			break
		}
		res.OK = true
		res.Checks = []probe.Check{{Name: "Jupyter", OK: true, Detail: fmt.Sprintf("reachable, %d %s running", *st.Kernels, map[bool]string{true: "kernel", false: "kernels"}[*st.Kernels == 1])}}
	}
	answerTest(w, r, res.Since(start))
}
