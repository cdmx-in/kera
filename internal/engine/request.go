package engine

import (
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/models"
	"github.com/cdmx-in/kera/internal/provider"
)

// Request is POST /api/chat/completions: an OpenAI body plus Kera / Open
// WebUI extensions.
type Request struct {
	Model        string          `json:"model"`
	Messages     []WireMessage   `json:"messages"`
	Stream       bool            `json:"stream"`
	StreamFormat string          `json:"stream_format"` // "events" = native dialect
	ChatID       string          `json:"chat_id"`
	ID           string          `json:"id"` // assistant message id
	ParentID     string          `json:"parent_id"`
	UserMessage  *UserMessage    `json:"user_message"`
	Files        []FileAttach    `json:"files"`
	Features     map[string]bool `json:"features"`
	ToolIDs      []string        `json:"tool_ids"`
	Tools        []WireTool      `json:"tools"` // passthrough: the caller runs these
	Temporary    bool            `json:"temporary"`

	Params     map[string]any       `json:"-"` // generation options from the body
	ToolChoice *provider.ToolChoice `json:"-"` // for the caller's own Tools only

	// In-process only (never decoded from HTTP). Unattended: nobody is watching
	// (a scheduled run), so questions are refused at once and a requested tool
	// server that cannot join fails the run. Preface is text for the model that
	// is not the user's own words (saved notes), sent as a separate user turn so
	// its links are no consent and the guardrails and hooks still see it.
	Unattended bool   `json:"-"`
	Preface    string `json:"-"`
	// ReadOnly is a test run: only tools their server declares read-only (and the built-in sets
	// that change nothing outside the run) are offered, so a trial cannot write to a connected app.
	ReadOnly bool `json:"-"`
	// NoWrites withholds the same tools as ReadOnly and refuses questions at once, but says nothing about it in the
	// prompt or the answer: an eval scores the answer, so it must read as a person's would. Stored chats do not use it.
	NoWrites bool `json:"-"`
	// Variant answers as the assistant Model would with these instructions, base model and effort (an improvement
	// round tries a version before anyone gets it). Stored chats do not use it.
	Variant *models.Variant `json:"-"`
	// CoworkPrompt runs a request without a chat as a Cowork task does, with these task instructions in place of the
	// cowork.prompt setting.
	CoworkPrompt string `json:"-"`
	// Origin names what started a run that no person sent: "schedule:<task>" or "test:<user>". It is stored with
	// the run, so a resumed run keeps it, and tools read it from their context (Origin).
	Origin string `json:"-"`
}

// UserMessage is the new user turn the web app sends with a completion.
type UserMessage struct {
	ID       string          `json:"id"`
	ParentID *string         `json:"parentId"`
	Content  string          `json:"content"`
	Files    json.RawMessage `json:"files"`
}

// FileAttach references an uploaded file or a knowledge collection.
type FileAttach struct {
	Type string `json:"type"` // file | collection | image
	ID   string `json:"id"`
}

// WireMessage is an OpenAI chat message.
type WireMessage struct {
	Role       string          `json:"role"`
	Content    json.RawMessage `json:"content"`
	ToolCalls  []WireToolCall  `json:"tool_calls,omitempty"`
	ToolCallID string          `json:"tool_call_id,omitempty"`
	Name       string          `json:"name,omitempty"`
	Files      []FileAttach    `json:"files,omitempty"`
}

// WireToolCall is an OpenAI tool call.
type WireToolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

// WireTool is an OpenAI tool definition.
type WireTool struct {
	Type     string `json:"type"`
	Function struct {
		Name        string          `json:"name"`
		Description string          `json:"description"`
		Parameters  json.RawMessage `json:"parameters"`
	} `json:"function"`
}

// paramKeys are the body keys copied into provider params (request values
// win over the preset's).
var paramKeys = []string{"temperature", "top_p", "max_tokens", "seed", "stop", "reasoning_effort",
	"frequency_penalty", "presence_penalty", "response_format", "num_ctx", "think", "keep_alive", "top_k", "min_p", "repeat_penalty"}

func decodeRequest(r *http.Request) (*Request, error) {
	body, err := io.ReadAll(http.MaxBytesReader(nil, r.Body, 64<<20))
	if err != nil {
		return nil, api.Errf(http.StatusRequestEntityTooLarge, "too_large", "request body too large")
	}
	var req Request
	if err := json.Unmarshal(body, &req); err != nil {
		return nil, api.Errf(http.StatusBadRequest, "bad_json", "invalid JSON body: "+err.Error())
	}
	var all map[string]any
	_ = json.Unmarshal(body, &all)
	req.Params = map[string]any{}
	if p, ok := all["params"].(map[string]any); ok {
		for _, k := range paramKeys {
			if v, ok := p[k]; ok && v != nil {
				req.Params[k] = v
			}
		}
	}
	for _, k := range paramKeys {
		if v, ok := all[k]; ok && v != nil {
			req.Params[k] = v
		}
	}
	if v, ok := all["max_completion_tokens"]; ok && v != nil {
		req.Params["max_tokens"] = v
	}
	if req.Model == "" {
		return nil, api.Errf(http.StatusBadRequest, "model_required", "model is required")
	}
	if err := checkResponseFormat(req.Params["response_format"]); err != nil {
		return nil, err
	}
	if req.ToolChoice, err = toolChoice(all["tool_choice"], req.Tools); err != nil {
		return nil, err
	}
	return &req, nil
}

