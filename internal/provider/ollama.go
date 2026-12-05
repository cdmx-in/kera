package provider

import (
	"bufio"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"iter"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"
)

// ollama speaks Ollama's native API (/api/chat, /api/tags, /api/embed).
type ollama struct{ conn }

var (
	ollamaOptions = []string{"num_ctx", "temperature", "top_p", "top_k", "min_p", "seed", "stop", "repeat_penalty", "num_predict", "max_tokens"}
	ollamaRename  = map[string]string{"max_tokens": "num_predict"}
)

func (o *ollama) payload(req Request) map[string]any {
	msgs := make([]map[string]any, 0, len(req.Messages))
	for _, m := range req.Messages {
		mm := map[string]any{"role": m.Role, "content": m.Content}
		if len(m.Images) > 0 {
			imgs := make([]string, 0, len(m.Images))
			for _, img := range m.Images {
				// ponytail: Ollama only takes base64; http(s) image URLs are passed as-is and
				// rejected by Ollama. The engine sends stored files as base64.
				d := img.Data
				if i := strings.Index(d, ";base64,"); strings.HasPrefix(d, "data:") && i > 0 {
					d = d[i+len(";base64,"):]
				}
				imgs = append(imgs, d)
			}
			mm["images"] = imgs
		}
		if len(m.ToolCalls) > 0 {
			calls := make([]map[string]any, 0, len(m.ToolCalls))
			for _, tc := range m.ToolCalls {
				calls = append(calls, map[string]any{"id": tc.ID, "function": map[string]any{
					"name": tc.Name, "arguments": json.RawMessage(argsString(tc.Arguments))}})
			}
			mm["tool_calls"] = calls
		}
		if m.Role == "tool" && m.Name != "" {
			mm["tool_name"] = m.Name
		}
		msgs = append(msgs, mm)
	}
	body := map[string]any{"model": req.Model, "messages": msgs, "stream": true}
	// Ollama has no tool_choice: "none" is not offering the tools (the engine refuses the forcing modes)
	if len(req.Tools) > 0 && (req.ToolChoice == nil || req.ToolChoice.Mode != "none") {
		body["tools"] = functionTools(req.Tools)
	}
	switch kind, spec := JSONFormat(req.Params); kind {
	case "json_object":
		body["format"] = "json"
	case "json_schema":
		body["format"] = spec["schema"]
	}
	opts := map[string]any{}
	pick(req.Params, opts, ollamaOptions, ollamaRename)
	if len(opts) > 0 {
		body["options"] = opts
	}
	pick(req.Params, body, []string{"keep_alive", "think"}, nil)
	if _, ok := body["think"]; !ok {
		// gpt-oss style models take a level instead of a boolean.
		pick(req.Params, body, []string{"reasoning_effort"}, map[string]string{"reasoning_effort": "think"})
	}
	return body
}

// functionTools renders tools in the {"type":"function","function":{...}} shape
// shared by Ollama and OpenAI chat-completions.
func functionTools(tools []Tool) []map[string]any {
	out := make([]map[string]any, 0, len(tools))
	for _, t := range tools {
		out = append(out, map[string]any{"type": "function", "function": map[string]any{
			"name": t.Name, "description": t.Description, "parameters": schema(t.Parameters)}})
	}
	return out
}

func schema(p json.RawMessage) json.RawMessage {
	if len(p) == 0 {
		return json.RawMessage(`{"type":"object","properties":{}}`)
	}
	return p
}

type ollamaChunk struct {
	Message struct {
		Content   string `json:"content"`
		Thinking  string `json:"thinking"`
		ToolCalls []struct {
			ID       string `json:"id"`
			Function struct {
				Name      string          `json:"name"`
				Arguments json.RawMessage `json:"arguments"`
			} `json:"function"`
		} `json:"tool_calls"`
	} `json:"message"`
	Done            bool   `json:"done"`
	DoneReason      string `json:"done_reason"`
	PromptEvalCount int    `json:"prompt_eval_count"`
	EvalCount       int    `json:"eval_count"`
	Error           string `json:"error"`
}

