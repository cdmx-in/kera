package evals

import (
	"math"
	"math/rand/v2"
	"sort"
	"strings"
)

// Stat is a mean over questions with a 95% bootstrap interval (resampling questions).
type Stat struct {
	N    int         `json:"n"`
	Mean *float64    `json:"mean"`
	CI   *[2]float64 `json:"ci"`
}

// Rate is k of n with a Wilson 95% interval.
type Rate struct {
	K  int         `json:"k"`
	N  int         `json:"n"`
	CI *[2]float64 `json:"ci"`
}

// Group is the four headline numbers for a slice of the questions.
type Group struct {
	Name     string `json:"name"`
	Facts    Stat   `json:"facts"`    // share of required facts found
	Full     Stat   `json:"full"`     // answers with every required fact
	Judge    Stat   `json:"judge"`    // judge score / 2
	Invented Stat   `json:"invented"` // judge flagged an invented specific
}

// Summary is everything the run page shows, computed from the stored rows.
type Summary struct {
	Questions    int       `json:"questions"`
	Reps         int       `json:"reps"`
	Answers      int       `json:"answers"`
	Errors       int       `json:"errors"`
	Groups       []Group   `json:"groups"`
	Bare         *Group    `json:"bare,omitempty"`
	RepMeans     []float64 `json:"rep_means"`
	RepSpread    *float64  `json:"rep_spread"`
	Abstention   Abstain   `json:"abstention"`
	FalseAbstain Rate      `json:"false_abstain"`
	FalseAnswer  Rate      `json:"false_answer"`
	Agentic      *Agentic  `json:"agentic"`
	Tools        *ToolStat `json:"tools"`
	Cost         Cost      `json:"cost"`
}

// Abstain counts answers by what was asked and what the answer did.
type Abstain struct {
	Answerable   map[string]int `json:"answerable"`   // abstained | right | wrong
	Unanswerable map[string]int `json:"unanswerable"` // abstained | answered
}

// Agentic is evidence retrieved (every required fact in tool results or sources) against answer right.
type Agentic struct {
	FoundRight  int `json:"found_right"`
	FoundWrong  int `json:"found_wrong"` // generation failed
	MissedRight int `json:"missed_right"`
	MissedWrong int `json:"missed_wrong"` // retrieval failed
}

// ToolStat describes tool use over the answers that called any tool.
type ToolStat struct {
	Fired          float64        `json:"fired"`
	MeanRounds     float64        `json:"mean_rounds"`
	MaxRounds      int            `json:"max_rounds"`
	First          map[string]int `json:"first"`
	SearchThenRead float64        `json:"search_then_read"`
	AsExpected     *float64       `json:"first_tool_as_expected"`
}

// Cost is tokens per answer and answer time.
type Cost struct {
	TokensMean *float64 `json:"tokens_mean"`
	SecP50     *float64 `json:"sec_p50"`
	SecP95     *float64 `json:"sec_p95"`
}

const bootstrapN = 2000

func mean(xs []float64) float64 {
	s := 0.0
	for _, x := range xs {
		s += x
	}
	return s / float64(len(xs))
}

// bootstrapCI is the percentile interval over resamples of xs (fixed seed: the same rows give the same interval).
func bootstrapCI(xs []float64) *[2]float64 {
	if len(xs) == 0 {
		return nil
	}
	rnd := rand.New(rand.NewPCG(20261122, 1))
	sims := make([]float64, bootstrapN)
	for i := range sims {
		s := 0.0
		for range xs {
			s += xs[rnd.IntN(len(xs))]
		}
		sims[i] = s / float64(len(xs))
	}
	sort.Float64s(sims)
	return &[2]float64{sims[int(bootstrapN*0.025)], sims[min(bootstrapN-1, int(bootstrapN*0.975))]}
}

// wilson is the 95% interval for k of n.
func wilson(k, n int) *[2]float64 {
	if n == 0 {
		return nil
	}
	const z = 1.96
	p, nf := float64(k)/float64(n), float64(n)
	d := 1 + z*z/nf
	c := (p + z*z/(2*nf)) / d
	h := z * math.Sqrt(p*(1-p)/nf+z*z/(4*nf*nf)) / d
	return &[2]float64{math.Max(0, c-h), math.Min(1, c+h)}
}

func rate(k, n int) Rate { return Rate{K: k, N: n, CI: wilson(k, n)} }

