// Package artifacts stores a page a model wrote (one html block of a chat) as a snapshot behind a link that any
// signed-in user can open.
//
//	POST   /api/v1/artifacts       publish (chat.share); the caller owns the saved chat
//	POST   /api/v1/artifacts/{id}  the owner replaces the title and/or content (chat.share)
//	DELETE /api/v1/artifacts/{id}  the owner or an admin takes the link down
//	GET    /api/v1/artifacts/{id}  any signed-in user: the snapshot as JSON
//	GET    /api/v1/artifacts?chat_id=  the owner of that chat: its links as a list (no page text)
//
// The content is text inside JSON and nothing here ever serves it as a document: the web app shows it in a
// sandboxed iframe (srcdoc). Serving model HTML from a Kera URL would be stored XSS on the company domain.
package artifacts

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/app"
	"github.com/cdmx-in/kera/internal/audit"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/ids"
)

func init() { app.Register("artifacts", Mount) }

const (
	maxContent = 1 << 20 // bytes of html in one link
	maxTitle   = 200     // characters
	signedIn   = "signed_in"
)

var (
	errNotFound = api.Errf(http.StatusNotFound, "not_found", "Page not found")
	errChat     = api.Errf(http.StatusNotFound, "not_found", "Chat not found")
	errMessage  = api.Errf(http.StatusNotFound, "not_found", "Message not found")
)

// Mount registers the routes above.
func Mount(a *app.App) error {
	h := &handler{db: a.DB}
	user := func(f http.HandlerFunc) http.Handler { return a.Auth.Required(f) } // CSRF: see auth.Credential
	perm := func(p string, f http.HandlerFunc) http.Handler { return a.Auth.Permission(p, f) }
	a.Server.Handle("POST /api/v1/artifacts", perm("chat.share", h.publish))
	// updating changes what others read, so it needs what publishing needs; taking a link down never does
	a.Server.Handle("POST /api/v1/artifacts/{id}", perm("chat.share", h.update))
	a.Server.Handle("DELETE /api/v1/artifacts/{id}", user(h.unpublish))
	a.Server.Handle("GET /api/v1/artifacts/{id}", user(h.get))
	a.Server.Handle("GET /api/v1/artifacts", user(h.list))
	return nil
}

type handler struct{ db *pgxpool.Pool }

func uid(r *http.Request) string { return auth.FromContext(r.Context()).ID }

// reply writes v as JSON for the browser's data layer, never as something it could render: nosniff, and
// private so a shared cache keeps no copy of a signed-in answer.
func reply(w http.ResponseWriter, v any) {
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "private, no-store")
	if err := json.NewEncoder(w).Encode(v); err != nil {
		slog.Debug("write json", "err", err)
	}
}

// check validates what both write routes take. A nil field is "not sent" and passes.
func check(title, content *string) error {
	if title != nil {
		if strings.ContainsRune(*title, 0) {
			return api.FieldErr("title", "bad_title", "The title cannot contain a NUL character")
		}
	}
	if content != nil {
		switch {
		case strings.TrimSpace(*content) == "":
			return api.FieldErr("content", "empty_content", "The page is empty")
		case len(*content) > maxContent:
			return api.Errf(http.StatusRequestEntityTooLarge, "too_large", "The page is larger than 1 MiB")
		case strings.ContainsRune(*content, 0):
			return api.FieldErr("content", "bad_content", "The page cannot contain a NUL character")
		}
	}
	return nil
}

// clip trims a title and cuts it to maxTitle characters.
func clip(s string) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) > maxTitle {
		s = string([]rune(s)[:maxTitle])
	}
	return s
}

type summary struct {
	ID         string    `json:"id"`
	ChatID     string    `json:"chat_id"`
	MessageID  string    `json:"message_id"`
	Title      string    `json:"title"`
	Visibility string    `json:"visibility"`
	CreatedAt  time.Time `json:"created_at"`
	UpdatedAt  time.Time `json:"updated_at"`
}

