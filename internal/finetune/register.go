package finetune

import (
	"archive/tar"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/models"
	"github.com/cdmx-in/kera/internal/provider"
)

// artifactError is a failure that is the upload's fault (not a GGUF, an archive that cannot be read or climbs out of its
// directory, files missing): the job fails with the code bad_artifact.
type artifactError struct{ err error }

func (e *artifactError) Error() string { return e.err.Error() }
func (e *artifactError) Unwrap() error { return e.err }

func badArtifact(err error) error {
	if err == nil {
		return nil
	}
	return &artifactError{err}
}

// errStopped is the end of work that a person stopped (cancel): the state is already written.
var errStopped = errors.New("the fine-tune was stopped")

func (s *Service) ollama(c models.Connection) (*provider.OllamaAdmin, error) {
	h := map[string][]string{}
	for k, v := range c.Headers {
		h[k] = []string{v}
	}
	return provider.NewOllamaAdmin(provider.Config{BaseURL: c.BaseURL, APIKey: c.APIKey, Headers: h, HTTP: s.HTTP})
}

// startBackground registers the uploaded model and evaluates it, in the background. Cancelling the job stops it.
func (s *Service) startBackground(id string) {
	s.background(id, func(ctx context.Context) error { return s.work(ctx, id) })
}

// background runs f for a job, which stops when the job is cancelled; an error ends the job as failed.
func (s *Service) background(id string, f func(ctx context.Context) error) {
	ctx, cancel := context.WithCancel(s.base)
	s.mu.Lock()
	s.cancels[id] = cancel
	s.mu.Unlock()
	s.wg.Go(func() {
		defer func() {
			cancel()
			s.mu.Lock()
			delete(s.cancels, id)
			delete(s.lastEvent, id)
			s.mu.Unlock()
		}()
		err := f(ctx)
		switch {
		case err == nil || errors.Is(err, errStopped):
		case ctx.Err() != nil && s.base.Err() == nil: // cancelled by an admin: the state is written
		case s.base.Err() != nil: // shutting down: the restart sweep marks the job failed
		default:
			slog.Warn("finetune: job failed", "job", id, "err", err)
			code := ""
			var ae *artifactError
			if errors.As(err, &ae) {
				code = "bad_artifact"
			}
			if ferr := s.failWith(context.WithoutCancel(ctx), id, clip(err.Error(), 500), code, stUploading, stRegistering, stEvaluating); ferr != nil {
				slog.Warn("finetune: mark failed", "job", id, "err", ferr)
			}
		}
	})
}

// stopWork stops the background work of a job, if there is any.
func (s *Service) stopWork(id string) {
	s.mu.Lock()
	cancel := s.cancels[id]
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (s *Service) work(ctx context.Context, id string) error {
	j, err := s.getRec(ctx, id)
	if err != nil {
		return err
	}
	u, err := s.LoadUser(ctx, j.CreatedBy)
	if err != nil || u == nil {
		return errors.New("the admin who started this fine-tune is no longer there, so the tuned model cannot be tested as them")
	}
	modelID, err := s.register(ctx, j)
	s.removeStaged(id) // the file has done its job, whatever came of it
	if err != nil {
		return err
	}
	// A failed evaluation keeps the registered model (the job is failed, with its name, and Evaluate can try again; deleting
	// the job removes the model). A cancel is different: nobody wants the model, so it goes, safely.
	err = s.evaluate(ctx, j, u, modelID)
	if err == nil || s.base.Err() != nil {
		return err
	}
	if errors.Is(err, errStopped) || ctx.Err() != nil {
		if note := s.discardModel(ctx, j.ID); note != "" {
			s.noteError(j.ID, note)
		}
		return err
	}
	return fmt.Errorf("%w. The tuned model is registered: press Evaluate to ask the test questions again", err)
}

// reevaluate asks the test questions again of a model that is already registered.
func (s *Service) reevaluate(ctx context.Context, id string, u *auth.User) error {
	j, err := s.getRec(ctx, id)
	if err != nil {
		return err
	}
	return s.evaluate(ctx, j, u, j.ModelID)
}

// noteError adds a sentence to a job's error, whatever its status.
func (s *Service) noteError(id, note string) {
	_, _ = s.DB.Exec(context.WithoutCancel(s.base), `UPDATE finetune_job SET error = CASE WHEN error = '' THEN $2 ELSE error || ' ' || $2 END, updated_at = now() WHERE id = $1`, id, sentence(clip(note, 400)))
}

// discardModel removes the model a job registered (see discard) and, when it is gone, makes the job forget its name. It
// returns the sentence for the admin when the model could not be removed.
func (s *Service) discardModel(ctx context.Context, id string) string {
	j, err := s.getRec(context.WithoutCancel(ctx), id)
	if err != nil {
		return ""
	}
	return s.discardRec(ctx, j)
}

// discardRec is discardModel for a job already read (a job that is about to be deleted cannot be read after).
func (s *Service) discardRec(ctx context.Context, j rec) string {
	ctx = context.WithoutCancel(ctx)
	s.cancelRuns(ctx, j.ID)
	if j.ModelName == "" {
		return ""
	}
	conn, err := s.Conn(ctx)
	if err != nil {
		return keptNote(j.ModelName, err)
	}
	ol, err := s.ollama(conn)
	if err != nil {
		return keptNote(j.ModelName, err)
	}
	if note := s.discard(ctx, ol, j.ModelID, j.ModelName, false); note != "" {
		return note
	}
	_, _ = s.DB.Exec(ctx, `UPDATE finetune_job SET model_name = '', model_id = '', updated_at = now() WHERE id = $1`, j.ID)
	return ""
}

// say is a status line for the page; a job that is no longer in from is over, and the work with it.
func (s *Service) say(ctx context.Context, id, phase, msg string, from ...string) error {
	tag, err := s.DB.Exec(ctx, `UPDATE finetune_job SET phase = $2, message = $3, updated_at = now() WHERE id = $1 AND status = ANY($4)`, id, phase, clip(msg, 300), from)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errStopped
	}
	return nil
}

