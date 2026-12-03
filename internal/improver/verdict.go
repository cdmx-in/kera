package improver

import (
	"fmt"
	"math"
	"strings"

	"github.com/cdmx-in/kera/internal/evals"
)

// measureNames in the order the page and the rule list them. judge and facts: higher is better; invented and tokens:
// lower is better. judge, facts and invented are points from 0 to 100; tokens are per answer, compared in percent.
var measureNames = []string{"judge", "facts", "invented", "tokens"}

func lowerIsBetter(name string) bool { return name == "invented" || name == "tokens" }

// Measure is how much one measure may move: a change up to Noise is not a gain, a loss beyond Tolerance rolls back.
// Min (judge, facts) and Max (invented, tokens) are optional objectives a candidate must meet.
type Measure struct {
	Noise     float64  `json:"noise"`
	Tolerance float64  `json:"tolerance"`
	Min       *float64 `json:"min,omitempty"`
	Max       *float64 `json:"max,omitempty"`
}

// Scores are a version's mean measures on one split. It has no text field on purpose: it is all the improver ever
// learns about the held-out questions.
type Scores struct {
	Runs     int      `json:"runs"`
	Ungraded int      `json:"ungraded"` // runs with no grade or too many holes (holeShare); they are not in the means
	Judge    *float64 `json:"judge"`
	Facts    *float64 `json:"facts"`
	Invented *float64 `json:"invented"`
	Tokens   *float64 `json:"tokens"`
}

func (s Scores) graded() int { return s.Runs - s.Ungraded }

func (s *Scores) of(name string) **float64 {
	switch name {
	case "judge":
		return &s.Judge
	case "facts":
		return &s.Facts
	case "invented":
		return &s.Invented
	}
	return &s.Tokens
}

// A run in which more than one answer in holeShare failed or got no grade does not count: what is left of it says
// too little (one grade could decide a version), and a failed answer says nothing about the version it is compared to.
const holeShare = 10

// scoresOf averages whole-set runs: each run weighs the same.
func scoresOf(runs []evals.Summary) Scores {
	out := Scores{Runs: len(runs)}
	sum, n := map[string]float64{}, map[string]int{}
	for _, r := range runs {
		var all evals.Group
		for _, g := range r.Groups {
			if g.Name == "all" {
				all = g
			}
		}
		if all.Judge.N == 0 || (r.Questions-all.Judge.N)*holeShare > r.Questions || r.Errors*holeShare > r.Answers {
			out.Ungraded++
			continue
		}
		for name, v := range map[string]struct {
			mean  *float64
			scale float64
		}{"judge": {all.Judge.Mean, 100}, "facts": {all.Facts.Mean, 100}, "invented": {all.Invented.Mean, 100}, "tokens": {r.Cost.TokensMean, 1}} {
			if v.mean != nil {
				sum[name] += *v.mean * v.scale
				n[name]++
			}
		}
	}
	for _, name := range measureNames {
		if n[name] > 0 {
			v := sum[name] / float64(n[name])
			*out.of(name) = &v
		}
	}
	return out
}

// Compared is one measure of a verdict. Delta is the improvement: positive is better, in points, for tokens in percent.
type Compared struct {
	Name  string   `json:"name"`
	Cur   *float64 `json:"cur"`
	Cand  *float64 `json:"cand"`
	Delta *float64 `json:"delta"`
}

// Verdict codes. target_changed is set by the caller when the live version is no longer the one that was compared.
const (
	codeKeep          = "better"
	codeNoGrade       = "no_grade"
	codeObjective     = "objective"
	codeWorse         = "worse"
	codeNoGain        = "no_gain"
	codeTargetChanged = "target_changed"
)

// Result is a verdict: numbers and fixed codes only, never a model's words.
type Result struct {
	Keep        bool       `json:"keep"`
	Code        string     `json:"code"`
	Measures    []Compared `json:"measures"`
	NotCompared []string   `json:"not_compared,omitempty"`
}

func round1(p *float64) *float64 {
	if p == nil {
		return nil
	}
	v := math.Round(*p*10) / 10
	return &v
}

// eps absorbs float error, so that a change of exactly the noise or the tolerance counts as equal to it.
const eps = 1e-9

// decide is the rule that keeps or rolls back a version, on held-out scores only. Nothing a model wrote reaches it.
func decide(s Settings, cur, cand Scores) Result {
	out := Result{Measures: []Compared{}}
	unmet, worse, gain := false, false, false
	for _, name := range measureNames {
		m, a, b := s.Measures[name], *cur.of(name), *cand.of(name)
		if m.Min != nil && !lowerIsBetter(name) && (b == nil || *b < *m.Min-eps) {
			unmet = true
		}
		if m.Max != nil && lowerIsBetter(name) && (b == nil || *b > *m.Max+eps) {
			unmet = true
		}
		c := Compared{Name: name, Cur: round1(a), Cand: round1(b)}
		if a == nil || b == nil || (name == "tokens" && *a == 0) {
			out.NotCompared = append(out.NotCompared, name)
		} else {
			d := *b - *a
			if lowerIsBetter(name) {
				d = *a - *b
			}
			if name == "tokens" {
				d = d / *a * 100
			}
			worse = worse || d < -m.Tolerance-eps
			gain = gain || d > m.Noise+eps
			c.Delta = round1(&d)
		}
		out.Measures = append(out.Measures, c)
	}
	switch {
	case cand.Runs < heldOutRuns || cand.Ungraded > 0:
		out.Code = codeNoGrade
	case unmet:
		out.Code = codeObjective
	case worse:
		out.Code = codeWorse
	case !gain:
		out.Code = codeNoGain
	default:
		out.Keep, out.Code = true, codeKeep
	}
	return out
}

// RuleText is decide with the numbers filled in, as the page and the improver read it.
func RuleText(s Settings) string {
	var b strings.Builder
	fmt.Fprintf(&b, "A version is compared with the current one on the held-out questions only, by the mean of %d runs each.\n"+
		"It is rolled back when a run is missing, or more than one answer in %d of it failed or was not graded, when an objective is not met, or when a measure is worse by more than its tolerance.\n"+
		"Otherwise it is kept only if at least one measure is better by more than its noise.\n", heldOutRuns, holeShare)
	labels := map[string]string{"judge": "judge grade (points, higher is better)", "facts": "required facts found (points, higher is better)",
		"invented": "answers with invented details (points, lower is better)", "tokens": "tokens per answer (percent, lower is better)"}
	for _, name := range measureNames {
		m := s.Measures[name]
		fmt.Fprintf(&b, "- %s: noise %g, tolerance %g", labels[name], m.Noise, m.Tolerance)
		if m.Min != nil && !lowerIsBetter(name) {
			fmt.Fprintf(&b, ", objective at least %g", *m.Min)
		}
		if m.Max != nil && lowerIsBetter(name) {
			fmt.Fprintf(&b, ", objective at most %g", *m.Max)
		}
		b.WriteByte('\n')
	}
	return b.String()
}