// publish snapshots one message's page of a saved chat the caller owns.
func (h *handler) publish(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ChatID    string `json:"chat_id"`
		MessageID string `json:"message_id"`
		Title     string `json:"title"`
		Content   string `json:"content"`
	}
	// ponytail: api.Decode reads up to 32 MiB before the 1 MiB check below; a tighter body limit when that matters.
	if err := api.Decode(r, &body); err != nil {
		api.Fail(w, r, err)
		return
	}
	switch {
	case body.ChatID == "" || body.MessageID == "":
		api.Fail(w, r, api.Errf(http.StatusBadRequest, "bad_request", "chat_id and message_id are required"))
		return
	case strings.HasPrefix(body.ChatID, "temp:"): // temporary chats are never stored: there is nothing to link to
		api.Fail(w, r, api.Errf(http.StatusBadRequest, "temporary_chat", "A temporary chat cannot be published"))
		return
	}
	if err := check(&body.Title, &body.Content); err != nil {
		api.Fail(w, r, err)
		return
	}
	ctx, u := r.Context(), uid(r)
	var found bool
	if err := h.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM chat WHERE id = $1 AND user_id = $2)`, body.ChatID, u).Scan(&found); err != nil {
		api.Fail(w, r, err)
		return
	} else if !found {
		api.Fail(w, r, errChat)
		return
	}
	if err := h.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM message WHERE id = $1 AND chat_id = $2)`, body.MessageID, body.ChatID).Scan(&found); err != nil {
		api.Fail(w, r, err)
		return
	} else if !found {
		api.Fail(w, r, errMessage)
		return
	}
	title := clip(body.Title)
	if title == "" {
		title = "Untitled page"
	}
	s := summary{ID: ids.New(), ChatID: body.ChatID, MessageID: body.MessageID, Title: title, Visibility: signedIn}
	if err := h.db.QueryRow(ctx, `INSERT INTO artifact (id, user_id, chat_id, message_id, title, content) VALUES ($1, $2, $3, $4, $5, $6)
		RETURNING created_at, updated_at`, s.ID, u, s.ChatID, s.MessageID, s.Title, body.Content).Scan(&s.CreatedAt, &s.UpdatedAt); err != nil {
		api.Fail(w, r, err)
		return
	}
	audit.Record(ctx, audit.Event{Action: "artifact.publish", TargetID: s.ID,
		Meta: map[string]any{"chat_id": s.ChatID, "message_id": s.MessageID, "bytes": len(body.Content)}})
	reply(w, s)
}

// update replaces the owner's snapshot; a field left out stays as it was. Visibility only takes "signed_in":
// public links are a later stage.
func (h *handler) update(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Title      *string `json:"title"`
		Content    *string `json:"content"`
		Visibility *string `json:"visibility"`
	}
	if err := api.Decode(r, &body); err != nil {
		api.Fail(w, r, err)
		return
	}
	if body.Visibility != nil && *body.Visibility != signedIn {
		api.Fail(w, r, api.FieldErr("visibility", "bad_visibility", `Only "signed_in" links are available`))
		return
	}
	if err := check(body.Title, body.Content); err != nil {
		api.Fail(w, r, err)
		return
	}
	if body.Title != nil {
		t := clip(*body.Title)
		body.Title = &t
	}
	ctx := r.Context()
	var s summary
	err := h.db.QueryRow(ctx, `UPDATE artifact SET title = COALESCE(NULLIF($3, ''), title), content = COALESCE($4, content), updated_at = now()
		WHERE id = $1 AND user_id = $2
		RETURNING id, chat_id, message_id, title, visibility, created_at, updated_at`,
		r.PathValue("id"), uid(r), body.Title, body.Content).
		Scan(&s.ID, &s.ChatID, &s.MessageID, &s.Title, &s.Visibility, &s.CreatedAt, &s.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		api.Fail(w, r, errNotFound)
		return
	} else if err != nil {
		api.Fail(w, r, err)
		return
	}
	audit.Record(ctx, audit.Event{Action: "artifact.update", TargetID: s.ID, Meta: map[string]any{"chat_id": s.ChatID}})
	reply(w, s)
}

