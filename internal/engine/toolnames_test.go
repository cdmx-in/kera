package engine

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/cdmx-in/kera/internal/tools"
)

func TestResolveName(t *testing.T) {
	table := map[string]toolEntry{"get_messages": {}, "list_spaces": {}}
	for in, want := range map[string]string{
		"get_messages": "get_messages", // exact
		"getMessages":  "get_messages",
		"get-messages": "get_messages",
		"GET_MESSAGES": "get_messages",
		"getMessage":   "getMessage", // not a spelling of a tool
		"nope":         "nope",
	} {
		if got := resolveName(table, in); got != want {
			t.Errorf("resolveName(%q) = %q, want %q", in, got, want)
		}
	}
	// two tools that differ only by '_': nothing is guessed, and an exact name still wins
	amb := map[string]toolEntry{"a_b": {}, "ab": {}}
	for _, in := range []string{"A-B", "ab", "a_b"} {
		if got := resolveName(amb, in); got != in {
			t.Errorf("resolveName(%q) = %q, want it unchanged", in, got)
		}
	}
}

func TestUnknownArgs(t *testing.T) {
	spec := tools.Spec{Name: "get_messages", Parameters: json.RawMessage(
		`{"type":"object","properties":{"space_id":{},"message_filter":{},"page_size":{}}}`)}
	got := unknownArgs(spec, json.RawMessage(`{"space_id":"s","time_filter":"x"}`))
	for _, want := range []string{"get_messages does not take time_filter", "message_filter, page_size, space_id"} {
		if !strings.Contains(got, want) {
			t.Errorf("hint %q lacks %q", got, want)
		}
	}
	if strings.Contains(got, "does not take space_id") {
		t.Errorf("a known argument is named as unknown: %q", got)
	}
	if got := unknownArgs(spec, json.RawMessage(`{"space_id":"s"}`)); got != "" {
		t.Errorf("known arguments gave %q", got)
	}
	if got := unknownArgs(tools.Spec{Name: "t", Parameters: json.RawMessage(`{"type":"object"}`)}, json.RawMessage(`{"x":1}`)); got != "" {
		t.Errorf("a schema without properties gave %q", got)
	}
	for _, args := range []string{`"text"`, `[1]`, ``, `null`} {
		if got := unknownArgs(spec, json.RawMessage(args)); got != "" {
			t.Errorf("arguments %q gave %q", args, got)
		}
	}
}
