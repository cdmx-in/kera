package skills

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/app"
	"github.com/cdmx-in/kera/internal/audit"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/config"
	"github.com/cdmx-in/kera/internal/ids"
	"github.com/cdmx-in/kera/internal/secret"
	"github.com/cdmx-in/kera/internal/settings"
	"github.com/cdmx-in/kera/internal/testdb"
)

// Skill events name the skill (a deleted one is only an id otherwise) and say which switches changed, from
// what to what; the skill's text never reaches the log.
func TestAuditSkills(t *testing.T) {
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
	a := &app.App{DB: pool, Keys: keys, Settings: st, Server: s, Auth: auth.New(pool, keys, st, false)}
	if err := Mount(a); err != nil {
		t.Fatal(err)
	}
	if err := audit.Mount(a); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(s.Handler())
	t.Cleanup(srv.Close)
	admin := ids.New()
	if _, err := pool.Exec(ctx, `INSERT INTO "user" (id, name, email, role) VALUES ($1, 'boss', 'boss@example.com', 'admin')`, admin); err != nil {
		t.Fatal(err)
	}
	tok, _ := auth.IssueToken(keys, admin, time.Hour)
	call := func(method, path, ctype string, body []byte) []byte {
		t.Helper()
		req, _ := http.NewRequest(method, srv.URL+path, bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Content-Type", ctype)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var b bytes.Buffer
		_, _ = b.ReadFrom(resp.Body)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s %s = %d %s", method, path, resp.StatusCode, b.String())
		}
		return b.Bytes()
	}

	const text = "Use the secret handshake."
	var zb, form bytes.Buffer
	zw := zip.NewWriter(&zb)
	f, _ := zw.Create("review/SKILL.md")
	_, _ = f.Write([]byte("---\nname: code-review\ndescription: Reviews code.\n---\n" + text))
	_ = zw.Close()
	mw := multipart.NewWriter(&form)
	fw, _ := mw.CreateFormFile("file", "review.zip")
	_, _ = fw.Write(zb.Bytes())
	_ = mw.Close()
	var imported struct{ Results []Result }
	_ = json.Unmarshal(call("POST", "/api/v1/skills/import", mw.FormDataContentType(), form.Bytes()), &imported)
	id := imported.Results[0].ID
	call("POST", "/api/v1/skills/id/"+id+"/update", "application/json", []byte(`{"enabled": false, "lazy": true}`))
	call("DELETE", "/api/v1/skills/id/"+id+"/delete", "", nil)

	rows, err := pool.Query(ctx, `SELECT action || ' ' || target_id || ' ' || target_label || ' ' || meta::text, row_to_json(a)::text FROM audit_event a ORDER BY at, id`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var short, whole string
		if err := rows.Scan(&short, &whole); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(whole, "handshake") {
			t.Fatalf("an audit row holds the skill's text: %s", whole)
		}
		got = append(got, short)
	}
	want := []string{
		`skill.import ` + id + ` code-review {"skills": ["code-review"]}`,
		`skill.update ` + id + ` code-review {"changes": {"enabled": {"to": false, "from": true}}}`, // lazy was already on
		`skill.delete ` + id + ` code-review {}`,
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("events:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}
