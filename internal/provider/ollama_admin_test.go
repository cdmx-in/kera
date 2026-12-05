package provider

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func admin(t *testing.T, h http.Handler) *OllamaAdmin {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	a, err := NewOllamaAdmin(Config{BaseURL: srv.URL + "/", APIKey: "k"})
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func TestOllamaAdminListPullShow(t *testing.T) {
	a := admin(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer k" {
			t.Errorf("no key on %s", r.URL.Path)
		}
		switch r.URL.Path {
		case "/api/tags":
			_, _ = io.WriteString(w, `{"models":[{"name":"qwen2.5:7b","model":"qwen2.5:7b"},{"name":"mine:latest"}]}`)
		case "/api/pull":
			var in map[string]any
			_ = json.NewDecoder(r.Body).Decode(&in)
			if in["model"] != "base:1b" || in["stream"] != true {
				t.Errorf("pull body %v", in)
			}
			_, _ = io.WriteString(w, `{"status":"pulling manifest"}`+"\n"+`{"status":"pulling abc","completed":5,"total":10}`+"\n\n"+`{"status":"success"}`+"\n")
		case "/api/show":
			_, _ = io.WriteString(w, `{"template":"{{ .Prompt }}","system":"be brief","parameters":"stop                           \"<|im_end|>\"\nstop \"<|x|>\"\ntemperature 0.7\nnum_ctx 4096\nmirostat_mode on"}`)
		}
	}))
	ctx := context.Background()
	names, err := a.Models(ctx)
	if err != nil || len(names) != 2 || !OllamaHas(names, "mine") || OllamaHas(names, "qwen2.5") || !OllamaHas(names, "qwen2.5:7b") {
		t.Fatalf("%v %v", names, err)
	}
	var got []string
	var done, total int64
	if err := a.Pull(ctx, "base:1b", func(s string, d, tot int64) {
		got = append(got, s)
		if d > 0 {
			done, total = d, tot
		}
	}); err != nil || len(got) != 3 || done != 5 || total != 10 {
		t.Fatalf("%v %v %d/%d", got, err, done, total)
	}
	sh, err := a.Show(ctx, "base:1b")
	if err != nil || sh.Template != "{{ .Prompt }}" || sh.System != "be brief" {
		t.Fatalf("%+v %v", sh, err)
	}
	if stop, _ := sh.Parameters["stop"].([]string); len(stop) != 2 || stop[0] != "<|im_end|>" || sh.Parameters["temperature"] != 0.7 || sh.Parameters["num_ctx"] != 4096.0 || sh.Parameters["mirostat_mode"] != "on" {
		t.Fatalf("%v", sh.Parameters)
	}
}

func TestOllamaAdminStreamErrors(t *testing.T) {
	var reply string
	var wait time.Duration
	a := admin(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/delete" {
			if r.Method != http.MethodDelete {
				t.Errorf("delete is %s", r.Method)
			}
			http.Error(w, `{"error":"model 'x' not found"}`, http.StatusNotFound)
			return
		}
		w.WriteHeader(200)
		w.(http.Flusher).Flush()
		time.Sleep(wait)
		_, _ = io.WriteString(w, reply)
	}))
	ctx := context.Background()
	reply = `{"status":"creating"}` + "\n" + `{"error":"unsupported architecture"}` + "\n"
	var oe *OllamaError
	if err := a.Create(ctx, OllamaCreate{Name: "n"}, nil); !errors.As(err, &oe) || !strings.Contains(err.Error(), "unsupported architecture") {
		t.Fatalf("an error line: %v", err)
	}
	reply = `{"status":"creating"}` + "\n"
	if err := a.Create(ctx, OllamaCreate{Name: "n"}, nil); errors.As(err, &oe) && oe != nil && oe.Message == "" {
		t.Fatalf("a stream that just ends is not Ollama's answer: %v", err)
	}
	reply = `{"status":"creating"}` + "\n"
	if err := a.Create(ctx, OllamaCreate{Name: "n"}, nil); err == nil || !strings.Contains(err.Error(), "before success") {
		t.Fatalf("no success: %v", err)
	}
	reply, wait, a.AdminIdle = `{"status":"success"}`+"\n", 400*time.Millisecond, 50*time.Millisecond
	if err := a.Create(ctx, OllamaCreate{Name: "n"}, nil); !errors.Is(err, ErrIdleTimeout) {
		t.Fatalf("a quiet stream: %v", err)
	}
	var he *HTTPError
	if err := a.Delete(ctx, "x"); !errors.As(err, &he) || he.Status != 404 {
		t.Fatalf("delete: %v", err)
	}
}

