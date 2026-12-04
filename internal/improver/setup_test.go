package improver

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/cdmx-in/kera/internal/evals"
)

func TestCreateTargetWithSettings(t *testing.T) {
	g := newRig(t)
	var start struct {
		Settings Settings `json:"settings"`
		Model    string   `json:"model"`
		Managed  bool     `json:"managed"`
	}
	g.ok("GET", "/api/v1/improver/new?kind=assistant&ref=helper", "", &start)
	if start.Model != "base" || start.Managed || start.Settings.SpendLimit != 3_000_000 || start.Settings.Measures["tokens"].Tolerance != 30 ||
		strings.Join(start.Settings.ModelsAllowed, ",") != "base" {
		t.Fatalf("%+v", start)
	}

	st := start.Settings
	st.SpendLimit, st.JudgeModel, st.SetID = 1_000_000, "judge", "not-stored"
	st.Measures["judge"] = Measure{Noise: 16, Tolerance: 8}
	body := func(s Settings) string {
		b, _ := json.Marshal(map[string]any{"kind": "assistant", "ref": "helper", "set_id": "set1", "settings": s})
		return string(b)
	}
	// what check() refuses on PUT is refused here, naming the field, and nothing is stored
	for field, change := range map[string]func(*Settings){
		"spend_limit":    func(s *Settings) { s.SpendLimit = 10 },
		"models_allowed": func(s *Settings) { s.ModelsAllowed = nil },
		"judge_model":    func(s *Settings) { s.JudgeModel = "nope" },
		"measures":       func(s *Settings) { s.Measures = map[string]Measure{"judge": {}} },
		"run_model":      func(s *Settings) { s.RunModel = "helper" },
	} {
		bad := st
		change(&bad)
		code, b := g.do("POST", "/api/v1/improver/targets", body(bad))
		if code != http.StatusBadRequest || !strings.Contains(string(b), `"field":"`+field+`"`) {
			t.Fatalf("%s: %d %s", field, code, b)
		}
	}
	if n := g.count(`SELECT count(*) FROM improver_target`); n != 0 {
		t.Fatalf("%d targets after refusals", n)
	}

	var out struct{ ID string }
	g.ok("POST", "/api/v1/improver/targets", body(st), &out)
	p := g.page(out.ID)
	if p.Settings.SpendLimit != 1_000_000 || p.Settings.JudgeModel != "judge" || p.Settings.Measures["judge"].Noise != 16 || p.Settings.SetID != "" {
		t.Fatalf("%+v", p.Settings)
	}
	if len(p.Rounds) != 0 {
		t.Fatal("adding a target must not start a round")
	}
}

func TestCreateCoworkTargetWithSettings(t *testing.T) {
	g := newRig(t)
	st := settingsFor(kindCowork, "")
	st.SpendLimit, st.ModelsAllowed = 500_000, nil
	b, _ := json.Marshal(map[string]any{"kind": "cowork", "set_id": "set1", "run_model": "helper", "settings": st})
	var out struct{ ID string }
	g.ok("POST", "/api/v1/improver/targets", string(b), &out)
	p := g.page(out.ID)
	if p.Settings.RunModel != "helper" || p.Settings.SpendLimit != 500_000 || p.Settings.ModelsAllowed == nil {
		t.Fatalf("%+v", p.Settings)
	}
}

func TestSetChoicesSayWhatARoundWouldRefuse(t *testing.T) {
	q := func(split string, facts bool) evals.Case {
		c := evals.Case{Split: split}
		if facts {
			c.Facts = [][]string{{"x"}}
		}
		return c
	}
	for want, cases := range map[string][]evals.Case{
		"":         {q("dev", true), q("test", true), q("", false)},
		"no_split": {q("dev", true), q("", true)},
		"no_facts": {q("dev", true), q("test", false)},
	} {
		if got, _ := unusable(cases); got != want {
			t.Errorf("want %q, got %q", want, got)
		}
	}

	g := newRig(t)
	var sets []SetChoice
	g.ok("GET", "/api/v1/improver/sets", "", &sets)
	if len(sets) != 1 || sets[0].Dev != 4 || sets[0].Test != 4 || sets[0].WithFacts != sets[0].Questions || sets[0].Problem != "" || sets[0].InUse {
		t.Fatalf("%+v", sets)
	}
	g.target("helper", nil)
	g.ok("GET", "/api/v1/improver/sets", "", &sets)
	if !sets[0].InUse {
		t.Fatalf("a set a target measures against is in use: %+v", sets)
	}
}
