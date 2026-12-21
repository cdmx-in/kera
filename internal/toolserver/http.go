package toolserver

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"golang.org/x/oauth2"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/tools"
)

type handler struct {
	m   *Manager
	all func(context.Context) ([]tools.Provider, error) // tools.All; tests pass their manager's providers
}

// toolEntry is one row of GET /api/v1/tools/.
type toolEntry struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Kind          string   `json:"kind"` // openapi | mcp | builtin
	Description   string   `json:"description"`
	Authenticated bool     `json:"authenticated"`
	AuthType      string   `json:"auth_type"`
	Provider      string   `json:"provider,omitempty"`
	AutoEnable    bool     `json:"auto_enable,omitempty"`
	LocalOnly     bool     `json:"local_only,omitempty"`
	ConnectedAt   int64    `json:"connected_at,omitempty"`
	Rejected      bool     `json:"rejected,omitempty"` // a user_key server refused the stored key (rotated or revoked)
	Functions     []string `json:"functions"`
	Error         string   `json:"error,omitempty"`
}

// list answers GET /api/v1/tools/: every provider the caller may use, with
// its function names (each server gets 8 s; a failure leaves functions
// empty and sets error).
func (h *handler) list(w http.ResponseWriter, r *http.Request) {
	u := auth.FromContext(r.Context())
	ps, err := h.all(r.Context())
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	var connected map[string]time.Time
	if h.m.oauth != nil {
		if connected, err = h.m.oauth.Connected(r.Context(), u.ID); err != nil {
			api.Fail(w, r, err)
			return
		}
	}
	out := make([]*toolEntry, len(ps))
	var wg sync.WaitGroup
	for i, p := range ps {
		wg.Go(func() { out[i] = h.entry(r.Context(), u, p, connected) })
	}
	wg.Wait()
	list := []*toolEntry{}
	for _, e := range out {
		if e != nil {
			list = append(list, e)
		}
	}
	api.JSON(w, http.StatusOK, list)
}

func (h *handler) entry(ctx context.Context, u *auth.User, p tools.Provider, connected map[string]time.Time) *toolEntry {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	e := &toolEntry{ID: p.ID(), Name: p.ID(), Kind: "builtin", AuthType: "none", Authenticated: true, Functions: []string{}}
	if s, ok := p.(*Server); ok {
		if ok, err := s.CanRead(ctx, u); err != nil || !ok || s.ModelOnly() || s.TaskOnly() {
			return nil // reached through their assistants (model-only) or joined by every task (task-only), not picked
		}
		row := s.Row()
		e.Name, e.Kind, e.Description, e.AuthType, e.AutoEnable = s.label(), row.Kind, row.Description, row.Auth.Type, row.AutoEnable
		e.LocalOnly = row.LocalOnly
		if row.perUser() {
			e.Provider = row.Auth.Provider
			at, ok := connected[row.Auth.Provider]
			e.Authenticated = ok
			if ok {
				e.ConnectedAt = at.Unix()
			}
		}
	}
	specs, err := p.Tools(ctx, u)
	switch {
	case errors.Is(err, errRejected) && e.AuthType == "user_key":
		// the stored key is dead: not "Connected", the user pastes a new one
		e.Authenticated, e.Rejected, e.ConnectedAt = false, true, 0
	case err != nil:
		slog.Warn("tool list", "server", p.ID(), "err", err)
		e.Error = "unavailable"
		if u.IsAdmin() { // the detail names internal hosts
			e.Error = err.Error()
		}
	}
	for _, sp := range specs {
		e.Functions = append(e.Functions, sp.Name)
	}
	return e
}

// maxKey bounds a pasted personal key.
const maxKey = 4096

// setKey answers PUT /api/v1/tools/{id}/key: the caller's own key for a
// user_key server, stored only after the server accepted it for a function
// listing. Disconnect is the OAuth session route with the entry's provider.
// ponytail: a server that lists its functions without a credential accepts any
// key here; add a check path per server when one needs it.
func (h *handler) setKey(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	u := auth.FromContext(ctx)
	var f struct {
		Key string `json:"key"`
	}
	if err := api.DecodeForm(r, &f); err != nil {
		api.Fail(w, r, err)
		return
	}
	s, err := h.keyServer(ctx, u, r.PathValue("id"))
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	key := strings.TrimSpace(f.Key)
	if key == "" || len(key) > maxKey || strings.ContainsFunc(key, func(c rune) bool { return c <= ' ' || c > '~' }) {
		api.Fail(w, r, api.FieldErr("key", "bad_key", "Paste the whole key, without spaces or line breaks"))
		return
	}
	pctx, cancel := context.WithTimeout(ctx, listTimeout)
	defer cancel()
	if _, err := Probe(pctx, h.m.http, s.Row(), "", key); errors.Is(err, errRejected) {
		api.Fail(w, r, api.FieldErr("key", "key_rejected",
			s.label()+" did not accept this key. Check that you copied it whole and that it has not expired or been revoked."))
		return
	} else if err != nil {
		slog.Warn("tool server key check", "server", s.ID(), "err", strings.ReplaceAll(err.Error(), key, "***"))
		// 409, never 502/504: a CDN in front may replace a 5xx body with its own page.
		api.Fail(w, r, api.Errf(http.StatusConflict, "server_unavailable",
			s.label()+" did not answer, so the key could not be checked and was not saved. Try again."))
		return
	}
	if err := h.m.oauth.Save(ctx, u.ID, s.row.Auth.Provider, &oauth2.Token{AccessToken: key}); err != nil {
		api.Fail(w, r, err)
		return
	}
	h.m.forget(u.ID, s.row.Auth.Provider)
	api.JSON(w, http.StatusOK, map[string]any{"ok": true})
}

// keyServer is the user_key server the user may read. Anything else is "not
// found", so the route tells nothing about other servers.
func (h *handler) keyServer(ctx context.Context, u *auth.User, id string) (*Server, error) {
	ss, err := h.m.Servers(ctx)
	if err != nil {
		return nil, err
	}
	for _, s := range ss {
		if s.ID() != id || s.row.Auth.Type != "user_key" {
			continue
		}
		ok, err := s.CanRead(ctx, u)
		if err != nil {
			return nil, err
		}
		if ok {
			return s, nil
		}
	}
	return nil, api.Errf(http.StatusNotFound, "not_found", "no such tool server")
}