// checkResponseFormat refuses a response_format that would otherwise be dropped on the way to the model.
func checkResponseFormat(v any) error {
	if v == nil {
		return nil
	}
	f, _ := v.(map[string]any)
	switch f["type"] {
	case "text", "json_object":
		return nil
	case "json_schema":
		spec, _ := f["json_schema"].(map[string]any)
		name, _ := spec["name"].(string)
		if _, ok := spec["schema"].(map[string]any); ok && name != "" {
			return nil
		}
		return api.FieldErr("response_format", "bad_response_format", "response_format.json_schema needs a name and a schema object")
	}
	return api.FieldErr("response_format", "bad_response_format", `response_format.type must be "text", "json_object" or "json_schema"`)
}

// toolChoice decodes tool_choice. With the caller's own tools it means what it means in the OpenAI API. Without them,
// "auto" changes nothing, "none" offers the model no tools at all (Kera's own included, see offersNone), and the forcing
// modes are refused: "required" on Kera's tool loop would force a call in every round.
func toolChoice(v any, own []WireTool) (*provider.ToolChoice, error) {
	bad := func(msg string) (*provider.ToolChoice, error) {
		return nil, api.FieldErr("tool_choice", "bad_tool_choice", msg)
	}
	var c provider.ToolChoice
	switch t := v.(type) {
	case nil:
		return nil, nil
	case string:
		if t != "auto" && t != "none" && t != "required" {
			return bad(`tool_choice must be "auto", "none", "required" or a function`)
		}
		c.Mode = t
	case map[string]any:
		fn, _ := t["function"].(map[string]any)
		c.Mode = "function"
		c.Name, _ = fn["name"].(string)
		if t["type"] != "function" || !slices.ContainsFunc(clientTools(own), func(o provider.Tool) bool { return o.Name == c.Name }) {
			return bad(`tool_choice must name a function in "tools": {"type":"function","function":{"name":"..."}}`)
		}
	default:
		return bad(`tool_choice must be "auto", "none", "required" or a function`)
	}
	if len(clientTools(own)) == 0 {
		switch c.Mode {
		case "auto":
			return nil, nil
		case "none":
			return &c, nil
		}
		return bad(`tool_choice "required" needs "tools" in the same request; send "none" to give the model no tools`)
	}
	return &c, nil
}

// contentOf splits OpenAI content (a string or a list of text / image_url
// parts) into text and images.
func contentOf(raw json.RawMessage) (string, []provider.Image) {
	if len(raw) == 0 || string(raw) == "null" {
		return "", nil
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s, nil
	}
	var parts []struct {
		Type     string `json:"type"`
		Text     string `json:"text"`
		ImageURL *struct {
			URL string `json:"url"`
		} `json:"image_url"`
	}
	if json.Unmarshal(raw, &parts) != nil {
		return string(raw), nil
	}
	var texts []string
	var imgs []provider.Image
	for _, p := range parts {
		switch {
		case p.Text != "":
			texts = append(texts, p.Text)
		case p.ImageURL != nil && p.ImageURL.URL != "":
			imgs = append(imgs, provider.Image{MIME: dataMIME(p.ImageURL.URL), Data: p.ImageURL.URL})
		}
	}
	return strings.Join(texts, "\n"), imgs
}

func dataMIME(u string) string {
	if rest, ok := strings.CutPrefix(u, "data:"); ok {
		if i := strings.IndexAny(rest, ";,"); i > 0 {
			return rest[:i]
		}
	}
	return ""
}

// providerMessages converts the caller's messages.
func providerMessages(in []WireMessage) []provider.Message {
	out := make([]provider.Message, 0, len(in))
	for _, m := range in {
		text, imgs := contentOf(m.Content)
		pm := provider.Message{Role: m.Role, Content: text, Images: imgs, ToolCallID: m.ToolCallID, Name: m.Name}
		for _, tc := range m.ToolCalls {
			args := json.RawMessage(tc.Function.Arguments)
			if !json.Valid(args) {
				args = json.RawMessage("{}")
			}
			pm.ToolCalls = append(pm.ToolCalls, provider.ToolCall{ID: tc.ID, Name: tc.Function.Name, Arguments: args})
		}
		out = append(out, pm)
	}
	return out
}

// clientTools converts passthrough tool definitions.
func clientTools(in []WireTool) []provider.Tool {
	var out []provider.Tool
	for _, t := range in {
		if t.Function.Name == "" {
			continue
		}
		params := t.Function.Parameters
		if len(params) == 0 {
			params = json.RawMessage(`{"type":"object","properties":{}}`)
		}
		out = append(out, provider.Tool{Name: t.Function.Name, Description: t.Function.Description, Parameters: params})
	}
	return out
}