// Stream implements Client. Ollama sends each tool call whole, so calls are
// emitted as they arrive (with a generated id when Ollama gives none).
func (o *ollama) Stream(ctx context.Context, req Request) iter.Seq2[Event, error] {
	return func(yield func(Event, error) bool) {
		body, err := o.send(ctx, http.MethodPost, o.base+"/api/chat", o.payload(req), req.Headers)
		if err != nil {
			yield(Event{}, err)
			return
		}
		defer body.Close()
		calls := 0
		for line, err := range lines(body) {
			if err != nil {
				yield(Event{}, fmt.Errorf("ollama stream: %w", err))
				return
			}
			var c ollamaChunk
			if err := json.Unmarshal(line, &c); err != nil {
				yield(Event{}, fmt.Errorf("ollama stream: decode chunk: %w", err))
				return
			}
			if c.Error != "" {
				yield(Event{}, fmt.Errorf("ollama: %s", c.Error))
				return
			}
			if c.Message.Thinking != "" && !yield(Event{Kind: EventReasoning, Text: c.Message.Thinking}, nil) {
				return
			}
			if c.Message.Content != "" && !yield(Event{Kind: EventText, Text: c.Message.Content}, nil) {
				return
			}
			for _, tc := range c.Message.ToolCalls {
				id := tc.ID
				if id == "" {
					id = newCallID()
				}
				calls++
				a := tc.Function.Arguments
				if len(a) == 0 || string(a) == "null" {
					a = json.RawMessage("{}")
				}
				if !yield(Event{Kind: EventToolCall, ToolCall: ToolCall{ID: id, Name: tc.Function.Name, Arguments: a}}, nil) {
					return
				}
			}
			if c.Done {
				if !yield(Event{Kind: EventUsage, Usage: Usage{PromptTokens: c.PromptEvalCount, CompletionTokens: c.EvalCount}}, nil) {
					return
				}
				reason := c.DoneReason
				if calls > 0 {
					reason = "tool_calls"
				}
				yield(Event{Kind: EventDone, FinishReason: reason}, nil)
				return
			}
		}
		yield(Event{}, errors.New("ollama stream: ended before done"))
	}
}

// ListModels implements Client via GET /api/tags.
func (o *ollama) ListModels(ctx context.Context) ([]string, error) {
	var out struct {
		Models []struct {
			Name  string `json:"name"`
			Model string `json:"model"`
		} `json:"models"`
	}
	if err := o.getJSON(ctx, o.base+"/api/tags", &out); err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(out.Models))
	for _, m := range out.Models {
		id := m.Model
		if id == "" {
			id = m.Name
		}
		ids = append(ids, id)
	}
	return ids, nil
}

// ModelKinds implements KindLister via POST /api/show: a model whose
// capabilities lack "completion" cannot chat (embedding models report only
// "embedding"). Models /api/show cannot describe are left out.
func (o *ollama) ModelKinds(ctx context.Context, ids []string) (map[string]string, error) {
	out := map[string]string{}
	var firstErr error
	for _, id := range ids {
		var show struct {
			Capabilities []string `json:"capabilities"`
		}
		if err := o.postJSON(ctx, o.base+"/api/show", map[string]any{"model": id}, &show); err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		if len(show.Capabilities) > 0 && !slices.Contains(show.Capabilities, "completion") {
			out[id] = ModelEmbedding
		}
	}
	if len(out) == 0 && firstErr != nil {
		return nil, firstErr
	}
	return out, nil
}

