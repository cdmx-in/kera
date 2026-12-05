package finetune

import (
	"testing"

	"github.com/cdmx-in/kera/internal/evals"
)

// sum is a run summary of 10 questions all graded, with these means (judge and facts as shares, invented as a share,
// tokens per answer).
func summary(judge, facts, invented, tokens float64) evals.Summary {
	st := func(m float64) evals.Stat { return evals.Stat{N: 10, Mean: &m, CI: &[2]float64{m - 0.1, m + 0.1}} }
	return evals.Summary{Questions: 10, Answers: 20, Groups: []evals.Group{{Name: "all", Judge: st(judge), Facts: st(facts), Invented: st(invented)}},
		Cost: evals.Cost{TokensMean: &tokens}}
}

// TestVerdictRule pins the numbers of the Improver's rule that this copies: noise and tolerance of 8 points on judge,
// facts and invented; a change of exactly the noise is not a gain. Tokens per answer are not compared (on purpose).
func TestVerdictRule(t *testing.T) {
	base := summary(0.60, 0.60, 0.10, 100)
	for name, tc := range map[string]struct {
		tuned evals.Summary
		want  string
	}{
		"identical":                    {summary(0.60, 0.60, 0.10, 100), "cant_tell"},
		"judge up by more than 8":      {summary(0.69, 0.60, 0.10, 100), "better"},
		"judge up by exactly 8":        {summary(0.68, 0.60, 0.10, 100), "cant_tell"},
		"facts up":                     {summary(0.60, 0.70, 0.10, 100), "better"},
		"invented down":                {summary(0.60, 0.60, 0.00, 100), "better"},
		"judge down by more than 8":    {summary(0.51, 0.60, 0.10, 100), "worse"},
		"judge down by exactly 8":      {summary(0.52, 0.60, 0.10, 100), "cant_tell"},
		"invented up":                  {summary(0.60, 0.60, 0.20, 100), "worse"},
		"tokens halved, nothing else":  {summary(0.60, 0.60, 0.10, 50), "cant_tell"},
		"tokens tripled, nothing else": {summary(0.60, 0.60, 0.10, 300), "cant_tell"},
		"a gain and a loss: it lost":   {summary(0.80, 0.40, 0.10, 100), "worse"},
	} {
		if got := decide(base, tc.tuned); got != tc.want {
			t.Errorf("%s: %s, want %s", name, got, tc.want)
		}
	}
	// too many answers failed or ungraded: no verdict
	holes := summary(0.9, 0.9, 0, 100)
	holes.Errors = 3 // more than one answer in ten of 20
	if got := decide(base, holes); got != "cant_tell" {
		t.Errorf("a run with holes: %s", got)
	}
	ungraded := summary(0.9, 0.9, 0, 100)
	ungraded.Groups[0].Judge = evals.Stat{}
	if got := decide(base, ungraded); got != "cant_tell" {
		t.Errorf("an ungraded run: %s", got)
	}
	sc := scoresOf(base, summary(0.756, 0.6, 0.1, 100))
	if sc.Base == nil || *sc.Base != 60 || *sc.Tuned != 75.6 || sc.CIBase[0] != 50 || sc.CITuned[1] != 85.6 || sc.N != 10 {
		t.Errorf("%+v", sc)
	}
}

// The same answers through the whole path give the other two verdicts: a worse tuned model, and one no different.
func TestVerdictsOfTheWholePath(t *testing.T) {
	for mode, want := range map[string]string{"worse": "worse", "same": "cant_tell"} {
		g := newRig(t)
		g.ol.models = []string{"qwen2.5:1.5b"}
		g.ef.mode = mode
		c := g.create(nil)
		g.upload(c.ID, c.Token, "gguf", gguf())
		j := g.wait(c.ID, "ready", "failed")
		if j.Status != "ready" || j.Verdict != want {
			t.Fatalf("%s: %+v", mode, j)
		}
		if mode == "worse" && (*j.Scores.Base != 100 || *j.Scores.Tuned != 0) {
			t.Fatalf("%+v", j.Scores)
		}
		if mode == "same" && *j.Scores.Base != *j.Scores.Tuned {
			t.Fatalf("%+v", j.Scores)
		}
	}
}