// unpublish removes the link. The owner and admins may; anyone else is told it does not exist.
func (h *handler) unpublish(w http.ResponseWriter, r *http.Request) {
	ctx, u := r.Context(), auth.FromContext(r.Context())
	var chatID string
	err := h.db.QueryRow(ctx, `DELETE FROM artifact WHERE id = $1 AND (user_id = $2 OR $3) RETURNING chat_id`,
		r.PathValue("id"), u.ID, u.IsAdmin()).Scan(&chatID)
	if errors.Is(err, pgx.ErrNoRows) {
		api.Fail(w, r, errNotFound)
		return
	} else if err != nil {
		api.Fail(w, r, err)
		return
	}
	audit.Record(ctx, audit.Event{Action: "artifact.unpublish", TargetID: r.PathValue("id"), Meta: map[string]any{"chat_id": chatID}})
	reply(w, true)
}

// get returns the snapshot to any signed-in user. Mine tells the viewer whether to offer the owner's controls.
func (h *handler) get(w http.ResponseWriter, r *http.Request) {
	u := auth.FromContext(r.Context())
	var out struct {
		ID         string    `json:"id"`
		Title      string    `json:"title"`
		Content    string    `json:"content"`
		Owner      string    `json:"owner"`
		Visibility string    `json:"visibility"`
		Mine       bool      `json:"mine"`
		CreatedAt  time.Time `json:"created_at"`
		UpdatedAt  time.Time `json:"updated_at"`
	}
	err := h.db.QueryRow(r.Context(), `SELECT a.id, a.title, a.content, COALESCE(NULLIF(o.name, ''), split_part(o.email, '@', 1)),
		a.visibility, a.user_id = $2, a.created_at, a.updated_at
		FROM artifact a JOIN "user" o ON o.id = a.user_id WHERE a.id = $1`, r.PathValue("id"), u.ID).
		Scan(&out.ID, &out.Title, &out.Content, &out.Owner, &out.Visibility, &out.Mine, &out.CreatedAt, &out.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		api.Fail(w, r, errNotFound)
		return
	} else if err != nil {
		api.Fail(w, r, err)
		return
	}
	reply(w, out)
}

// list answers "which of my pages in this chat already have a link", so the chat can show the link after a
// reload. Only the chat's owner may ask (anyone else is told the chat does not exist); the list holds no page text.
func (h *handler) list(w http.ResponseWriter, r *http.Request) {
	chatID := r.URL.Query().Get("chat_id")
	if chatID == "" {
		api.Fail(w, r, api.FieldErr("chat_id", "bad_request", "chat_id is required"))
		return
	}
	ctx, u := r.Context(), uid(r)
	var found bool
	if err := h.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM chat WHERE id = $1 AND user_id = $2)`, chatID, u).Scan(&found); err != nil {
		api.Fail(w, r, err)
		return
	} else if !found {
		api.Fail(w, r, errChat)
		return
	}
	rows, err := h.db.Query(ctx, `SELECT id, title, message_id, updated_at FROM artifact WHERE chat_id = $1 AND user_id = $2
		ORDER BY updated_at DESC, id DESC`, chatID, u)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	defer rows.Close()
	type item struct {
		ID        string    `json:"id"`
		Title     string    `json:"title"`
		MessageID string    `json:"message_id"`
		UpdatedAt time.Time `json:"updated_at"`
	}
	out := []item{} // [] and not null when the chat has no link
	for rows.Next() {
		var it item
		if err := rows.Scan(&it.ID, &it.Title, &it.MessageID, &it.UpdatedAt); err != nil {
			api.Fail(w, r, err)
			return
		}
		out = append(out, it)
	}
	if err := rows.Err(); err != nil {
		api.Fail(w, r, err)
		return
	}
	reply(w, out)
}