var slugBad = regexp.MustCompile(`[^a-z0-9]+`)

// slug is a job name as part of a model name.
func slug(name string) string {
	s := strings.Trim(slugBad.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if len(s) > 24 {
		s = strings.Trim(s[:24], "-")
	}
	if s == "" {
		s = "model"
	}
	return s
}

// modelIDOf is the id the registry gives a model of this connection. Ollama lists a model with its tag ("name:latest"),
// and the registry's id is that listing: a model row or an allowlist entry for the bare name would match nothing.
func modelIDOf(c models.Connection, name string) string {
	if !strings.Contains(name, ":") {
		name += ":latest"
	}
	if c.Prefix == "" {
		return name
	}
	return c.Prefix + "." + name
}

// pickName finds kera-<slug>-<n> that nothing uses: not Ollama, not a model row, not another job. It never takes a
// name that exists, so an existing model is never overwritten.
func (s *Service) pickName(ctx context.Context, ol *provider.OllamaAdmin, c models.Connection, j rec) (string, error) {
	names, err := ol.Models(ctx)
	if err != nil {
		return "", fmt.Errorf("listing the models in Ollama: %w", err)
	}
	for n := 1; n < 1000; n++ {
		name := fmt.Sprintf("kera-%s-%d", slug(j.Name), n)
		var used bool
		if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM model WHERE id IN ($1, $2)) OR EXISTS (SELECT 1 FROM finetune_job WHERE model_name = $3)`,
			modelIDOf(c, name), strings.TrimSuffix(modelIDOf(c, name), ":latest"), name).Scan(&used); err != nil {
			return "", err
		}
		if used || provider.OllamaHas(names, name) {
			continue
		}
		tag, err := s.DB.Exec(ctx, `UPDATE finetune_job SET model_name = $2 WHERE id = $1 AND status = 'registering'`, j.ID, name)
		if isUnique(err) {
			continue
		}
		if err != nil {
			return "", err
		}
		if tag.RowsAffected() == 0 {
			return "", errStopped
		}
		return name, nil
	}
	return "", errors.New("no free model name was found")
}

// register puts the uploaded model into Ollama. Order matters: the base model is pulled if it is missing; the model
// row is written hidden BEFORE Ollama creates the model, because an Ollama model without a row is visible to everyone
// when models.base_public is on; then the blob and the create. It returns the id of the model in the registry.
func (s *Service) register(ctx context.Context, j rec) (string, error) {
	stu, ok := studentByID(j.Student)
	if !ok {
		return "", errors.New("the student model is not in the list any more")
	}
	conn, err := s.Conn(ctx)
	if err != nil {
		return "", err
	}
	ol, err := s.ollama(conn)
	if err != nil {
		return "", err
	}
	names, err := ol.Models(ctx)
	if err != nil {
		return "", fmt.Errorf("Ollama is not reachable: %w", err)
	}
	if !provider.OllamaHas(names, stu.OllamaBase) {
		if err := s.say(ctx, j.ID, "register", "pulling base model "+stu.OllamaBase, stRegistering); err != nil {
			return "", err
		}
		// a base model that Kera pulls itself is hidden like the tuned one: on an install where base models are public it
		// would otherwise appear for everyone. One that was already there is left as it is.
		baseID := modelIDOf(conn, stu.OllamaBase)
		hidBase, err := s.hideBase(ctx, conn, baseID, stu.OllamaBase)
		if err != nil {
			return "", err
		}
		s.Invalidate()
		var last time.Time
		err = ol.Pull(ctx, stu.OllamaBase, func(status string, done, total int64) {
			if time.Since(last) < 2*time.Second {
				return
			}
			last = time.Now()
			msg := "pulling base model " + stu.OllamaBase
			if total > 0 {
				msg += fmt.Sprintf(": %d%%", done*100/total)
			}
			_ = s.say(ctx, j.ID, "register", msg, stRegistering)
		})
		if err != nil {
			perr := fmt.Errorf("pulling the base model %s: %w", stu.OllamaBase, err)
			if hidBase {
				var oe *provider.OllamaError
				if note := s.discard(ctx, ol, baseID, stu.OllamaBase, !errors.As(err, &oe)); note != "" {
					perr = fmt.Errorf("%w. %s", perr, note)
				}
			}
			return "", perr
		}
		s.Invalidate()
	}
	if err := s.say(ctx, j.ID, "register", "registering the tuned model in Ollama", stRegistering); err != nil {
		return "", err
	}
	name, err := s.pickName(ctx, ol, conn, j)
	if err != nil {
		return "", err
	}
	id := modelIDOf(conn, name)
	// hidden first
	if err := s.hide(ctx, conn, id, j); err != nil {
		return "", err
	}
	if _, err := s.DB.Exec(ctx, `UPDATE finetune_job SET model_id = $2 WHERE id = $1`, j.ID, id); err != nil {
		return "", err
	}
	s.Invalidate()
	// after a create that was tried, a model that is not listed may still appear (the create may finish on Ollama's side),
	// unless Ollama itself answered no: then the row is kept unless a listed model was deleted
	abort := func(err error, created bool) (string, error) {
		var oe *provider.OllamaError
		if note := s.discard(ctx, ol, id, name, created && !errors.As(err, &oe)); note != "" {
			err = fmt.Errorf("%w. %s", err, note)
		}
		return "", err
	}

	files, err := s.blobs(ctx, ol, j)
	if err != nil {
		return abort(err, false)
	}
	spec := provider.OllamaCreate{Name: name}
	if j.AdapterOnly {
		spec.From, spec.Adapters = stu.OllamaBase, files
	} else {
		// a merged model has no parent to inherit from: it gets the base model's template, system prompt and parameters
		sh, err := ol.Show(ctx, stu.OllamaBase)
		if err != nil {
			return abort(fmt.Errorf("reading the base model %s: %w", stu.OllamaBase, err), false)
		}
		spec.Files, spec.Template, spec.System, spec.Parameters = files, sh.Template, sh.System, sh.Parameters
	}
	if err := ol.Create(ctx, spec, nil); err != nil {
		return abort(fmt.Errorf("Ollama could not create the model: %w", err), true)
	}
	s.Invalidate()
	if err := s.say(ctx, j.ID, "register", "", stRegistering); err != nil {
		return "", err
	}
	return id, nil
}

func keptNote(name string, err error) string {
	return "The model " + name + " could not be checked or removed in Ollama (" + clip(err.Error(), 120) + "): remove it from Ollama by hand (ollama rm " + name + "). Its hidden entry in Models was kept, so nobody can see it meanwhile."
}

// discard removes a model this job made: the model in Ollama, then its hidden row. The row is deleted ONLY when the model
// is confirmed gone: a row removed while the model is still there would make it visible to everyone on an install where
// base models are public. When that cannot be confirmed (Ollama is unreachable) the row stays and the answer is a
// sentence for the admin; "" means done. strict is for after a create or pull whose outcome is not known: then a model
// that is not listed may still appear, so the row goes only when a listed model was deleted.
func (s *Service) discard(ctx context.Context, ol *provider.OllamaAdmin, id, name string, strict bool) string {
	ctx = context.WithoutCancel(ctx)
	names, err := ol.Models(ctx)
	if err != nil {
		return keptNote(name, err)
	}
	if provider.OllamaHas(names, name) {
		if err := ol.Delete(ctx, name); err != nil {
			return keptNote(name, err)
		}
	} else if strict {
		return "The model " + name + " is not in Ollama's list, but its creation was interrupted and may still finish: its hidden entry in Models was kept. If the model shows up, remove it from Ollama by hand (ollama rm " + name + ")."
	}
	_, _ = s.DB.Exec(ctx, `DELETE FROM model WHERE id = $1 AND hidden`, id)
	s.Invalidate()
	return ""
}

// hideBase writes a hidden row for a base model Kera is about to pull; false when a row was already there.
func (s *Service) hideBase(ctx context.Context, c models.Connection, id, name string) (bool, error) {
	var conn *string
	if !c.Implicit {
		conn = &c.ID
	}
	tag, err := s.DB.Exec(ctx, `INSERT INTO model (id, connection_id, name, description, hidden, active) VALUES ($1, $2, $3, $4, true, true) ON CONFLICT (id) DO NOTHING`,
		id, conn, name, "Base model "+name+", pulled for a fine-tune: hidden. Show it under Admin > Models if you want people to use it.")
	if err != nil {
		return false, fmt.Errorf("writing the hidden row of the base model: %w", err)
	}
	return tag.RowsAffected() > 0, nil
}

// hide writes the hidden override row of the new model, and lets the connection's own allowlist (model_ids) include it
// when it has one: without that the model would not be found, even by the evaluation.
func (s *Service) hide(ctx context.Context, c models.Connection, id string, j rec) error {
	var conn *string
	if !c.Implicit {
		conn = &c.ID
	}
	_, err := s.DB.Exec(ctx, `INSERT INTO model (id, connection_id, name, description, hidden, active)
		VALUES ($1, $2, $3, $4, true, true)`, id, conn, "Fine-tuned: "+clip(j.Name, 100),
		"Fine-tuned model "+id+": hidden until an admin deploys it (Admin > Fine-tuning).")
	if err != nil {
		return fmt.Errorf("writing the hidden model row: %w", err)
	}
	if !c.Implicit && len(c.ModelIDs) > 0 {
		// ponytail: the connection's model_ids stays after the job is deleted; a config file that manages the
		// connection can drop the entry again on its next apply, and then the model disappears until it is added back.
		name := strings.TrimPrefix(id, c.Prefix+".")
		if _, err := s.DB.Exec(ctx, `UPDATE connection SET model_ids = array_append(model_ids, $2) WHERE id = $1 AND NOT ($2 = ANY(model_ids))`, c.ID, name); err != nil {
			return err
		}
	}
	return nil
}

// blobs sends the uploaded file or files to Ollama as blobs and returns the file names to create the model from.
func (s *Service) blobs(ctx context.Context, ol *provider.OllamaAdmin, j rec) (map[string]string, error) {
	file := s.artifactPath(j.ID)
	if !j.AdapterOnly {
		if err := checkMagic(file, "GGUF"); err != nil {
			return nil, badArtifact(err)
		}
		d, err := ol.PushBlob(ctx, file, "sha256:"+j.ArtifactSHA)
		if err != nil {
			return nil, fmt.Errorf("sending the model to Ollama: %w", err)
		}
		return map[string]string{"model.gguf": d}, nil
	}
	dir := filepath.Join(s.stagingDir(j.ID), "adapter")
	if err := untar(file, dir, s.maxAdapter); err != nil {
		return nil, badArtifact(err)
	}
	out := map[string]string{}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		d, err := ol.PushBlob(ctx, filepath.Join(dir, e.Name()), "")
		if err != nil {
			return nil, fmt.Errorf("sending the adapter to Ollama: %w", err)
		}
		out[e.Name()] = d
	}
	if out["adapter_config.json"] == "" || out["adapter_model.safetensors"] == "" {
		return nil, badArtifact(errors.New("the adapter archive needs adapter_config.json and adapter_model.safetensors"))
	}
	return out, nil
}

func checkMagic(path, magic string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	b := make([]byte, len(magic))
	if _, err := io.ReadFull(f, b); err != nil || string(b) != magic {
		return fmt.Errorf("the uploaded file is not a %s file", magic)
	}
	return nil
}

// untar unpacks an adapter archive into dir: regular files only, by their base name, and only the two kinds a LoRA
// adapter has (adapter_config.json and *.safetensors), up to limit bytes in all. Anything else is ignored; a path that
// climbs out is refused.
func untar(archive, dir string, limit int64) error {
	f, err := os.Open(archive)
	if err != nil {
		return err
	}
	defer f.Close()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tr := tar.NewReader(f)
	var total int64
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("the adapter archive cannot be read: %w", err)
		}
		if strings.Contains(h.Name, "..") {
			return errors.New("the adapter archive has a path that leaves its directory")
		}
		base := path.Base(h.Name)
		if h.Typeflag != tar.TypeReg || !(base == "adapter_config.json" || strings.HasSuffix(base, ".safetensors")) {
			continue
		}
		// the file keeps its base name; a second file of the same name is refused rather than overwritten
		dst := filepath.Join(dir, base)
		if _, err := os.Stat(dst); err == nil {
			return errors.New("the adapter archive has two files named " + base)
		}
		out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			return err
		}
		n, err := io.Copy(out, io.LimitReader(tr, limit-total+1))
		if cerr := out.Close(); err == nil {
			err = cerr
		}
		total += n
		if err != nil {
			return err
		}
		if total > limit {
			return errors.New("the adapter archive is larger than the limit")
		}
	}
}