func stat(perQuestion map[string][]float64) Stat {
	var qs []float64
	for _, v := range perQuestion {
		qs = append(qs, mean(v))
	}
	sort.Float64s(qs) // map order is random; the interval must not depend on it
	if len(qs) == 0 {
		return Stat{}
	}
	m := mean(qs)
	return Stat{N: len(qs), Mean: &m, CI: bootstrapCI(qs)}
}

func group(name string, rows []Row) Group {
	f, full, j, inv := map[string][]float64{}, map[string][]float64{}, map[string][]float64{}, map[string][]float64{}
	for _, r := range rows {
		f[r.CaseID] = append(f[r.CaseID], r.Facts)
		full[r.CaseID] = append(full[r.CaseID], b2f(r.Facts >= fullFacts))
		if r.JudgeScore != nil {
			j[r.CaseID] = append(j[r.CaseID], float64(*r.JudgeScore)/2)
		}
		if r.JudgeScore != nil || r.JudgeInvented != nil || r.JudgeNote != "" { // only answers the judge saw
			inv[r.CaseID] = append(inv[r.CaseID], b2f(r.JudgeInvented != nil && *r.JudgeInvented))
		}
	}
	return Group{Name: name, Facts: stat(f), Full: stat(full), Judge: stat(j), Invented: stat(inv)}
}

