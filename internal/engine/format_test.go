package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/models"
	"github.com/cdmx-in/kera/internal/provider"
	"github.com/cdmx-in/kera/internal/tools"
)

func TestDecodeResponseFormatAndToolChoice(t *testing.T) {
	const own = `,"tools":[{"type":"function","function":{"name":"f"}}]`
	cases := []struct{ extra, code, choice string }{
		{``, "", ""},
		{`,"response_format":{"type":"json_object"}`, "", ""},
		{`,"response_format":{"type":"json_schema","json_schema":{"name":"r","schema":{"type":"object"}}}`, "", ""},
		{`,"response_format":"json"`, "bad_response_format", ""},
		{`,"response_format":{"type":"yaml"}`, "bad_response_format", ""},
		{`,"response_format":{"type":"json_schema","json_schema":{"name":"r"}}`, "bad_response_format", ""},
		{`,"params":{"response_format":{"type":"yaml"}}`, "bad_response_format", ""},
		{`,"tool_choice":"auto"`, "", ""},
		{`,"tool_choice":"required"`, "bad_tool_choice", ""},
		{`,"tool_choice":"none"`, "", "none"},
		{`,"tool_choice":"none","tools":[]`, "", "none"},
		{`,"tool_choice":"required"` + own, "", "required"},
		{`,"tool_choice":{"type":"function","function":{"name":"f"}}` + own, "", "function"},
		{`,"tool_choice":{"type":"function","function":{"name":"other"}}` + own, "bad_tool_choice", ""},
		{`,"tool_choice":"always"` + own, "bad_tool_choice", ""},
		{`,"tool_choice":7` + own, "bad_tool_choice", ""},
	}
	for _, c := range cases {
		req, err := decodeRequest(httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"model":"m"`+c.extra+`}`)))
		var ae *api.Error
		code := ""
		if errors.As(err, &ae) {
			code = ae.Code
		}
		if code != c.code {
			t.Errorf("%s: code %q (%v), want %q", c.extra, code, err, c.code)
			continue
		}
		choice := ""
		if err == nil && req.ToolChoice != nil {
			choice = req.ToolChoice.Mode
		}
		if choice != c.choice {
			t.Errorf("%s: choice %q, want %q", c.extra, choice, c.choice)
		}
	}
}

// A JSON run on Ollama has no tools, and is refused when the answer would depend on them.
func TestJSONToolsOnOllama(t *testing.T) {
	core := toolEntry{provider: &coreTools{}}
	server := toolEntry{provider: &fakeTools{}, server: "fake-server"}
	spec := []provider.Tool{{Name: "x"}}
	asJSON := map[string]any{"response_format": map[string]any{"type": "json_object"}}
	run := func(kind string, params map[string]any, req *Request, table map[string]toolEntry) (int, error) {
		x := &exec{m: &models.Resolved{Connection: models.Connection{Kind: kind}}, params: params, req: req}
		_, specs, err := jsonTools(x, table, spec)
		return len(specs), err
	}
	if n, err := run(provider.KindOllama, asJSON, &Request{}, map[string]toolEntry{"get_current_timestamp": core}); err != nil || n != 0 {
		t.Fatalf("core tools only: %d tools, %v", n, err)
	}
	if _, err := run(provider.KindOllama, asJSON, &Request{}, map[string]toolEntry{"get_current_timestamp": core, "fake_tool": server}); err == nil || !strings.Contains(err.Error(), "fake_tool") {
		t.Fatalf("tool server: %v", err)
	}
	// knowledge the model would read through a tool goes into the prompt instead
	x := &exec{m: &models.Resolved{Connection: models.Connection{Kind: provider.KindOllama}}, params: asJSON}
	if mode := (&Engine{}).knowledgeMode(context.Background(), x, nil, "tools"); mode != "retrieve" {
		t.Fatalf("knowledge mode %q", mode)
	}
	own := []WireTool{{Type: "function"}}
	if _, err := run(provider.KindOllama, asJSON, &Request{Tools: own}, nil); err == nil {
		t.Fatal("own tools were accepted")
	}
	if n, err := run(provider.KindOllama, asJSON, &Request{Tools: own, ToolChoice: &provider.ToolChoice{Mode: "none"}}, nil); err != nil || n != 1 {
		t.Fatalf("own tools with none: %d tools, %v", n, err)
	}
	for _, c := range []struct {
		kind   string
		params map[string]any
	}{{provider.KindOpenAI, asJSON}, {provider.KindOllama, nil}} {
		if n, err := run(c.kind, c.params, &Request{}, map[string]toolEntry{"fake_tool": server}); err != nil || n != 1 {
			t.Fatalf("%s %v: %d tools, %v", c.kind, c.params, n, err)
		}
	}
}

// The whole path on an Ollama connection: what reaches the model server, and the status the caller gets.
func TestResponseFormatThroughOllama(t *testing.T) {
	h := newHarness(t)
	tools.Register(&coreTools{e: h.e}) // so there is something for a JSON run to leave out
	t.Cleanup(func() { tools.Register(inertSet("builtin:core")) })
	var mu sync.Mutex
	var sent []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/tags":
			fmt.Fprint(w, `{"models":[{"name":"loc:1","model":"loc:1"}]}`)
		case "/api/chat":
			var b map[string]any
			_ = json.NewDecoder(r.Body).Decode(&b)
			mu.Lock()
			sent = append(sent, b)
			mu.Unlock()
			fmt.Fprintln(w, `{"message":{"content":"{\"a\":1}"},"done":true,"done_reason":"stop"}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	if _, err := h.pool.Exec(context.Background(), `INSERT INTO connection (id, kind, base_url) VALUES ('loc', 'ollama', $1)`, srv.URL); err != nil {
		t.Fatal(err)
	}
	call := func(extra string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/v1/chat/completions",
			strings.NewReader(`{"model":"loc:1","messages":[{"role":"user","content":"hi"}]`+extra+`}`))
		w := httptest.NewRecorder()
		h.e.completions(w, r.WithContext(auth.WithUser(r.Context(), h.u)))
		return w
	}
	const own = `,"tools":[{"type":"function","function":{"name":"f"}}]`
	const object = `,"response_format":{"type":"json_object"}`

	if w := call(object); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"content":"{\"a\":1}"`) {
		t.Fatalf("json run %d %s", w.Code, w.Body)
	}
	mu.Lock()
	b := sent[len(sent)-1]
	mu.Unlock()
	if b["format"] != "json" || b["tools"] != nil {
		t.Fatalf("sent format %v, tools %v", b["format"], b["tools"])
	}
	// without response_format the built-in tools are offered as before
	if w := call(""); w.Code != http.StatusOK {
		t.Fatalf("plain run %d %s", w.Code, w.Body)
	}
	mu.Lock()
	b = sent[len(sent)-1]
	n := len(sent)
	mu.Unlock()
	if b["format"] != nil || b["tools"] == nil {
		t.Fatalf("plain run sent format %v, tools %v", b["format"], b["tools"])
	}
	// tool_choice "none" without tools of its own: none of Kera's either, and a resumed run keeps it that way
	if w := call(`,"tools":[],"tool_choice":"none"`); w.Code != http.StatusOK {
		t.Fatalf("no-tools run %d %s", w.Code, w.Body)
	}
	mu.Lock()
	b = sent[len(sent)-1]
	mu.Unlock()
	if b["tools"] != nil || b["format"] != nil {
		t.Fatalf("no-tools run sent tools %v, format %v", b["tools"], b["format"])
	}
	if x := (&exec{m: &models.Resolved{}, req: &Request{ToolChoice: &provider.ToolChoice{Mode: "none"}}}); !storedOf(x).NoTools {
		t.Fatal("a resumed run would get tools back")
	}
	// an attached file goes into the prompt: with no view_file, its name alone would invite a made-up answer
	f, err := h.e.Files.CreateText(context.Background(), "u1", "note.txt", "the code word is heron", nil)
	if err != nil {
		t.Fatal(err)
	}
	if w := call(object + `,"files":[{"type":"file","id":"` + f.ID + `"}]`); w.Code != http.StatusOK {
		t.Fatalf("file run %d %s", w.Code, w.Body)
	}
	mu.Lock()
	msgs := fmt.Sprint(sent[len(sent)-1]["messages"])
	n = len(sent)
	mu.Unlock()
	if !strings.Contains(msgs, "the code word is heron") {
		t.Fatalf("the file text was not sent: %s", msgs)
	}
	for extra, code := range map[string]string{object + own: "unsupported_response_format", `,"tool_choice":"required"` + own: "bad_tool_choice"} {
		if w := call(extra); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), code) {
			t.Fatalf("%s: %d %s", code, w.Code, w.Body)
		}
	}
	// a run that fails while streaming must not end like a complete answer
	if out := call(object + own + `,"stream":true`).Body.String(); !strings.Contains(out, "unsupported_response_format") ||
		strings.Contains(out, `"finish_reason":"stop"`) || strings.Contains(out, "[DONE]") {
		t.Fatalf("failed stream: %s", out)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(sent) != n {
		t.Fatalf("a refused request reached the model: %v", sent[n:])
	}
}
