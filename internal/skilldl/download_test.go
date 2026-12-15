package skilldl

import (
	"archive/zip"
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/app"
	"github.com/cdmx-in/kera/internal/config"
	"github.com/cdmx-in/kera/internal/version"
	claudeskills "github.com/cdmx-in/kera/skills"
)

var keyLike = regexp.MustCompile(`sk-[A-Za-z0-9_-]{20,}`)

func read(t *testing.T, blob []byte) map[string]string {
	t.Helper()
	zr, err := zip.NewReader(bytes.NewReader(blob), int64(len(blob)))
	if err != nil {
		t.Fatalf("not a zip: %v", err)
	}
	out := map[string]string{}
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(rc)
		rc.Close()
		out[f.Name] = string(b)
	}
	return out
}

func TestBuildRootsEveryEntryAndAddsTheVersion(t *testing.T) {
	fsys := fstest.MapFS{
		"s/SKILL.md":                      {Data: []byte("skill")},
		"s/scripts/x.py":                  {Data: []byte("print(1)")},
		"s/scripts/__pycache__/x.cpython": {Data: []byte("junk")},
		"s/scripts/test_x.py":             {Data: []byte("tests")},
	}
	blob, err := build(fsys, "s", "v9.9.9", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	got := read(t, blob)
	if len(got) != 3 || got["s/SKILL.md"] != "skill" || got["s/scripts/x.py"] != "print(1)" || got["s/VERSION"] != "v9.9.9\n" {
		t.Errorf("entries = %v", got)
	}
}

// The real skill, through the real server: no sign-in, a zip that unzips to kera-cowork/ with the files the script
// and the person need, and the version of this build.
func TestRouteIsPublicAndServesTheEmbeddedSkill(t *testing.T) {
	srv, err := api.New(config.Env{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := Mount(&app.App{Server: srv}); err != nil {
		t.Fatal(err)
	}
	h := srv.Handler()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/downloads/kera-cowork-skill.zip", nil)) // no credential
	if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "application/zip" {
		t.Fatalf("status %d, type %q", w.Code, w.Header().Get("Content-Type"))
	}
	got := read(t, w.Body.Bytes())
	for _, name := range []string{"kera-cowork/SKILL.md", "kera-cowork/reference.md", "kera-cowork/scripts/kera_cowork.py"} {
		if got[name] == "" {
			t.Errorf("%s missing from the zip (has %d entries)", name, len(got))
		}
	}
	if got["kera-cowork/VERSION"] != version.Version+"\n" {
		t.Errorf("VERSION = %q, want %q", got["kera-cowork/VERSION"], version.Version)
	}
	for name := range got {
		if !strings.HasPrefix(name, "kera-cowork/") || strings.Contains(name, "__pycache__") || strings.Contains(name, "/test_") {
			t.Errorf("unexpected entry %q", name)
		}
	}
	want, _ := claudeskills.KeraCowork.ReadFile("kera-cowork/SKILL.md")
	if got["kera-cowork/SKILL.md"] != string(want) || !strings.Contains(got["kera-cowork/SKILL.md"], "name: kera-cowork") {
		t.Error("SKILL.md in the zip is not the embedded one")
	}
	for name, text := range got {
		if keyLike.MatchString(text) {
			t.Errorf("%s holds something that looks like an API key", name)
		}
	}
	for _, p := range []string{"/downloads/other.zip", "/downloads/"} {
		w = httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", p, nil))
		if w.Header().Get("Content-Type") == "application/zip" {
			t.Errorf("%s served a zip", p)
		}
	}
}