func b2f(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

func isSearch(n string) bool { return strings.HasPrefix(n, "search") }

// Summarize computes the run's numbers from its rows (kb system for the headline, bare kept apart).
func Summarize(all []Row) Summary {
	var rows, bare []Row
	for _, r := range all {
		if r.System == "bare" {
			bare = append(bare, r)
		} else {
			rows = append(rows, r)
		}
	}
	s := Summary{Answers: len(rows), RepMeans: []float64{}, Groups: []Group{}}
	qs, reps := map[string]bool{}, map[int][]float64{}
	cats, splits := map[string]bool{}, map[string]bool{}
	for _, r := range rows {
		qs[r.CaseID] = true
		reps[r.Rep] = append(reps[r.Rep], r.Facts)
		if r.Error != "" {
			s.Errors++
		}
		if r.Cat != "" {
			cats[r.Cat] = true
		}
		if r.Split != "" {
			splits[r.Split] = true
		}
	}
	s.Questions, s.Reps = len(qs), len(reps)
	s.Groups = append(s.Groups, group("all", rows))
	for _, kind := range []struct {
		key  string
		vals map[string]bool
		of   func(Row) string
	}{{"cat", cats, func(r Row) string { return r.Cat }}, {"split", splits, func(r Row) string { return r.Split }}} {
		for _, v := range sortedKeys(kind.vals) {
			var sel []Row
			for _, r := range rows {
				if kind.of(r) == v {
					sel = append(sel, r)
				}
			}
			s.Groups = append(s.Groups, group(kind.key+"="+v, sel))
		}
	}
	if len(bare) > 0 {
		g := group("bare", bare)
		s.Bare = &g
	}
	repKeys := make([]int, 0, len(reps))
	for k := range reps {
		repKeys = append(repKeys, k)
	}
	sort.Ints(repKeys)
	for _, k := range repKeys {
		s.RepMeans = append(s.RepMeans, mean(reps[k]))
	}
	if len(s.RepMeans) > 1 {
		lo, hi := slicesMinMax(s.RepMeans)
		d := hi - lo
		s.RepSpread = &d
	}

	s.Abstention = Abstain{Answerable: map[string]int{}, Unanswerable: map[string]int{}}
	var ev []Row
	for _, r := range rows {
		a := abstained(r.Answerable, r.Facts, r.Answer)
		switch {
		case r.Answerable && a:
			s.Abstention.Answerable["abstained"]++
		case r.Answerable && r.Facts >= fullFacts:
			s.Abstention.Answerable["right"]++
		case r.Answerable:
			s.Abstention.Answerable["wrong"]++
		case a:
			s.Abstention.Unanswerable["abstained"]++
		default:
			s.Abstention.Unanswerable["answered"]++
		}
		if r.Evidence != nil && r.Answerable {
			ev = append(ev, r)
		}
	}
	na, nu := sum(s.Abstention.Answerable), sum(s.Abstention.Unanswerable)
	s.FalseAbstain, s.FalseAnswer = rate(s.Abstention.Answerable["abstained"], na), rate(s.Abstention.Unanswerable["answered"], nu)
	if len(ev) > 0 {
		g := &Agentic{}
		for _, r := range ev {
			found, right := *r.Evidence >= fullFacts, r.Facts >= fullFacts
			switch {
			case found && right:
				g.FoundRight++
			case found:
				g.FoundWrong++
			case right:
				g.MissedRight++
			default:
				g.MissedWrong++
			}
		}
		s.Agentic = g
	}
	s.Tools = toolStat(rows)
	s.Cost = cost(rows)
	return s
}

func sum(m map[string]int) int {
	n := 0
	for _, v := range m {
		n += v
	}
	return n
}

func sortedKeys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func slicesMinMax(xs []float64) (lo, hi float64) {
	lo, hi = xs[0], xs[0]
	for _, x := range xs {
		lo, hi = math.Min(lo, x), math.Max(hi, x)
	}
	return
}

func toolStat(rows []Row) *ToolStat {
	any := false
	for _, r := range rows {
		any = any || len(r.Tools) > 0
	}
	if !any {
		return nil // runs without tool records (older files, or models without tools)
	}
	t := &ToolStat{First: map[string]int{}}
	var rounds []float64
	fired, sr, exp, expHit := 0, 0, 0, 0
	for _, r := range rows {
		rounds = append(rounds, float64(len(r.Tools)))
		t.MaxRounds = max(t.MaxRounds, len(r.Tools))
		first := "(none)"
		if len(r.Tools) > 0 {
			fired++
			first = r.Tools[0].Name
			last := r.Tools[len(r.Tools)-1].Name
			searched := false
			for _, c := range r.Tools[:len(r.Tools)-1] {
				searched = searched || isSearch(c.Name)
			}
			if searched && (strings.HasPrefix(last, "get_") || strings.HasPrefix(last, "view_")) {
				sr++
			}
		}
		t.First[first]++
		if len(r.ExpTools) > 0 {
			exp++
			for _, e := range r.ExpTools {
				if e == first {
					expHit++
					break
				}
			}
		}
	}
	t.Fired, t.MeanRounds, t.SearchThenRead = float64(fired)/float64(len(rows)), mean(rounds), float64(sr)/float64(len(rows))
	if exp > 0 {
		v := float64(expHit) / float64(exp)
		t.AsExpected = &v
	}
	return t
}

func cost(rows []Row) Cost {
	var c Cost
	var tok, sec []float64
	for _, r := range rows {
		tok = append(tok, float64(r.Usage.total()))
		if r.Seconds != nil {
			sec = append(sec, *r.Seconds)
		}
	}
	if m := mean(tok); len(tok) > 0 && m > 0 {
		c.TokensMean = &m
	}
	if len(sec) > 0 {
		sort.Float64s(sec)
		p50, p95 := sec[len(sec)/2], sec[min(len(sec)-1, int(float64(len(sec))*0.95))]
		c.SecP50, c.SecP95 = &p50, &p95
	}
	return c
}

// graded is one answer both a person and the judge graded 0 to 2; weight is how many answers of the pool it stands for.
type graded struct {
	person, judge int
	weight        float64
}

// kappa is Cohen's kappa of m[person][judge]: 1 is full agreement, 0 what the two sets of grades would give by chance.
// linear counts a 1 against a 2 as half the miss of a 0 against a 2, as the mean of the grades does. nil when chance
// leaves nothing to disagree about.
func kappa(m [3][3]float64, linear bool) *float64 {
	var rows, cols [3]float64
	total := 0.0
	for i := range m {
		for j, v := range m[i] {
			rows[i] += v
			cols[j] += v
			total += v
		}
	}
	if total == 0 {
		return nil
	}
	seen, chance := 0.0, 0.0
	for i := range m {
		for j, v := range m[i] {
			w := 0.0
			switch {
			case linear:
				w = math.Abs(float64(i-j)) / 2
			case i != j:
				w = 1
			}
			seen += w * v
			chance += w * rows[i] * cols[j] / total
		}
	}
	if chance == 0 {
		return nil
	}
	k := 1 - seen/chance
	return &k
}

const kappaResamples = 1000

// kappaCI is the percentile interval of the linear kappa over resamples within each stratum (fixed seed). Resamples
// without a kappa are dropped.
func kappaCI(strata [][]graded) *[2]float64 {
	rnd := rand.New(rand.NewPCG(20261204, 1))
	var sims []float64
	for range kappaResamples {
		var m [3][3]float64
		for _, g := range strata {
			for range g {
				x := g[rnd.IntN(len(g))]
				m[x.person][x.judge] += x.weight
			}
		}
		if k := kappa(m, true); k != nil {
			sims = append(sims, *k)
		}
	}
	if len(sims) == 0 {
		return nil
	}
	sort.Float64s(sims)
	n := float64(len(sims))
	return &[2]float64{sims[int(n*0.025)], sims[min(len(sims)-1, int(n*0.975))]}
}
