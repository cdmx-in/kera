package finetune

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/cdmx-in/kera/internal/api"
)

const artifactFile = "artifact.bin"

func (s *Service) artifactPath(id string) string {
	return filepath.Join(s.stagingDir(id), artifactFile)
}

// trainerChunk stores one chunk of the artifact at its place in one file (index x chunk size), so the file never
// exists twice on disk. Every chunk but the last is exactly chunk_bytes. A chunk may be sent again (the trainer did not
// see the answer, or resumes after a drop): it replaces the first one. A chunk whose bytes do not match its SHA-256 is
// refused and does not count as received.
func (s *Service) trainerChunk(w http.ResponseWriter, r *http.Request, j rec) {
	fail := func(status int, code, msg string) { terr(w, status, code, msg) }
	idx, err := strconv.Atoi(r.PathValue("index"))
	total, err2 := strconv.Atoi(r.Header.Get("X-Total-Chunks"))
	want := strings.ToLower(r.Header.Get("X-Chunk-Sha256"))
	if err != nil || err2 != nil || idx < 0 || total < 1 || idx >= total || len(want) != 64 {
		fail(http.StatusBadRequest, "bad_request", "a chunk needs its index, X-Total-Chunks and X-Chunk-Sha256 (64 hex characters)")
		return
	}
	if kind := r.Header.Get("X-Artifact-Kind"); kind != kindOf(j.AdapterOnly) {
		fail(http.StatusBadRequest, "bad_request", "this job takes an artifact of kind "+kindOf(j.AdapterOnly))
		return
	}
	s.mu.Lock()
	v := s.verifying[j.ID]
	s.mu.Unlock()
	if v != nil && !v.done {
		fail(http.StatusUnprocessableEntity, "wrong_state", "the upload is being verified: no more chunks are taken")
		return
	}
	if v != nil && v.bad { // a new upload after a bad one: forget the verdict on the old
		s.forgetVerification(j.ID)
	}
	limit := s.maxArtifact(j.AdapterOnly)
	if int64(total-1)*s.chunkBytes >= limit { // even with a one-byte last chunk
		fail(http.StatusRequestEntityTooLarge, "too_large", fmt.Sprintf("the artifact would be over the limit of %d bytes", limit))
		return
	}
	if r.ContentLength > s.chunkBytes {
		fail(http.StatusRequestEntityTooLarge, "chunk_too_large", fmt.Sprintf("a chunk is at most %d bytes", s.chunkBytes))
		return
	}
	ctx := r.Context()
	// the first chunk: room for the whole artifact, twice, at the most it can be (every chunk full size). The assembled file
	// is read once to be checked and sent to Ollama, which stores its own copy.
	if j.ArtifactChunks == 0 {
		if free, err := s.freeSpace(s.DataDir); err != nil {
			api.Fail(w, r, fmt.Errorf("free disk space: %w", err))
			return
		} else if free < 2*uint64(total)*uint64(s.chunkBytes) {
			s.diskFull(ctx, j.ID)
			fail(http.StatusInsufficientStorage, "disk_full", "this server needs room for twice the artifact (at most 2 x chunks x chunk size) before the upload starts: free some disk space, the trainer retries")
			return
		}
	}
	// the first chunk fixes how many there will be; the job is then uploading
	tag, err := s.DB.Exec(ctx, `UPDATE finetune_job SET artifact_kind = $2, artifact_chunks = $3, phase = 'upload', updated_at = now(),
		status = CASE WHEN status IN ('waiting', 'training') THEN 'uploading' ELSE status END
		WHERE id = $1 AND status IN ('waiting', 'training', 'uploading') AND (artifact_chunks = 0 OR artifact_chunks = $3) AND artifact_gen = $4`, j.ID, kindOf(j.AdapterOnly), total, j.ArtifactGen)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		if now, err := s.getRec(ctx, j.ID); err == nil && now.ArtifactGen != j.ArtifactGen {
			fail(http.StatusUnprocessableEntity, "bad_chunk", "the trainer was started again since this chunk was sent: it belongs to the old run and is not kept")
			return
		}
		fail(http.StatusUnprocessableEntity, "chunks_changed", "an earlier chunk said the artifact has a different number of chunks")
		return
	}
	// disk first: a chunk that cannot be stored is refused before it is read
	need := uint64(s.chunkBytes)
	if r.ContentLength >= 0 {
		need = uint64(r.ContentLength)
	}
	if free, err := s.freeSpace(s.DataDir); err != nil {
		api.Fail(w, r, fmt.Errorf("free disk space: %w", err))
		return
	} else if free < need+s.reserve {
		s.diskFull(ctx, j.ID)
		fail(http.StatusInsufficientStorage, "disk_full", "this server has no room for the artifact: free some disk space, then the trainer can send the chunk again")
		return
	}
	// a chunk sent again starts from nothing: until it is verified it does not count
	if _, err := s.DB.Exec(ctx, `DELETE FROM finetune_chunk WHERE job_id = $1 AND idx = $2`, j.ID, idx); err != nil {
		api.Fail(w, r, err)
		return
	}
	dir := s.stagingDir(j.ID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		api.Fail(w, r, err)
		return
	}
	f, err := os.OpenFile(filepath.Join(dir, artifactFile), os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	h := sha256.New()
	body := http.MaxBytesReader(w, r.Body, s.chunkBytes)
	n, err := s.copyChunk(io.NewOffsetWriter(f, int64(idx)*s.chunkBytes), io.TeeReader(body, h))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		if errors.Is(err, syscall.ENOSPC) { // the disk filled up while writing: the same answer as a full disk before it
			s.diskFull(ctx, j.ID)
			fail(http.StatusInsufficientStorage, "disk_full", "this server ran out of disk space while storing the chunk: free some space, the trainer retries")
			return
		}
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			fail(http.StatusRequestEntityTooLarge, "chunk_too_large", fmt.Sprintf("a chunk is at most %d bytes", s.chunkBytes))
			return
		}
		fail(http.StatusUnprocessableEntity, "bad_chunk", "the chunk could not be read or stored: send it again")
		return
	}
	switch {
	case n == 0:
		fail(http.StatusUnprocessableEntity, "bad_chunk", "the chunk is empty")
		return
	case idx < total-1 && n != s.chunkBytes:
		fail(http.StatusUnprocessableEntity, "bad_chunk", fmt.Sprintf("every chunk but the last is exactly %d bytes", s.chunkBytes))
		return
	}
	if subtle.ConstantTimeCompare([]byte(hex.EncodeToString(h.Sum(nil))), []byte(want)) != 1 {
		fail(http.StatusUnprocessableEntity, "bad_chunk", "the chunk does not match its SHA-256: send it again")
		return
	}
	// the per-job cap: this chunk and the others together
	var others int64
	if err := s.DB.QueryRow(ctx, `SELECT COALESCE(sum(size), 0) FROM finetune_chunk WHERE job_id = $1`, j.ID).Scan(&others); err != nil {
		api.Fail(w, r, err)
		return
	}
	if others+n > limit {
		fail(http.StatusRequestEntityTooLarge, "too_large", fmt.Sprintf("the artifact would be over the limit of %d bytes", limit))
		return
	}
	// only if the trainer run that sent it is still the current one (a restarted trainer wipes the chunks and counts up)
	tag, err = s.DB.Exec(ctx, `INSERT INTO finetune_chunk (job_id, idx, size, sha256) SELECT $1, $2, $3, $4
		WHERE EXISTS (SELECT 1 FROM finetune_job WHERE id = $1 AND artifact_gen = $5)`, j.ID, idx, n, want, j.ArtifactGen)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		fail(http.StatusUnprocessableEntity, "bad_chunk", "the trainer was started again since this chunk was sent: it belongs to the old run and is not kept")
		return
	}
	_, _ = s.DB.Exec(ctx, `UPDATE finetune_job SET message = '', updated_at = now() WHERE id = $1 AND message = $2`, j.ID, diskMessage)
	w.WriteHeader(http.StatusNoContent)
}

