package finetune

import (
	"bytes"
	"net/http"
	"os"
	"strings"
	"testing"
)

func (g *rig) chunkRows(id string) int {
	return g.count(`SELECT count(*) FROM finetune_chunk WHERE job_id = $1`, id)
}

// Chunks: a wrong SHA-256 is refused and does not count; a chunk sent again replaces the first; the whole file's SHA-256
// is checked when the trainer says it is done; a missing chunk is named.
func TestChunksResumeAndWholeFileSha(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	data := gguf() // 3236 bytes: four chunks of 1024, the last short
	cs := 1024
	hdr := func(idx int, part []byte, total string, kind string) map[string]string {
		return map[string]string{"X-Artifact-Kind": kind, "X-Total-Chunks": total, "X-Chunk-Sha256": sum(part)}
	}
	put := func(idx int, part []byte, h map[string]string) int {
		code, _ := g.tr("PUT", tp(c.ID, "/artifact/"+string(rune('0'+idx))), c.Token, part, h)
		return code
	}
	// a chunk with the wrong SHA-256
	bad := hdr(0, data[:cs], "4", "gguf")
	bad["X-Chunk-Sha256"] = sum([]byte("something else"))
	if code := put(0, data[:cs], bad); code != http.StatusUnprocessableEntity {
		t.Fatalf("bad sha: %d", code)
	}
	if g.chunkRows(c.ID) != 0 {
		t.Fatal("a chunk with a wrong hash was counted")
	}
	// the first good chunk makes the job uploading
	if code := put(0, data[:cs], hdr(0, data[:cs], "4", "gguf")); code != http.StatusNoContent {
		t.Fatalf("chunk 0: %d", code)
	}
	if j := g.get(c.ID); j.Status != "uploading" || j.Phase != "upload" {
		t.Fatalf("%+v", j)
	}
	// the same index again, as after a dropped answer: still one row
	for range 2 {
		if code := put(1, data[cs:2*cs], hdr(1, data[cs:2*cs], "4", "gguf")); code != http.StatusNoContent {
			t.Fatalf("chunk 1: %d", code)
		}
	}
	if g.chunkRows(c.ID) != 2 {
		t.Fatalf("%d rows", g.chunkRows(c.ID))
	}
	// the last chunk before the third: complete names what is missing
	if code := put(3, data[3*cs:], hdr(3, data[3*cs:], "4", "gguf")); code != http.StatusNoContent {
		t.Fatalf("chunk 3: %d", code)
	}
	code, b := g.complete(c.ID, c.Token, "gguf", 4, data)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(b), `"error":"missing_chunks"`) || !strings.Contains(string(b), "2 of 4") {
		t.Fatalf("complete with a gap: %d %s", code, b)
	}
	if code := put(2, data[2*cs:3*cs], hdr(2, data[2*cs:3*cs], "4", "gguf")); code != http.StatusNoContent {
		t.Fatalf("chunk 2: %d", code)
	}
	// a whole file whose hash is not the trainer's: the upload starts over
	code, b = g.completeWait(c.ID, c.Token, "gguf", 4, []byte("not the file"))
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(b), `"error":"bad_artifact"`) {
		t.Fatalf("complete with a wrong hash: %d %s", code, b)
	}
	if g.chunkRows(c.ID) != 0 || exists(g.s.artifactPath(c.ID)) {
		t.Fatal("a file that failed its hash was kept")
	}
	if j := g.get(c.ID); j.Status != "uploading" {
		t.Fatalf("%+v", j)
	}
	// and a whole upload then works: the job moves on to registering
	if code, b := g.upload(c.ID, c.Token, "gguf", data); code != http.StatusOK || !strings.Contains(string(b), `"ok":true`) {
		t.Fatalf("%d %s", code, b)
	}
	g.wait(c.ID, "ready", "failed")
	// asked again after that, complete still says ok
	if code, _ := g.complete(c.ID, c.Token, "gguf", 4, data); code != http.StatusOK {
		t.Fatalf("complete again: %d", code)
	}
}

func TestChunkChecks(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	full := bytes.Repeat([]byte("a"), 1024)
	h := func(part []byte, total, kind string) map[string]string {
		return map[string]string{"X-Artifact-Kind": kind, "X-Total-Chunks": total, "X-Chunk-Sha256": sum(part)}
	}
	for name, tc := range map[string]struct {
		path string
		body []byte
		h    map[string]string
		want int
	}{
		"no headers":          {"/artifact/0", full, nil, 400},
		"index not a number":  {"/artifact/x", full, h(full, "2", "gguf"), 400},
		"index past total":    {"/artifact/2", full, h(full, "2", "gguf"), 400},
		"negative index":      {"/artifact/-1", full, h(full, "2", "gguf"), 400},
		"wrong kind":          {"/artifact/0", full, h(full, "2", "adapter"), 400},
		"unknown kind":        {"/artifact/0", full, h(full, "2", "zip"), 400},
		"short sha":           {"/artifact/0", full, map[string]string{"X-Artifact-Kind": "gguf", "X-Total-Chunks": "2", "X-Chunk-Sha256": "abc"}, 400},
		"empty chunk":         {"/artifact/1", nil, h(nil, "2", "gguf"), 422},
		"a short middle one":  {"/artifact/0", full[:500], h(full[:500], "2", "gguf"), 422},
		"over the chunk size": {"/artifact/0", append(full, 'b'), h(append(full, 'b'), "2", "gguf"), 413},
	} {
		if code, b := g.tr("PUT", tp(c.ID, tc.path), c.Token, tc.body, tc.h); code != tc.want {
			t.Errorf("%s: %d %s", name, code, b)
		}
	}
	if g.chunkRows(c.ID) != 0 {
		t.Fatalf("%d rows after refusals", g.chunkRows(c.ID))
	}
	// the first chunk fixes the number of chunks
	if code, _ := g.tr("PUT", tp(c.ID, "/artifact/0"), c.Token, full, h(full, "2", "gguf")); code != 204 {
		t.Fatal(code)
	}
	if code, b := g.tr("PUT", tp(c.ID, "/artifact/1"), c.Token, full[:10], h(full[:10], "3", "gguf")); code != http.StatusUnprocessableEntity || !strings.Contains(string(b), `"error":"chunks_changed"`) {
		t.Fatalf("another total: %d %s", code, b)
	}
}

