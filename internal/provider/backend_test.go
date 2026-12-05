package provider

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func backendClient(t *testing.T, backend, url string) Client {
	t.Helper()
	c, err := New(Config{Kind: KindOpenAI, Backend: backend, BaseURL: url})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// Response shapes follow the vendors' docs: vLLM (docs.vllm.ai, Reasoning Outputs: the field is "reasoning"; Tool
// Calling) and llama-server (tools/server/README.md, /v1/chat/completions: "reasoning_content", usage in the last chunk).
func TestBackendStreams(t *testing.T) {
	for _, c := range []struct{ backend, reasoning string }{
		{BackendVLLM, `{"choices":[{"index":0,"delta":{"reasoning":"hm "}}]}`},
		{BackendLlamaCpp, `{"choices":[{"index":0,"delta":{"reasoning_content":"hm "}}]}`},
	} {
		srv, got := stub(t, 200, "text/event-stream", sse(c.reasoning,
			`{"choices":[{"index":0,"delta":{"content":"ok"}}]}`,
			`{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"lookup","arguments":"{\"q\":\"x\"}"}}]}}]}`,
			`{"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}`,
			`{"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":4,"total_tokens":16,"prompt_tokens_details":{"cached_tokens":8}}}`,
			`[DONE]`)...)
		evs, err := collect(backendClient(t, c.backend, srv.URL).Stream(context.Background(), Request{Model: "m", Messages: history, Tools: tools,
			Params: map[string]any{"think": false, "top_k": 20, "min_p": 0.1, "repeat_penalty": 1.05, "num_ctx": 4096, "keep_alive": "5m",
				"chat_template_kwargs": map[string]any{"preserve_thinking": true}}}))
		if err != nil {
			t.Fatalf("%s: %v", c.backend, err)
		}
		if text(evs, EventReasoning) != "hm " || text(evs, EventText) != "ok" || len(calls(evs)) != 1 {
			t.Fatalf("%s: events %+v", c.backend, evs)
		}
		if u := usageOf(evs); u.PromptTokens != 12 || u.CachedTokens == nil || *u.CachedTokens != 8 {
			t.Fatalf("%s: usage %+v", c.backend, u)
		}
		b := got.body
		if dig(b, "top_k") != float64(20) || dig(b, "min_p") != 0.1 || dig(b, "chat_template_kwargs", "enable_thinking") != false ||
			dig(b, "chat_template_kwargs", "preserve_thinking") != true || dig(b, "num_ctx") != nil || dig(b, "keep_alive") != nil {
			t.Fatalf("%s: body %v", c.backend, b)
		}
		// vLLM's name for the repetition penalty differs from llama-server's
		if (c.backend == BackendVLLM) != (dig(b, "repetition_penalty") == 1.05) || (c.backend == BackendVLLM) == (dig(b, "repeat_penalty") == 1.05) {
			t.Fatalf("%s: penalty field in %v", c.backend, b)
		}
	}
}

// Without a backend (OpenAI itself, LiteLLM) nothing beyond the OpenAI fields is sent: such servers can answer 400.
func TestNoBackendSendsOnlyOpenAIFields(t *testing.T) {
	srv, got := stub(t, 200, "text/event-stream", sse(`{"choices":[{"delta":{"content":"a"},"finish_reason":"stop"}]}`, `[DONE]`)...)
	_, err := collect(backendClient(t, "", srv.URL).Stream(context.Background(), Request{Model: "m", Messages: history,
		Params: map[string]any{"think": false, "top_k": 20, "min_p": 0.1, "repeat_penalty": 1.05, "chat_template_kwargs": map[string]any{"a": 1}}}))
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"think", "top_k", "min_p", "repeat_penalty", "repetition_penalty", "chat_template_kwargs"} {
		if _, ok := got.body[k]; ok {
			t.Errorf("%s was sent", k)
		}
	}
}

// vLLM: max_model_len in GET /v1/models (docs.vllm.ai, serving.py show_available_models).
// llama-server: default_generation_settings.n_ctx in GET /props, which sits next to /v1 (tools/server/README.md).
func TestModelWindows(t *testing.T) {
	var paths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		switch r.URL.Path {
		case "/v1/models":
			w.Write([]byte(`{"object":"list","data":[{"id":"qwen","object":"model","root":"/m/qwen","max_model_len":32768},{"id":"lora-a","parent":"qwen"}]}`))
		case "/props":
			w.Write([]byte(`{"default_generation_settings":{"id":0,"n_ctx":8192,"params":{}},"total_slots":1}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	vw, ok := backendClient(t, BackendVLLM, srv.URL+"/v1").(WindowLister)
	if !ok {
		t.Fatal("not a WindowLister")
	}
	w, err := vw.ModelWindows(context.Background(), []string{"qwen", "lora-a"})
	if err != nil || len(w) != 1 || w["qwen"] != 32768 {
		t.Fatalf("vllm windows %v %v", w, err)
	}
	lw := backendClient(t, BackendLlamaCpp, srv.URL).(WindowLister)
	if w, err = lw.ModelWindows(context.Background(), []string{"m.gguf"}); err != nil || w["m.gguf"] != 8192 {
		t.Fatalf("llamacpp windows %v %v", w, err)
	}
	// router mode lists several models: /props belongs to none of them
	paths = nil
	if w, err = lw.ModelWindows(context.Background(), []string{"a", "b"}); err != nil || len(w) != 0 || len(paths) != 0 {
		t.Fatalf("router windows %v %v %v", w, err, paths)
	}
	// no backend: nothing to ask
	if w, err = backendClient(t, "", srv.URL).(WindowLister).ModelWindows(context.Background(), []string{"x"}); err != nil || len(w) != 0 {
		t.Fatalf("plain windows %v %v", w, err)
	}
}

// llama-server answers 400 type exceed_context_size_error (tools/server/server-context.cpp); a model still loading
// answers 503 (README, GET /health), which is not an overflow.
func TestLlamaServerOverflow(t *testing.T) {
	for _, body := range []string{
		`{"error":{"code":400,"message":"request (9000 tokens) exceeds the available context size (8192 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":9000,"n_ctx":8192}}`,
		`{"error":{"code":400,"message":"input (9000 tokens) is larger than the max context size (8192 tokens). skipping","type":"exceed_context_size_error"}}`,
	} {
		if !IsContextOverflow(&HTTPError{Status: 400, Body: body}) {
			t.Errorf("not an overflow: %s", body)
		}
	}
	if IsContextOverflow(&HTTPError{Status: 503, Body: `{"error":{"code":503,"message":"Loading model","type":"unavailable_error"}}`}) {
		t.Error("a loading model is not an overflow")
	}
}