// diskMessage is what the job page says while a chunk is refused for lack of disk space; the next chunk that is taken
// clears it.
const diskMessage = "This server is out of disk space: free some space; the trainer is waiting and will go on by itself."

func (s *Service) diskFull(ctx context.Context, id string) {
	_, _ = s.DB.Exec(context.WithoutCancel(ctx), `UPDATE finetune_job SET message = $2, updated_at = now() WHERE id = $1 AND status IN ('waiting', 'training', 'uploading')`, id, diskMessage)
}

// trainerComplete checks that every chunk is there, that the file's SHA-256 is the one the trainer computed over the
// whole thing, and hands the job to registering. Asked again after that, it only says ok.
func (s *Service) trainerComplete(w http.ResponseWriter, r *http.Request, j rec) {
	r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
	var in struct {
		Kind        string `json:"kind"`
		TotalChunks int    `json:"total_chunks"`
		SHA256      string `json:"sha256"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		terr(w, http.StatusBadRequest, "bad_json", "invalid JSON body")
		return
	}
	in.SHA256 = strings.ToLower(in.SHA256)
	fail := func(status int, code, msg string) { terr(w, status, code, msg) }
	if j.Status != stWaiting && j.Status != stTraining && j.Status != stUploading {
		if j.ArtifactSHA != "" && j.ArtifactSHA == in.SHA256 {
			api.JSON(w, http.StatusOK, map[string]any{"ok": true})
			return
		}
		wrongState(w, j.Status)
		return
	}
	if in.Kind != kindOf(j.AdapterOnly) || len(in.SHA256) != 64 {
		fail(http.StatusBadRequest, "bad_complete", "complete needs kind "+kindOf(j.AdapterOnly)+", total_chunks and the SHA-256 of the whole file")
		return
	}
	if j.ArtifactChunks == 0 || in.TotalChunks != j.ArtifactChunks {
		fail(http.StatusUnprocessableEntity, "bad_complete", "total_chunks is not what the chunks announced")
		return
	}
	// what an earlier call started: still running, or finished badly
	s.mu.Lock()
	v := s.verifying[j.ID]
	switch {
	case v != nil && !v.done:
		s.mu.Unlock()
		api.JSON(w, http.StatusAccepted, map[string]any{"verifying": true})
		return
	case v != nil && v.bad: // said every time, until a chunk of a new upload is taken (the chunks are gone)
		s.mu.Unlock()
		fail(http.StatusUnprocessableEntity, "bad_artifact", "the file does not match its SHA-256: send every chunk again, or report the failure")
		return
	}
	s.mu.Unlock()
	ctx := r.Context()
	rows, err := s.DB.Query(ctx, `SELECT idx, size FROM finetune_chunk WHERE job_id = $1 ORDER BY idx`, j.ID)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	var size int64
	next := 0
	for rows.Next() {
		var idx int
		var n int64
		if err := rows.Scan(&idx, &n); err != nil {
			rows.Close()
			api.Fail(w, r, err)
			return
		}
		if idx != next {
			break
		}
		next++
		size += n
	}
	rows.Close()
	if next != in.TotalChunks {
		fail(http.StatusUnprocessableEntity, "missing_chunks", fmt.Sprintf("%d of %d chunks have arrived: send the missing ones", next, in.TotalChunks))
		return
	}
	st, err := os.Stat(s.artifactPath(j.ID))
	if err != nil {
		fail(http.StatusUnprocessableEntity, "missing_chunks", "the uploaded file is gone: send the chunks again")
		return
	}
	if st.Size() != size {
		fail(http.StatusUnprocessableEntity, "missing_chunks", "the uploaded file is not the size of its chunks: send the chunks again")
		return
	}
	// The whole-file hash can take minutes, so it is not computed in this request (a client that gives up would only start
	// it again): one verification per job runs in the background, and this call is how the trainer asks how it is going.
	s.mu.Lock()
	if v := s.verifying[j.ID]; v != nil && !v.done { // another call started it meanwhile
		s.mu.Unlock()
		api.JSON(w, http.StatusAccepted, map[string]any{"verifying": true})
		return
	}
	s.verifying[j.ID] = &verification{}
	s.mu.Unlock()
	s.background(j.ID, func(ctx context.Context) error { return s.verify(ctx, j.ID, in.SHA256) })
	api.JSON(w, http.StatusAccepted, map[string]any{"verifying": true})
}

// verification is the state of a job's whole-file check, kept in memory (a restart fails an upload in progress anyway).
type verification struct{ done, bad bool }

func (s *Service) forgetVerification(id string) {
	s.mu.Lock()
	delete(s.verifying, id)
	s.mu.Unlock()
}

// verify hashes the uploaded file, and when it is what the trainer says moves the job to registering and goes on with
// the registration and the evaluation. A file that does not match is wiped and remembered as bad, for the next complete call.
func (s *Service) verify(ctx context.Context, id, want string) error {
	if s.verifyDelay > 0 { // tests: make the verification slower than the trainer's next poll
		select {
		case <-time.After(s.verifyDelay):
		case <-ctx.Done():
			s.forgetVerification(id)
			return ctx.Err()
		}
	}
	sum, err := hashFile(ctx, s.artifactPath(id))
	if err != nil {
		s.forgetVerification(id)
		return badArtifact(fmt.Errorf("the uploaded file could not be checked: %w", err))
	}
	if s.afterHash != nil {
		s.afterHash()
	}
	if sum != want {
		// start the upload over: nothing is trusted when the whole does not match its parts
		_, _ = s.DB.Exec(context.WithoutCancel(ctx), `DELETE FROM finetune_chunk WHERE job_id = $1`, id)
		_ = os.Remove(s.artifactPath(id))
		s.mu.Lock()
		s.verifying[id] = &verification{done: true, bad: true}
		s.mu.Unlock()
		return nil
	}
	tag, err := s.DB.Exec(ctx, `UPDATE finetune_job SET status = 'registering', phase = 'register', message = 'checking the base model', artifact_sha256 = $2, updated_at = now()
		WHERE id = $1 AND status = 'uploading'`, id, want)
	s.forgetVerification(id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 { // cancelled, or the trainer started again, while the file was being checked
		return errStopped
	}
	return s.work(ctx, id)
}

// hashFile is the SHA-256 of a file, hex; it stops when ctx ends.
func hashFile(ctx context.Context, path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	buf := make([]byte, 1<<20)
	for {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		n, err := f.Read(buf)
		h.Write(buf[:n])
		if errors.Is(err, io.EOF) {
			return hex.EncodeToString(h.Sum(nil)), nil
		}
		if err != nil {
			return "", err
		}
	}
}
