package provider

import (
	"encoding/json"
	"testing"
)

// response_format and tool_choice reach each protocol in its own shape.
func TestResponseFormatAndToolChoice(t *testing.T) {
	schema := map[string]any{"type": "object"}
	jsonSchema := map[string]any{"type": "json_schema", "json_schema": map[string]any{"name": "r", "strict": true, "schema": schema}}
	object := map[string]any{"type": "json_object"}
	named := &ToolChoice{Mode: "function", Name: "lookup"}
	cases := []struct {
		name, kind string
		format     any
		choice     *ToolChoice
		noTools    bool
		want       map[string]string // body key -> JSON, "" = the key is absent
	}{
		{"openai schema + named", KindOpenAI, jsonSchema, named, false, map[string]string{
			"response_format": `{"json_schema":{"name":"r","schema":{"type":"object"},"strict":true},"type":"json_schema"}`,
			"tool_choice":     `{"function":{"name":"lookup"},"type":"function"}`}},
		{"openai required", KindOpenAI, nil, &ToolChoice{Mode: "required"}, false, map[string]string{"tool_choice": `"required"`, "response_format": ""}},
		{"openai no tools", KindOpenAI, nil, named, true, map[string]string{"tool_choice": ""}},
		{"responses schema + named", KindResponses, jsonSchema, named, false, map[string]string{
			"text":        `{"format":{"name":"r","schema":{"type":"object"},"strict":true,"type":"json_schema"}}`,
			"tool_choice": `{"name":"lookup","type":"function"}`, "response_format": ""}},
		{"responses object", KindResponses, object, nil, false, map[string]string{"text": `{"format":{"type":"json_object"}}`, "tool_choice": ""}},
		{"responses text", KindResponses, map[string]any{"type": "text"}, nil, false, map[string]string{"text": ""}},
		{"ollama schema", KindOllama, jsonSchema, nil, true, map[string]string{"format": `{"type":"object"}`, "response_format": ""}},
		{"ollama object", KindOllama, object, nil, true, map[string]string{"format": `"json"`}},
		{"ollama text", KindOllama, map[string]any{"type": "text"}, nil, true, map[string]string{"format": ""}},
		{"ollama none drops tools", KindOllama, nil, &ToolChoice{Mode: "none"}, false, map[string]string{"tools": "", "tool_choice": ""}},
	}
	for _, c := range cases {
		req := Request{Model: "m", Messages: history, Tools: tools, ToolChoice: c.choice, Params: map[string]any{}}
		if c.noTools {
			req.Tools = nil
		}
		if c.format != nil {
			req.Params["response_format"] = c.format
		}
		var body map[string]any
		switch c.kind {
		case KindOpenAI:
			body = (&openAI{}).payload(req)
		case KindResponses:
			body = (&responses{}).payload(req)
		default:
			body = (&ollama{}).payload(req)
		}
		for key, want := range c.want {
			v, ok := body[key]
			got := ""
			if ok {
				b, _ := json.Marshal(v)
				got = string(b)
			}
			if got != want {
				t.Errorf("%s: %s = %s, want %s", c.name, key, got, want)
			}
		}
	}
}