func TestOllamaAdminCreateBody(t *testing.T) {
	var body map[string]any
	a := admin(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = io.WriteString(w, `{"status":"success"}`)
	}))
	err := a.Create(context.Background(), OllamaCreate{Name: "kera-x-1", From: "base", Adapters: map[string]string{"a.safetensors": "sha256:aa"},
		Template: "T", System: "S", Parameters: map[string]any{"temperature": 0.5}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if body["model"] != "kera-x-1" || body["name"] != "kera-x-1" || body["from"] != "base" || body["template"] != "T" || body["system"] != "S" || body["stream"] != true {
		t.Fatalf("%v", body)
	}
	if ad, _ := body["adapters"].(map[string]any); ad["a.safetensors"] != "sha256:aa" {
		t.Fatalf("%v", body)
	}
	if _, has := body["files"]; has {
		t.Fatalf("files sent for an adapter create: %v", body)
	}
}

// A blob is streamed from disk with its length, only when the server lacks it; the digest is the file's sha-256.
func TestOllamaAdminPushBlob(t *testing.T) {
	path := filepath.Join(t.TempDir(), "m.gguf")
	data := []byte(strings.Repeat("GGUF-data-", 5000))
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(data)
	want := "sha256:" + hex.EncodeToString(sum[:])
	var mu sync.Mutex
	have, posts := false, 0
	var gotLen int64
	var got []byte
	a := admin(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.URL.Path != "/api/blobs/"+want {
			t.Errorf("path %s", r.URL.Path)
		}
		switch r.Method {
		case http.MethodHead:
			if !have {
				w.WriteHeader(404)
			}
		case http.MethodPost:
			posts++
			gotLen = r.ContentLength
			got, _ = io.ReadAll(r.Body)
			have = true
			w.WriteHeader(http.StatusCreated)
		}
	}))
	ctx := context.Background()
	if d, err := a.PushBlob(ctx, path, ""); err != nil || d != want {
		t.Fatalf("%q %v", d, err)
	}
	if posts != 1 || gotLen != int64(len(data)) || string(got) != string(data) {
		t.Fatalf("posts %d len %d (want %d) equal=%v", posts, gotLen, len(data), string(got) == string(data))
	}
	if d, err := a.PushBlob(ctx, path, want); err != nil || d != want || posts != 1 {
		t.Fatalf("second push: %q %v posts %d", d, err, posts)
	}
}

func TestOllamaAdminAcceptsAdapters(t *testing.T) {
	for _, c := range []struct {
		status int
		body   string
		want   bool
	}{
		{400, `{"error":"LoRA adapters are no longer supported"}`, false},
		{404, `{"error":"pull model manifest: file does not exist"}`, true},
	} {
		a := admin(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var in map[string]any
			_ = json.NewDecoder(r.Body).Decode(&in)
			if in["adapters"] == nil || in["model"] == "" {
				t.Errorf("probe body %v", in)
			}
			http.Error(w, c.body, c.status)
		}))
		if got, err := a.AcceptsAdapters(context.Background()); err != nil || got != c.want {
			t.Errorf("%s: %v %v", c.body, got, err)
		}
	}
	a, _ := NewOllamaAdmin(Config{BaseURL: "http://127.0.0.1:1"})
	if _, err := a.AcceptsAdapters(context.Background()); err == nil {
		t.Error("an unreachable server is an answer")
	}
}
