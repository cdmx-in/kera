package improver

import (
	"strings"
	"testing"

	"github.com/cdmx-in/kera/internal/evals"
)

func p(v float64) *float64 { return &v }

func TestVerdictRule(t *testing.T) {
	st := defaultSettings("m")
	cur := Scores{Runs: 2, Judge: p(50), Facts: p(50), Invented: p(10), Tokens: p(1000)}
	for name, c := range map[string]struct {
		change func(cand *Scores, cur *Scores, st *Settings)
		code   string
	}{
		"unchanged":                      {func(*Scores, *Scores, *Settings) {}, codeNoGain},
		"gain above the noise":           {func(c, _ *Scores, _ *Settings) { c.Judge = p(58.1) }, codeKeep},
		"gain equal to the noise":        {func(c, _ *Scores, _ *Settings) { c.Judge = p(58) }, codeNoGain},
		"loss beyond the tolerance":      {func(c, _ *Scores, _ *Settings) { c.Judge, c.Facts = p(90), p(41.9) }, codeWorse},
		"loss equal to the tolerance":    {func(c, _ *Scores, _ *Settings) { c.Judge, c.Facts = p(90), p(42) }, codeKeep},
		"fewer invented details gain":    {func(c, _ *Scores, _ *Settings) { c.Invented = p(1) }, codeKeep},
		"more invented details lose":     {func(c, _ *Scores, _ *Settings) { c.Judge, c.Invented = p(90), p(18.1) }, codeWorse},
		"fewer tokens gain, in percent":  {func(c, _ *Scores, _ *Settings) { c.Tokens = p(840) }, codeKeep},
		"fifteen percent fewer is noise": {func(c, _ *Scores, _ *Settings) { c.Tokens = p(850) }, codeNoGain},
		"too many more tokens":           {func(c, _ *Scores, _ *Settings) { c.Judge, c.Tokens = p(90), p(1301) }, codeWorse},
		"thirty percent more is allowed": {func(c, _ *Scores, _ *Settings) { c.Judge, c.Tokens = p(90), p(1300) }, codeKeep},
		"one held-out run only":          {func(c, _ *Scores, _ *Settings) { c.Runs, c.Judge = 1, p(100) }, codeNoGrade},
		"one run ungraded":               {func(c, _ *Scores, _ *Settings) { c.Ungraded, c.Judge = 1, p(100) }, codeNoGrade},
		"nothing to compare":             {func(c, _ *Scores, _ *Settings) { c.Judge, c.Facts, c.Invented, c.Tokens = nil, nil, nil, nil }, codeNoGain},
		"objective unmet": {func(c, _ *Scores, st *Settings) {
			c.Judge = p(70)
			st.Measures["judge"] = Measure{Noise: 8, Tolerance: 8, Min: p(80)}
		}, codeObjective},
		"objective without a value": {func(c, _ *Scores, st *Settings) {
			c.Judge, c.Invented = p(90), nil
			st.Measures["invented"] = Measure{Noise: 8, Tolerance: 8, Max: p(20)}
		}, codeObjective},
		"objective met": {func(c, _ *Scores, st *Settings) {
			c.Judge = p(80)
			st.Measures["judge"] = Measure{Noise: 8, Tolerance: 8, Min: p(80)}
		}, codeKeep},
		"no tokens to compare with": {func(c, cur *Scores, _ *Settings) { cur.Tokens, c.Tokens = p(0), p(5000); c.Judge = p(90) }, codeKeep},
	} {
		s, a, b := defaultSettings("m"), cur, cur
		_ = st
		c.change(&b, &a, &s)
		got := decide(s, a, b)
		if got.Code != c.code || got.Keep != (c.code == codeKeep) {
			t.Errorf("%s: %+v, want %s", name, got, c.code)
		}
	}
	skipped := decide(st, Scores{Runs: 2, Tokens: p(0)}, Scores{Runs: 2, Tokens: p(10)})
	if strings.Join(skipped.NotCompared, ",") != "judge,facts,invented,tokens" {
		t.Errorf("not compared: %v", skipped.NotCompared)
	}
	st.Measures["judge"] = Measure{Noise: 3, Tolerance: 4, Min: p(70)}
	if rule := RuleText(st); !strings.Contains(rule, "noise 3, tolerance 4, objective at least 70") {
		t.Error(rule)
	}
}

func TestScoresAverageGradedRuns(t *testing.T) {
	run := func(graded int, judge, facts, tokens float64) evals.Summary {
		return evals.Summary{Groups: []evals.Group{{Name: "all", Judge: evals.Stat{N: graded, Mean: p(judge)}, Facts: evals.Stat{N: 4, Mean: p(facts)}}},
			Cost: evals.Cost{TokensMean: p(tokens)}}
	}
	got := scoresOf([]evals.Summary{run(4, 0.5, 1, 100), run(1, 1, 0.5, 300), run(0, 0, 0, 9999)})
	if got.Runs != 3 || got.Ungraded != 1 || *got.Judge != 75 || *got.Facts != 75 || *got.Tokens != 200 || got.Invented != nil {
		t.Fatalf("%+v %v %v %v", got, *got.Judge, *got.Facts, *got.Tokens)
	}
}

func TestRunsWithTooManyHolesDoNotCount(t *testing.T) {
	run := func(questions, graded, errors int) evals.Summary {
		return evals.Summary{Questions: questions, Answers: questions, Errors: errors,
			Groups: []evals.Group{{Name: "all", Judge: evals.Stat{N: graded, Mean: p(1)}}}}
	}
	for _, c := range []struct {
		run    evals.Summary
		counts bool
	}{
		{run(12, 12, 0), true},
		{run(20, 18, 2), true}, // one in ten is allowed
		{run(12, 10, 0), false},
		{run(12, 12, 2), false}, // answers that failed and were graded as empty
		{run(4, 3, 0), false},
		{run(4, 0, 0), false},
	} {
		if got := scoresOf([]evals.Summary{c.run}); (got.Ungraded == 0) != c.counts {
			t.Errorf("%d questions, %+v: %+v", c.run.Questions, c.run, got)
		}
	}
}
