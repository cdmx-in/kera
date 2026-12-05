package finetune

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/cdmx-in/kera/internal/api"
)

// tokenTTL is how long a trainer's token works. Rotating it starts the time again.
const tokenTTL = 24 * time.Hour

// newToken returns a token (32 random bytes, hex) and the hash that is stored. The token itself is shown once, to
// the admin, and is never written to a log or to the audit log.
func newToken() (token, hash string, err error) {
	b := make([]byte, 32)
	if _, err = rand.Read(b); err != nil {
		return "", "", err
	}
	token = hex.EncodeToString(b)
	return token, hashToken(token), nil
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// command is the one line an admin pastes on the GPU machine.
func (s *Service) command(jobID, token string) string {
	return "docker run --rm --gpus all -e KERA_URL=" + s.KeraURL + " -e KERA_JOB=" + jobID + " -e KERA_TOKEN=" + token + " " + s.image
}

type trainerHandler func(w http.ResponseWriter, r *http.Request, j rec)

// trainerAuth is the gate of every trainer route: the Bearer token is the per-job token, never a user session. A wrong
// or expired token is 401. Once the job is over (cancelled, failed, finished) the same token only gets 409
// {"error":"cancelled"}, which tells the trainer to stop; late lets a call through that is still meaningful after the
// upload is done (complete, asked again).
func (s *Service) trainerAuth(next trainerHandler, late bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		j, err := s.getRec(r.Context(), r.PathValue("id"))
		// the same answer for an unknown job and a wrong token, and the hashes are compared in constant time
		if err != nil || !ok || subtle.ConstantTimeCompare([]byte(hashToken(token)), []byte(j.TokenHash)) != 1 {
			// nobody who is not the trainer makes this server read a body: the connection is closed after the answer
			w.Header().Set("Connection", "close")
			terr(w, http.StatusUnauthorized, "unauthorized", "the trainer token is wrong")
			return
		}
		if !s.now().Before(j.TokenExpires) {
			w.Header().Set("Connection", "close")
			terr(w, http.StatusUnauthorized, "token_expired", "the trainer token has expired: ask for a new command")
			return
		}
		// from here on the caller is the trainer: an error answer reads (and discards) the rest of the body first
		w = &drainer{ResponseWriter: w, r: r, limit: s.chunkBytes + 1}
		switch j.Status {
		case stWaiting, stTraining, stUploading:
		case stCancelled:
			cancelled(w)
			return
		case stRegistering, stEvaluating, stReady, stDeployed:
			if !late {
				wrongState(w, j.Status)
				return
			}
		default: // failed
			if late && j.ErrorCode == "bad_artifact" {
				// a trainer asking how its upload went is told what was wrong with it, whenever it asks
				terr(w, http.StatusUnprocessableEntity, "bad_artifact", j.Error)
				return
			}
			wrongState(w, j.Status)
			return
		}
		_, _ = s.DB.Exec(r.Context(), `UPDATE finetune_job SET trainer_seen_at = now() WHERE id = $1 AND status IN ('waiting', 'training', 'uploading')`, j.ID)
		next(w, r, j)
	})
}

// terr is an error answer of the trainer API: {"error": code, "message": text}. 409 is reserved for "cancelled"; a state
// conflict is 422. (code and detail repeat them in the shape of the rest of Kera's API.)
func terr(w http.ResponseWriter, status int, code, msg string) {
	api.JSON(w, status, map[string]any{"error": code, "message": sentence(msg), "code": code, "detail": sentence(msg)})
}

// cancelled is the answer that stops a trainer: the job was cancelled, and only then. A job that has moved on (its upload
// is accepted and being registered or tested, or it ended) is not a cancel, and the trainer must not read it as one.
func cancelled(w http.ResponseWriter) {
	api.JSON(w, http.StatusConflict, map[string]any{"error": "cancelled", "code": "cancelled", "detail": "this fine-tune was cancelled: stop"})
}

// wrongState is the answer to a call the job's state no longer wants: 422, never 409.
func wrongState(w http.ResponseWriter, status string) {
	terr(w, http.StatusUnprocessableEntity, "wrong_state", "this fine-tune is "+status+": the call is not needed any more")
}

// drainer reads and discards what is left of the request body before an error answer is sent, and closes the connection
// after it. A chunk is up to 32 MiB: a server that answers 507 or 422 without reading it makes the client's write fail
// with a broken pipe, and the trainer never sees the status.
const drainTime = 60 * time.Second

type drainer struct {
	http.ResponseWriter
	r     *http.Request
	limit int64
	sent  bool
}

func (d *drainer) WriteHeader(code int) {
	if !d.sent {
		d.sent = true
		if code >= 400 {
			d.Header().Set("Connection", "close")
			// a slow client cannot hold the connection open for the drain
			_ = http.NewResponseController(d.ResponseWriter).SetReadDeadline(time.Now().Add(drainTime))
			_, _ = io.Copy(io.Discard, io.LimitReader(d.r.Body, d.limit))
		}
	}
	d.ResponseWriter.WriteHeader(code)
}

func (d *drainer) Write(b []byte) (int, error) {
	if !d.sent {
		d.WriteHeader(http.StatusOK)
	}
	return d.ResponseWriter.Write(b)
}

func (d *drainer) Unwrap() http.ResponseWriter { return d.ResponseWriter }

func (d *drainer) Flush() {
	if f, ok := d.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}
