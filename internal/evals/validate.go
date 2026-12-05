package evals

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"

	"github.com/cdmx-in/kera/internal/api"
)

// Warning is something about a question file that is valid but probably not what its author meant.
type Warning struct {
	ID  string `json:"id,omitempty"` // the question; empty for the set as a whole
	Msg string `json:"msg"`
}

// ProbeHit says how many required facts of a question one probe text matches. Only hits above zero are listed.
type ProbeHit struct {
	ID    string `json:"id"`
	Probe int    `json:"probe"` // index into the request's "probes"
	Found int    `json:"found"`
	Total int    `json:"total"`
}

// Check is what a question file would become, without storing anything.
type Check struct {
	OK           bool       `json:"ok"`
	Name         string     `json:"name"`
	Questions    int        `json:"questions"`
	Dev          int        `json:"dev"`
	Test         int        `json:"test"` // held out
	Unsplit      int        `json:"unsplit"`
	WithFacts    int        `json:"with_facts"`
	Unanswerable int        `json:"unanswerable"`
	Warnings     []Warning  `json:"warnings"`
	ProbeHits    []ProbeHit `json:"probe_hits"`
}

// checkSet validates raw as creating a set would and adds what a creator should look at before storing it. probes are
// texts to score against every question's facts, e.g. a bare list of source paths, which must not count as an answer.
func (s *Service) checkSet(r *http.Request, raw []byte, name string, probes []string) (Check, error) {
	out := Check{Warnings: []Warning{}, ProbeHits: []ProbeHit{}}
	set, err := ParseSet(raw, name)
	if err != nil {
		// a file without a name is valid to check, but not to store
		var ae *api.Error
		if !errors.As(err, &ae) || ae.Field != "name" {
			return out, err
		}
		if set, err = ParseSet(raw, "(unnamed)"); err != nil {
			return out, err
		}
		out.Warnings = append(out.Warnings, Warning{Msg: "the file has no name: give one with ?name= or a title"})
	}
	out.OK, out.Name, out.Questions = true, set.Name, len(set.Cases)
	if _, taken := s.st.setByName(r.Context(), set.Name); taken {
		out.Warnings = append(out.Warnings, Warning{Msg: "a set named " + set.Name + " already exists: creating this one would be refused (409)"})
	}
	seen := map[string]string{}
	for _, c := range set.Cases {
		switch c.Split {
		case "dev":
			out.Dev++
		case "test":
			out.Test++
		default:
			out.Unsplit++
		}
		if len(c.Facts) > 0 {
			out.WithFacts++
		}
		if !c.Answerable {
			out.Unanswerable++
		}
		warn := func(msg string) { out.Warnings = append(out.Warnings, Warning{ID: c.ID, Msg: msg}) }
		compiled, _ := compileFacts(c.Facts) // normalize already compiled them
		switch {
		case len(c.Facts) == 0:
			warn("no required facts: its answers cannot be scored, and a round cannot use it")
		case !c.Answerable && len(c.Facts) < 2:
			warn("not answerable but fewer than 2 required facts: ask for both that it is not documented and who would know")
		}
		if c.Split != "" && c.Ref == "" {
			warn("no reference answer: the judge has nothing to grade against")
		}
		if prev, dup := seen[strings.ToLower(strings.TrimSpace(c.Q))]; dup {
			warn("the same question as " + prev)
		}
		seen[strings.ToLower(strings.TrimSpace(c.Q))] = c.ID
		for i, alts := range compiled {
			for _, re := range alts {
				if re.MatchString("") {
					warn(fmt.Sprintf("fact %d: pattern %q matches the empty text, so the fact is always found", i+1, re.String()[4:]))
				}
			}
		}
		for p, text := range probes {
			if found := foundFacts(text, compiled); found > 0 {
				out.ProbeHits = append(out.ProbeHits, ProbeHit{ID: c.ID, Probe: p, Found: found, Total: len(compiled)})
			}
		}
	}
	if out.Dev == 0 || out.Test == 0 {
		out.Warnings = append(out.Warnings, Warning{Msg: "Improvement needs questions with split dev and questions with split test"})
	} else if out.Test < 10 {
		out.Warnings = append(out.Warnings, Warning{Msg: fmt.Sprintf("only %d held-out questions: one question moves a held-out score by %.1f points", out.Test, 100/float64(out.Test))})
	}
	return out, nil
}

// foundFacts is how many required facts text matches (factsScore, as a count).
func foundFacts(text string, facts [][]*regexp.Regexp) int {
	n := 0
	for _, alts := range facts {
		for _, re := range alts {
			if re.MatchString(text) {
				n++
				break
			}
		}
	}
	return n
}

// validateSet is a dry run of creating a set: the same checks, nothing stored. The body is a question file, plus
// optionally "probes": texts to score against every question.
func (s *Service) validateSet(w http.ResponseWriter, r *http.Request) {
	b, err := body(w, r)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	var extra struct {
		Probes []string `json:"probes"`
	}
	if t := strings.TrimSpace(string(b)); strings.HasPrefix(t, "{") {
		_ = json.Unmarshal(b, &extra) // a malformed file is reported by ParseSet
	}
	out, err := s.checkSet(r, b, r.URL.Query().Get("name"), extra.Probes)
	if err != nil {
		api.Fail(w, r, err)
		return
	}
	api.JSON(w, http.StatusOK, out)
}
