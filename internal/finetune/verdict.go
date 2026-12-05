package finetune

import (
	"math"

	"github.com/cdmx-in/kera/internal/evals"
)

// The verdict is the Improver's fixed keep-or-roll-back rule (internal/improver/verdict.go, decide), run on the test
// questions only: a tuned model is "better" when one measure improved by more than its noise and none got worse by more
// than its tolerance, "worse" when one got worse by more than its tolerance, and "can't tell" otherwise, or when a run has
// too many holes to say. The measures are judge grade, required facts found and invented details, in points from 0 to
// 100, with the Improver's default noise and tolerance of 8 points each.
//
// ponytail: this differs from the Improver on purpose, and is a copy of it otherwise. It has no tokens-per-answer measure:
// the Improver compares one assistant with itself, but here two different models answer, and a smaller student writes
// shorter or longer answers than the base without being better or worse for it. It also has no objectives (min/max), which
// a fine-tune has no place to set, and asks every test question twice in one run per side instead of two runs. The copy
// exists because the Improver keeps its rule unexported and bound to its own settings; if its defaults change, change them
// here too (TestVerdictRule pins the numbers). The clean fix is one exported function in internal/improver that both call.
const holeShare = 10 // more than one answer in this many failed or ungraded: the run does not count

type measure struct{ noise, tolerance float64 }

var (
	measureNames = []string{"judge", "facts", "invented"}
	rule         = map[string]measure{"judge": {8, 8}, "facts": {8, 8}, "invented": {8, 8}}
)

func lowerIsBetter(name string) bool { return name == "invented" }

// measures are a run's means by name, nil for one it has no data for; ok is false for a run that cannot be used.
func measures(sum evals.Summary) (m map[string]*float64, ok bool) {
	var all evals.Group
	for _, g := range sum.Groups {
		if g.Name == "all" {
			all = g
		}
	}
	if all.Judge.N == 0 || (sum.Questions-all.Judge.N)*holeShare > sum.Questions || sum.Errors*holeShare > sum.Answers {
		return nil, false
	}
	m = map[string]*float64{}
	for name, v := range map[string]struct {
		mean  *float64
		scale float64
	}{"judge": {all.Judge.Mean, 100}, "facts": {all.Facts.Mean, 100}, "invented": {all.Invented.Mean, 100}} {
		if v.mean != nil {
			x := *v.mean * v.scale
			m[name] = &x
		}
	}
	return m, true
}

const eps = 1e-9 // a change of exactly the noise or the tolerance counts as equal to it

// decide is the rule: base is the assistant as it is, tuned the same assistant on the tuned model.
func decide(base, tuned evals.Summary) string {
	a, okA := measures(base)
	b, okB := measures(tuned)
	if !okA || !okB {
		return "cant_tell"
	}
	worse, gain := false, false
	for _, name := range measureNames {
		x, y := a[name], b[name]
		if x == nil || y == nil {
			continue
		}
		d := *y - *x
		if lowerIsBetter(name) {
			d = *x - *y
		}
		m := rule[name]
		worse = worse || d < -m.tolerance-eps
		gain = gain || d > m.noise+eps
	}
	switch {
	case worse:
		return "worse"
	case gain:
		return "better"
	}
	return "cant_tell"
}

// scoresOf are the judge grades of the two runs in points, with their intervals.
func scoresOf(base, tuned evals.Summary) Scores {
	sc := Scores{}
	pick := func(sum evals.Summary) (*float64, *[2]float64, int) {
		for _, g := range sum.Groups {
			if g.Name != "all" || g.Judge.Mean == nil {
				continue
			}
			v := round1(*g.Judge.Mean * 100)
			var ci *[2]float64
			if g.Judge.CI != nil {
				ci = &[2]float64{round1(g.Judge.CI[0] * 100), round1(g.Judge.CI[1] * 100)}
			}
			return &v, ci, g.Judge.N
		}
		return nil, nil, 0
	}
	sc.Base, sc.CIBase, sc.N = pick(base)
	sc.Tuned, sc.CITuned, _ = pick(tuned)
	if sc.N == 0 {
		sc.N = tuned.Questions
	}
	return sc
}

func round1(v float64) float64 { return math.Round(v*10) / 10 }