// Embed implements Client via POST /api/embed.
func (o *ollama) Embed(ctx context.Context, model string, texts []string) ([][]float32, error) {
	var out struct {
		Embeddings [][]float32 `json:"embeddings"`
	}
	if err := o.postJSON(ctx, o.base+"/api/embed", map[string]any{"model": model, "input": texts}, &out); err != nil {
		return nil, err
	}
	if len(out.Embeddings) != len(texts) {
		return nil, fmt.Errorf("ollama embed: got %d vectors for %d texts", len(out.Embeddings), len(texts))
	}
	return out.Embeddings, nil
}

// OllamaError is Ollama itself saying no, in an {"error": ...} line of a streamed answer. It is a definite answer: nothing
// was made. A broken connection or a quiet stream is not one, and the caller cannot tell what happened.
type OllamaError struct{ Path, Message string }

func (e *OllamaError) Error() string { return "ollama " + e.Path + ": " + e.Message }

// OllamaAdmin is Ollama's model management API: list, pull, show, delete, blob upload and create. It is separate
// from the chat client on purpose: the chat helpers JSON-encode a request and cancel it after DefaultIdleTimeout
// without data, while a pull or a create runs for minutes and a blob is a file of gigabytes. Here a streamed answer
// may be quiet for AdminIdle between lines (it is cancelled after that), and a file body has no time limit of its own,
// only the context.
type OllamaAdmin struct {
	cfg  Config
	base string
	// AdminIdle is how long a streamed answer (pull, create) may be quiet before it is cancelled; 30 minutes when zero.
	AdminIdle time.Duration
}

// NewOllamaAdmin returns the management client of an Ollama server; cfg.Kind is ignored.
func NewOllamaAdmin(cfg Config) (*OllamaAdmin, error) {
	if cfg.HTTP == nil {
		cfg.HTTP = http.DefaultClient
	}
	base := strings.TrimRight(cfg.BaseURL, "/")
	if base == "" {
		return nil, errors.New("provider: base URL is empty")
	}
	return &OllamaAdmin{cfg: cfg, base: base}, nil
}

// OllamaCreate is a model to create: from another model with LoRA adapters, or from files (a GGUF) with the template,
// system prompt and parameters to give it. Files and Adapters map a file name to the digest of its blob.
type OllamaCreate struct {
	Name       string
	From       string
	Files      map[string]string
	Adapters   map[string]string
	Template   string
	System     string
	Parameters map[string]any
}

// OllamaShow is what a model's /api/show says that a copy needs.
type OllamaShow struct {
	Template   string
	System     string
	Parameters map[string]any
}

// do sends one request. A non-2xx answer is an *HTTPError; the caller closes the body of a 2xx one.
func (o *OllamaAdmin) do(ctx context.Context, method, path string, body io.Reader, size int64, contentType string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, o.base+path, body)
	if err != nil {
		return nil, fmt.Errorf("provider: %w", err)
	}
	if size >= 0 && body != nil {
		req.ContentLength = size // an *os.File would otherwise be sent chunked, which Ollama's blob upload does not need but proxies dislike
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if o.cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+o.cfg.APIKey)
	}
	for k, vs := range o.cfg.Headers {
		req.Header.Del(k)
		for _, v := range vs {
			req.Header.Add(k, v)
		}
	}
	resp, err := o.cfg.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("provider: %s %s: %w", method, path, err)
	}
	if resp.StatusCode/100 != 2 {
		excerpt, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		resp.Body.Close()
		return nil, &HTTPError{Method: method, URL: o.base + path, Status: resp.StatusCode, Body: strings.TrimSpace(string(excerpt))}
	}
	return resp, nil
}

func (o *OllamaAdmin) postJSON(ctx context.Context, path string, payload any) (*http.Response, error) {
	b, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("provider: encode request: %w", err)
	}
	return o.do(ctx, http.MethodPost, path, strings.NewReader(string(b)), int64(len(b)), "application/json")
}

