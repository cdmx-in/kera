// Package skilldl serves the Claude Code skill that builds and tunes Cowork scheduled tasks as a zip, so a team
// installs it with one command: `curl ... -o skill.zip && unzip -qo skill.zip -d ~/.claude/skills/`. The folder is
// embedded in the binary (skills/embed.go) and zipped when the server starts, with a VERSION file holding the
// server's version, so the skill an install hands out always matches what it runs and nothing can go stale.
//
// The route is public on purpose: the content is the open-source skill, the same on every install, so `curl` works
// without a key. It carries no key and no setting of this install.
package skilldl

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/cdmx-in/kera/internal/app"
	"github.com/cdmx-in/kera/internal/version"
	claudeskills "github.com/cdmx-in/kera/skills"
)

func init() { app.Register("skilldl", Mount) }

// Mount registers GET /downloads/kera-cowork-skill.zip.
// ponytail: one skill, one route. A second skill is another embed variable and another line here.
func Mount(a *app.App) error {
	blob, err := build(claudeskills.KeraCowork, "kera-cowork", version.Version, time.Now())
	if err != nil {
		return fmt.Errorf("skilldl: build the kera-cowork zip: %w", err)
	}
	a.Server.HandleFunc("GET /downloads/kera-cowork-skill.zip", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/zip")
		w.Header().Set("Content-Disposition", `attachment; filename="kera-cowork-skill.zip"`)
		w.Header().Set("Cache-Control", "no-cache") // an update must be seen on the next download
		http.ServeContent(w, r, "kera-cowork-skill.zip", time.Time{}, bytes.NewReader(blob))
	})
	return nil
}

// build zips the folder `root` of fsys with `root/` as the top entry (so unzipping into ~/.claude/skills/ gives
// ~/.claude/skills/<root>/SKILL.md) and adds <root>/VERSION.
func build(fsys fs.FS, root, ver string, at time.Time) ([]byte, error) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	add := func(name string, data []byte) error {
		h := &zip.FileHeader{Name: name, Method: zip.Deflate, Modified: at}
		h.SetMode(0o644)
		w, err := zw.CreateHeader(h)
		if err != nil {
			return err
		}
		_, err = w.Write(data)
		return err
	}
	err := fs.WalkDir(fsys, root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || strings.Contains(p, "__pycache__") || strings.HasPrefix(path.Base(p), "test_") {
			return err // the tests stay in the checkout: nobody installing the skill needs them
		}
		data, err := fs.ReadFile(fsys, p)
		if err != nil {
			return err
		}
		return add(p, data)
	})
	if err != nil {
		return nil, err
	}
	if err := add(root+"/VERSION", []byte(ver+"\n")); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
