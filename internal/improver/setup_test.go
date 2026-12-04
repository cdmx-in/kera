package improver

import (
	"context"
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

// The page matches judge checks to the judge a round would use, also when none is picked.
func TestPagesNameTheJudgeARoundWouldUse(t *testing.T) {
	g := newRig(t)
	var start struct {
		DefaultJudge string `json:"default_judge"`
	}
	g.ok("GET", "/api/v1/improver/new?kind=assistant&ref=helper", "", &start)
	var cowork struct {
		DefaultJudge string `json:"default_judge"`
	}
	g.ok("GET", "/api/v1/improver/new?kind=cowork&run_model=helper", "", &cowork)
	var out struct{ ID string }
	g.ok("POST", "/api/v1/improver/targets", `{"kind":"assistant","ref":"helper","set_id":"set1"}`, &out)
	p := g.page(out.ID)
	r := g.wait(g.start(out.ID).ID, "awaiting_version", "failed", "stopped")
	if j := r.Settings.JudgeModel; j == "" || p.Judge != j || start.DefaultJudge != j || cowork.DefaultJudge != j {
		t.Fatalf("round %q, page %q, new %q, cowork %q", j, p.Judge, start.DefaultJudge, cowork.DefaultJudge)
	}
	g.ok("POST", "/api/v1/improver/rounds/"+r.ID+"/stop", "", nil)
	g.settings(out.ID, func(st *Settings) { st.JudgeModel = "improver" })
	if j := g.page(out.ID).Judge; j != "improver" {
		t.Fatalf("a picked judge: %q", j)
	}
}

// A round that cannot reach a verdict within its limit is a waste: the pages say what it needs.
func TestPagesSayWhatARoundNeeds(t *testing.T) {
	g := newRig(t)
	id := g.target("helper", nil)
	if p := g.page(id); p.RoundTokens != 0 {
		t.Fatalf("nothing to go by yet: %d", p.RoundTokens)
	}
	r := g.wait(g.start(id).ID, "awaiting_version", "failed", "stopped")
	g.ok("POST", "/api/v1/improver/rounds/"+r.ID+"/stop", "", nil)
	var start struct {
		Per int64 `json:"tokens_per_answer"`
	}
	g.ok("GET", "/api/v1/improver/new?kind=assistant&ref=helper&set_id=set1", "", &start)
	// the current version is measured, so only a proposal's 4 dev and 2 x 4 held-out answers are left
	if p := g.page(id); start.Per <= 0 || p.RoundTokens != 12*start.Per {
		t.Fatalf("per answer %d, round %d", start.Per, p.RoundTokens)
	}
	if got := roundAnswers(SetInfo{Dev: 24, Test: 12}, Version{}); got != 96 {
		t.Fatalf("a round from nothing asks %d answers", got)
	}
}

// The page draws a round's stages from its runs: which run is whose, and how each answer did, with no text.
func TestPageListsTheRunsOfARound(t *testing.T) {
	g := newRig(t)
	id := g.target("helper", nil)
	r := g.wait(g.start(id).ID, "awaiting_version", "failed", "stopped")
	p := g.page(id)
	splits := []string{}
	for _, run := range p.Runs {
		splits = append(splits, run.Split)
		if run.RoundID != r.ID || run.VersionID != p.CurrentID || run.SetID != "set1" || run.Judge != "judge" ||
			run.Total != 4 || len(run.Marks) != 4 || run.Marks[0].Case == "" || run.Marks[0].Score == nil {
			t.Fatalf("%+v", run)
		}
	}
	if strings.Join(splits, ",") != "dev,test,test" {
		t.Fatal(splits)
	}
	// the Evals list tells a run of the proposal from a run of what was current
	g.verdict(r.ID)
	cur := g.page(id).CurrentID // the proposal may have been kept
	for _, run := range g.page(id).Runs {
		row, err := g.s.evals.Run(context.Background(), run.ID)
		against := ""
		if run.VersionID != p.CurrentID {
			against = p.CurrentID
		}
		if err != nil || row.Split != run.Split || row.Against != against || row.Current != (run.VersionID == cur) || row.RoundID != r.ID {
			t.Fatalf("%v %+v", err, row)
		}
		var said struct {
			TargetID string `json:"target_id"`
			Verdict  *Result
			Limits   map[string]Measure
		}
		if against == "" {
			if row.Proposal != nil {
				t.Fatalf("a current run says %s", row.Proposal)
			}
		} else if err := json.Unmarshal(row.Proposal, &said); err != nil || said.TargetID != id || said.Verdict == nil || len(said.Verdict.Measures) != 4 || said.Limits["tokens"].Tolerance == 0 {
			t.Fatalf("%v %s", err, row.Proposal)
		}
	}
	if n := len(g.page(id).Runs); n != 6 {
		t.Fatal("runs", n)
	}
	_, b := g.do("GET", "/api/v1/improver/targets/"+id, "")
	if strings.Contains(string(b), "Please tell me about") {
		t.Fatalf("the runs carry question text: %s", b)
	}
}
