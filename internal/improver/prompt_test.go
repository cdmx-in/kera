package improver

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/cdmx-in/kera/internal/evals"
)

// The improver sees what the assistant did, never what the tools returned, and nothing that quotes a held-out question.
func TestPromptShowsToolCallsNotResults(t *testing.T) {
	cases := []evals.Case{{ID: "t1", Split: "test", Q: "q", Ref: "the held out answer is forty two exactly"}}
	call := func(name, args, result string, failed bool) evals.Tool {
		return evals.Tool{Name: name, Args: json.RawMessage(args), Result: result, Error: failed}
	}
	row := evals.Row{CaseID: "d1", Q: "dev question", Usage: evals.Usage{PromptTokens: 900, CompletionTokens: 100}, Tools: []evals.Tool{
		call("search", `{"query": "refund limit"}`, "PRIVATE PASSAGE", false),
		call("search", `{"query":"the held out answer is forty two exactly"}`, "[]", false),
		call("get_page", `{"id":7}`, "STACK TRACE", true),
	}}
	for range 7 {
		row.Tools = append(row.Tools, call("search", `{}`, "x", false))
	}
	var b strings.Builder
	writeRows(&b, "Wrong answers", []evals.Row{row}, nil, cases)
	got := b.String()
	for _, want := range []string{
		"Tokens used: 1000. Tool calls: 10\n",
		`1. search {"query": "refund limit"}: returned 15 characters`,
		"2. search " + leftOut + ": returned nothing",
		`3. get_page {"id":7}: failed`,
		"  and 2 more\n",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	for _, never := range []string{"PRIVATE PASSAGE", "STACK TRACE", "forty two", "9. search"} {
		if strings.Contains(got, never) {
			t.Errorf("%q must not be in:\n%s", never, got)
		}
	}
}

func TestChangedLines(t *testing.T) {
	got := changedLines("Be brief.\nCite sources.\n", "Cite sources.\n\n  Search twice.\n")
	if want := "    + Search twice.\n    - Be brief."; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
	if got := changedLines("a\nb", "b\na"); got != "" {
		t.Errorf("a moved line is no change: %q", got)
	}
}
