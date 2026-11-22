// Package evals is Admin > Evals: question sets with required facts, runs that
// ask a model every question N times and score the answers, results, summary
// statistics with intervals, and import/export of the command-line harness's
// raw JSON. Admin-only; results contain whatever the knowledge base returned.
package evals

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"

	"github.com/cdmx-in/kera/internal/api"
)

const (
	maxCases    = 500
	maxText     = 20000
	maxPatterns = 40
)

// Case is one question. In JSON it is an object, or the legacy triple
// [question, reference, facts]. Facts is a list of required facts, each a list
// of alternative case-insensitive regular expressions.
type Case struct {
	ID         string          `json:"id"`
	Cat        string          `json:"cat,omitempty"`
	Split      string          `json:"split,omitempty"`
	Q          string          `json:"q"`
	Ref        string          `json:"ref"`
	Facts      [][]string      `json:"facts"`
	Answerable bool            `json:"answerable"`
	Tools      []string        `json:"tools,omitempty"`
	Sources    json.RawMessage `json:"sources,omitempty"`
	Note       string          `json:"note,omitempty"`
}

// UnmarshalJSON accepts the object form (answerable defaults to true) and the triple.
func (c *Case) UnmarshalJSON(b []byte) error {
	if b = bytes.TrimSpace(b); len(b) > 0 && b[0] == '[' {
		var t []json.RawMessage
		if err := json.Unmarshal(b, &t); err != nil || len(t) != 3 {
			return fmt.Errorf("a question given as a list needs [question, reference, facts]")
		}
		*c = Case{Answerable: true}
		for i, dst := range []any{&c.Q, &c.Ref, &c.Facts} {
			if err := json.Unmarshal(t[i], dst); err != nil {
				return fmt.Errorf("question list item %d: %w", i+1, err)
			}
		}
		return nil
	}
	type plain Case
	p := plain{Answerable: true}
	if err := json.Unmarshal(b, &p); err != nil {
		return err
	}
	*c = Case(p)
	return nil
}

// Set is a named list of cases; System is the prompt used only for a bare-model baseline run.
type Set struct {
	Name        string
	Description string
	System      string
	Cases       []Case
}

// ParseSet reads a set from a file {title|name, description, system, cases}, or a bare list of cases
// (then name must be given). It validates and numbers unnamed cases.
func ParseSet(raw []byte, name string) (Set, error) {
	var file struct {
		Title       string `json:"title"`
		Name        string `json:"name"`
		Description string `json:"description"`
		System      string `json:"system"`
		Cases       []Case `json:"cases"`
	}
	raw = bytes.TrimSpace(raw)
	if len(raw) > 0 && raw[0] == '[' {
		if err := json.Unmarshal(raw, &file.Cases); err != nil {
			return Set{}, bad("cases", err.Error())
		}
	} else if err := json.Unmarshal(raw, &file); err != nil {
		return Set{}, bad("cases", err.Error())
	}
	s := Set{Name: strings.TrimSpace(firstOf(name, file.Name, file.Title)), Description: file.Description, System: file.System, Cases: file.Cases}
	if s.Name == "" {
		return Set{}, bad("name", "give the set a name")
	}
	return s, s.normalize()
}

func firstOf(v ...string) string {
	for _, s := range v {
		if strings.TrimSpace(s) != "" {
			return s
		}
	}
	return ""
}

func bad(field, msg string) error { return api.FieldErr(field, "bad_set", msg) }

// normalize numbers unnamed cases and checks everything a run relies on.
func (s *Set) normalize() error {
	if len(s.Cases) == 0 || len(s.Cases) > maxCases {
		return bad("cases", fmt.Sprintf("a set needs 1 to %d questions", maxCases))
	}
	seen := map[string]bool{}
	for i := range s.Cases {
		c := &s.Cases[i]
		if c.ID == "" {
			c.ID = fmt.Sprintf("q%02d", i+1)
		}
		switch {
		case seen[c.ID]:
			return bad("cases", "duplicate question id "+c.ID)
		case strings.TrimSpace(c.Q) == "" || len(c.Q) > maxText || len(c.Ref) > maxText:
			return bad("cases", "question "+c.ID+" needs text (up to 20000 characters)")
		case c.Split != "" && c.Split != "dev" && c.Split != "test":
			return bad("cases", "question "+c.ID+": split must be dev or test")
		}
		seen[c.ID] = true
		if _, err := compileFacts(c.Facts); err != nil {
			return bad("cases", fmt.Sprintf("question %s: %v", c.ID, err))
		}
	}
	return nil
}

// compileFacts compiles each pattern case-insensitively. The pattern syntax is Go's (RE2): no lookahead or backreferences.
func compileFacts(facts [][]string) ([][]*regexp.Regexp, error) {
	if len(facts) > maxPatterns {
		return nil, fmt.Errorf("at most %d required facts", maxPatterns)
	}
	out := make([][]*regexp.Regexp, len(facts))
	for i, alts := range facts {
		if len(alts) == 0 || len(alts) > maxPatterns {
			return nil, fmt.Errorf("fact %d needs 1 to %d patterns", i+1, maxPatterns)
		}
		for _, p := range alts {
			re, err := regexp.Compile("(?i)" + p)
			if err != nil {
				return nil, fmt.Errorf("fact %d: pattern %q: %v", i+1, p, err)
			}
			out[i] = append(out[i], re)
		}
	}
	return out, nil
}

// needsFacts reports the first answerable-or-not case without required facts (a set built by importing a run
// has none: it can be viewed and compared but not run).
func needsFacts(cases []Case) error {
	for _, c := range cases {
		if len(c.Facts) == 0 {
			return api.Errf(http.StatusBadRequest, "no_facts", "question "+c.ID+" has no required facts, so its answers cannot be scored; import the question file to run this set")
		}
	}
	return nil
}