// Models lists the names on the server (GET /api/tags).
func (o *OllamaAdmin) Models(ctx context.Context) ([]string, error) {
	resp, err := o.do(ctx, http.MethodGet, "/api/tags", nil, -1, "")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var out struct {
		Models []struct{ Name, Model string } `json:"models"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxBody)).Decode(&out); err != nil {
		return nil, fmt.Errorf("provider: decode /api/tags: %w", err)
	}
	names := make([]string, 0, len(out.Models))
	for _, m := range out.Models {
		names = append(names, cmp.Or(m.Model, m.Name))
	}
	return names, nil
}

// OllamaHas says whether names (as /api/tags lists them) holds name; "m" and "m:latest" are the same model.
func OllamaHas(names []string, name string) bool {
	norm := func(s string) string { return strings.TrimSuffix(s, ":latest") }
	for _, n := range names {
		if norm(n) == norm(name) {
			return true
		}
	}
	return false
}

// stream reads the NDJSON progress of a pull or a create. A line {"error": "..."} ends it with that error; no line
// within AdminIdle cancels it; a stream that ends without {"status": "success"} is an error.
func (o *OllamaAdmin) stream(ctx context.Context, path string, payload any, progress func(status string, done, total int64)) error {
	idle := o.AdminIdle
	if idle <= 0 {
		idle = 30 * time.Minute
	}
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	timer := time.AfterFunc(idle, func() { cancel(ErrIdleTimeout) })
	defer timer.Stop()
	resp, err := o.postJSON(ctx, path, payload)
	if err != nil {
		if errors.Is(context.Cause(ctx), ErrIdleTimeout) {
			return ErrIdleTimeout
		}
		return err
	}
	defer resp.Body.Close()
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 0, 64<<10), 1<<20)
	ok := false
	for sc.Scan() {
		timer.Reset(idle)
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var l struct {
			Status           string `json:"status"`
			Error            string `json:"error"`
			Completed, Total int64
		}
		if err := json.Unmarshal([]byte(line), &l); err != nil {
			return fmt.Errorf("ollama %s: unreadable line", path)
		}
		if l.Error != "" {
			return &OllamaError{Path: path, Message: l.Error}
		}
		if l.Status == "success" {
			ok = true
		}
		if progress != nil {
			progress(l.Status, l.Completed, l.Total)
		}
	}
	if err := sc.Err(); err != nil {
		if errors.Is(context.Cause(ctx), ErrIdleTimeout) {
			return ErrIdleTimeout
		}
		return fmt.Errorf("ollama %s: %w", path, err)
	}
	if !ok {
		return fmt.Errorf("ollama %s: the answer ended before success", path)
	}
	return nil
}

// Pull downloads a model (POST /api/pull, streamed).
func (o *OllamaAdmin) Pull(ctx context.Context, name string, progress func(status string, done, total int64)) error {
	return o.stream(ctx, "/api/pull", map[string]any{"model": name, "name": name, "stream": true}, progress)
}

// Create makes a model (POST /api/create, streamed). Both "model" and the older "name" are sent.
func (o *OllamaAdmin) Create(ctx context.Context, c OllamaCreate, progress func(status string, done, total int64)) error {
	body := map[string]any{"model": c.Name, "name": c.Name, "stream": true}
	if c.From != "" {
		body["from"] = c.From
	}
	if len(c.Files) > 0 {
		body["files"] = c.Files
	}
	if len(c.Adapters) > 0 {
		body["adapters"] = c.Adapters
	}
	if c.Template != "" {
		body["template"] = c.Template
	}
	if c.System != "" {
		body["system"] = c.System
	}
	if len(c.Parameters) > 0 {
		body["parameters"] = c.Parameters
	}
	return o.stream(ctx, "/api/create", body, progress)
}

// Delete removes a model (DELETE /api/delete).
func (o *OllamaAdmin) Delete(ctx context.Context, name string) error {
	b, _ := json.Marshal(map[string]any{"model": name, "name": name})
	resp, err := o.do(ctx, http.MethodDelete, "/api/delete", strings.NewReader(string(b)), int64(len(b)), "application/json")
	if err != nil {
		return err
	}
	return resp.Body.Close()
}

// Show reads the template, system prompt and parameters of a model (POST /api/show).
// ponytail: Ollama prints parameters as text lines ("stop \"x\"", "temperature 0.7"); this reads numbers, quoted
// strings and repeated stop lines, and keeps anything else as a string.
func (o *OllamaAdmin) Show(ctx context.Context, name string) (OllamaShow, error) {
	resp, err := o.postJSON(ctx, "/api/show", map[string]any{"model": name, "name": name})
	if err != nil {
		return OllamaShow{}, err
	}
	defer resp.Body.Close()
	var out struct {
		Template, System, Parameters string
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxBody)).Decode(&out); err != nil {
		return OllamaShow{}, fmt.Errorf("provider: decode /api/show: %w", err)
	}
	return OllamaShow{Template: out.Template, System: out.System, Parameters: parseOllamaParameters(out.Parameters)}, nil
}

func parseOllamaParameters(text string) map[string]any {
	out := map[string]any{}
	for _, line := range strings.Split(text, "\n") {
		key, val, ok := strings.Cut(strings.TrimSpace(line), " ")
		val = strings.TrimSpace(val)
		if !ok || val == "" {
			continue
		}
		var v any = val
		if u, err := strconv.Unquote(val); err == nil {
			v = u
		} else if f, err := strconv.ParseFloat(val, 64); err == nil {
			v = f
		}
		if key == "stop" {
			list, _ := out[key].([]string)
			out[key] = append(list, fmt.Sprint(v))
			continue
		}
		out[key] = v
	}
	return out
}

// FileDigest is the "sha256:<hex>" digest Ollama names a blob by.
func FileDigest(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return "sha256:" + hex.EncodeToString(h.Sum(nil)), nil
}

// PushBlob uploads a file as a blob unless the server has it (HEAD, then POST /api/blobs/<digest>), streaming it from
// disk, and returns its digest. Pass digest when it is known ("sha256:<hex>"), else the file is read once to compute it.
func (o *OllamaAdmin) PushBlob(ctx context.Context, path, digest string) (string, error) {
	if digest == "" {
		var err error
		if digest, err = FileDigest(path); err != nil {
			return "", err
		}
	}
	if resp, err := o.do(ctx, http.MethodHead, "/api/blobs/"+digest, nil, -1, ""); err == nil {
		resp.Body.Close()
		return digest, nil
	} else if he := (*HTTPError)(nil); !errors.As(err, &he) || he.Status != http.StatusNotFound {
		return "", err
	}
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return "", err
	}
	resp, err := o.do(ctx, http.MethodPost, "/api/blobs/"+digest, f, st.Size(), "application/octet-stream")
	if err != nil {
		return "", err
	}
	resp.Body.Close()
	return digest, nil
}

// AcceptsAdapters asks whether this server still takes LoRA adapters in /api/create. It sends a create that cannot
// succeed (a base model that does not exist) and reads which error comes back: recent Ollama refuses adapters before it
// looks at anything else, with "no longer supported". An unreachable server is an error.
func (o *OllamaAdmin) AcceptsAdapters(ctx context.Context) (bool, error) {
	probe := map[string]any{"model": "kera-probe-never-created", "from": "kera-probe-no-such-base", "stream": false,
		"adapters": map[string]string{"adapter_model.safetensors": "sha256:" + strings.Repeat("0", 64)}}
	resp, err := o.postJSON(ctx, "/api/create", probe)
	if err == nil {
		resp.Body.Close()
		return true, nil // cannot happen with a missing base; read it as "not refused"
	}
	var he *HTTPError
	if !errors.As(err, &he) {
		return false, err
	}
	return !strings.Contains(strings.ToLower(he.Body), "no longer supported"), nil
}