// The per-job byte cap: a declared size that cannot fit is refused at once, and chunks that add up past it are refused.
func TestArtifactByteCap(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	g.s.maxGGUF = 3500
	full := bytes.Repeat([]byte("a"), 1024)
	h := func(total string) map[string]string {
		return map[string]string{"X-Artifact-Kind": "gguf", "X-Total-Chunks": total, "X-Chunk-Sha256": sum(full)}
	}
	if code, b := g.tr("PUT", tp(c.ID, "/artifact/0"), c.Token, full, h("5")); code != http.StatusRequestEntityTooLarge || !strings.Contains(string(b), "too_large") {
		t.Fatalf("five chunks of 1024 cannot fit 3500: %d %s", code, b)
	}
	// four announced, the last one of full size: the fourth chunk takes it past the cap
	for i := range 3 {
		if code, _ := g.tr("PUT", tp(c.ID, "/artifact/"+string(rune('0'+i))), c.Token, full, h("4")); code != 204 {
			t.Fatalf("chunk %d: %d", i, code)
		}
	}
	if code, _ := g.tr("PUT", tp(c.ID, "/artifact/3"), c.Token, full, h("4")); code != http.StatusRequestEntityTooLarge {
		t.Fatalf("over the cap: %d", code)
	}
	if g.chunkRows(c.ID) != 3 {
		t.Fatalf("%d", g.chunkRows(c.ID))
	}
	// a short last chunk fits
	if code, _ := g.tr("PUT", tp(c.ID, "/artifact/3"), c.Token, full[:300], map[string]string{"X-Artifact-Kind": "gguf", "X-Total-Chunks": "4", "X-Chunk-Sha256": sum(full[:300])}); code != 204 {
		t.Fatalf("%d", code)
	}
	// the spec tells the trainer the cap
	if code, b := g.tr("GET", tp(c.ID, "/spec"), c.Token, nil, nil); code != 200 || !strings.Contains(string(b), `"max_artifact_bytes":3500`) {
		t.Fatalf("%d %s", code, b)
	}
}

// No room on disk: the first chunk needs room for twice the largest the artifact can be, a later one for itself; a refused
// chunk is not read, nothing is written, the job lives and the chunk is accepted when there is room.
func TestChunkRefusedWhenTheDiskIsFull(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	full := bytes.Repeat([]byte("a"), 1024)
	hdr := map[string]string{"X-Artifact-Kind": "gguf", "X-Total-Chunks": "2", "X-Chunk-Sha256": sum(full)}
	var asked string
	g.s.reserve = 0
	g.s.freeSpace = func(dir string) (uint64, error) { asked = dir; return 2*2*1024 - 1, nil } // one byte short of 2 x 2 x 1024
	code, b := g.tr("PUT", tp(c.ID, "/artifact/0"), c.Token, full, hdr)
	if code != http.StatusInsufficientStorage || !strings.Contains(string(b), `"error":"disk_full"`) {
		t.Fatalf("%d %s", code, b)
	}
	if asked != g.s.DataDir || g.chunkRows(c.ID) != 0 || exists(g.s.artifactPath(c.ID)) {
		t.Fatalf("asked %q; a refused chunk left something behind", asked)
	}
	if j := g.get(c.ID); j.Status != "waiting" || j.Error != "" {
		t.Fatalf("a full disk changed the job: %+v", j)
	}
	g.s.freeSpace = func(string) (uint64, error) { return 2 * 2 * 1024, nil }
	if code, b := g.tr("PUT", tp(c.ID, "/artifact/0"), c.Token, full, hdr); code != http.StatusNoContent {
		t.Fatalf("%d %s", code, b)
	}
	// a later chunk only needs room for itself (the 2x rule was for the start)
	g.s.freeSpace = func(string) (uint64, error) { return 1023, nil }
	if code, _ := g.tr("PUT", tp(c.ID, "/artifact/1"), c.Token, full, hdr); code != http.StatusInsufficientStorage {
		t.Fatalf("%d", code)
	}
	g.s.freeSpace = func(string) (uint64, error) { return 1024, nil }
	if code, _ := g.tr("PUT", tp(c.ID, "/artifact/1"), c.Token, full, hdr); code != http.StatusNoContent {
		t.Fatalf("%d", code)
	}
	if free, err := freeSpace(os.TempDir()); err != nil || free == 0 {
		t.Fatalf("%d %v", free, err)
	}
}
