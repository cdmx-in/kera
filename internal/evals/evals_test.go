package evals

import (
	"context"
	"fmt"
	"maps"
	"math"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"

	"github.com/cdmx-in/kera/internal/auth"
)

func near(t *testing.T, name string, got, want float64) {
	t.Helper()
	if math.Abs(got-want) > 5e-4 {
		t.Errorf("%s = %.4f, want %.4f", name, got, want)
	}
}

func TestParseSetForms(t *testing.T) {
	// the legacy triple, an object (answerable defaults to true) and a file wrapper with a title
	s, err := ParseSet([]byte(`{"title":"Facts","system":"be brief","cases":[
		["What is X?","X is 1.",[["\\b1\\b"]]],
		{"q":"What is Y?","ref":"Not in the KB.","facts":[["not in the kb"]],"answerable":false,"cat":"abstain","split":"test"}]}`), "")
	if err != nil {
		t.Fatal(err)
	}
	if s.Name != "Facts" || s.System != "be brief" || len(s.Cases) != 2 || s.Cases[0].ID != "q01" || s.Cases[1].ID != "q02" || !s.Cases[0].Answerable || s.Cases[1].Answerable {
		t.Fatalf("%+v", s)
	}
	// a bare list needs a name
	if _, err := ParseSet([]byte(`[["q","r",[["x"]]]]`), ""); err == nil {
		t.Fatal("a bare list without a name must be refused")
	}
	if s, err := ParseSet([]byte(`[["q","r",[["x"]]]]`), "Mine"); err != nil || s.Name != "Mine" {
		t.Fatalf("%v %+v", err, s)
	}
}

func TestParseSetRefusesBadInput(t *testing.T) {
	for name, in := range map[string]string{
		"lookahead":    `{"title":"T","cases":[{"q":"q","ref":"r","facts":[["a(?=b)"]]}]}`,
		"duplicate id": `{"title":"T","cases":[{"id":"a","q":"q","ref":"r","facts":[["x"]]},{"id":"a","q":"q2","ref":"r","facts":[["x"]]}]}`,
		"empty":        `{"title":"T","cases":[]}`,
		"no question":  `{"title":"T","cases":[{"q":" ","ref":"r","facts":[["x"]]}]}`,
		"bad split":    `{"title":"T","cases":[{"q":"q","ref":"r","facts":[["x"]],"split":"val"}]}`,
		"short triple": `{"title":"T","cases":[["q","r"]]}`,
		"empty fact":   `{"title":"T","cases":[{"q":"q","ref":"r","facts":[[]]}]}`,
	} {
		if _, err := ParseSet([]byte(in), ""); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestFactsScoreAndAbstention(t *testing.T) {
	facts, err := compileFacts([][]string{{`\b405\b`}, {`-?390`, `method not allowed`}, {`httpMethodChecker`}})
	if err != nil {
		t.Fatal(err)
	}
	near(t, "two of three", factsScore("405 with error code X-390", facts), 2.0/3)
	near(t, "case-insensitive alternative", factsScore("Method Not Allowed; HTTPMETHODCHECKER; 405", facts), 1)
	near(t, "none", factsScore("no idea", facts), 0)
	near(t, "no facts counts as found", factsScore("anything", nil), 1)

	for _, c := range []struct {
		answerable bool
		facts      float64
		ans        string
		want       bool
	}{
		{true, 0, "Not in the KB, confirm with dev.", true},
		{true, 0.5, "It is 7. The rest is not documented.", false}, // delivered half of the facts: not an abstention
		{true, 1, "405", false},
		{false, 1, "whatever", true}, // the case's own patterns matched
		{false, 0, "It is 42.", false},
		{false, 0, "I don't know that.", true},
	} {
		if got := abstained(c.answerable, c.facts, c.ans); got != c.want {
			t.Errorf("abstained(%v, %v, %q) = %v", c.answerable, c.facts, c.ans, got)
		}
	}
}

func TestJudgeParsingAndPrompt(t *testing.T) {
	j := parseJudgement(`Sure! {"score": 2, "invented": false, "note": "all key facts"} done`)
	if j.Score == nil || *j.Score != 2 || j.Invented == nil || *j.Invented || j.Note != "all key facts" {
		t.Fatalf("%+v", j)
	}
	if j := parseJudgement("I cannot grade this, the answer is too long to judge properly at all"); j.Score != nil || len(j.Note) != 60 {
		t.Fatalf("an unreadable reply keeps no score and a 60 character note: %+v", j)
	}
	if j := parseJudgement(`{"score": 3}`); j.Score != nil {
		t.Fatalf("a score outside 0..2 is unreadable: %+v", j)
	}
	if p := judgePrompt("Q?", "R", "A", true); !strings.Contains(p, "Reference answer (ground truth): R") || strings.Contains(p, "cannot be answered") {
		t.Fatalf("answerable prompt: %s", p)
	}
	if p := judgePrompt("Q?", "R", "A", false); !strings.HasSuffix(p, "0 if it asserts an answer.") {
		t.Fatalf("unanswerable prompt lacks its branch: %s", p)
	}
}

func f64(v float64) *float64 { return &v }
func i(v int) *int           { return &v }

// rows for a hand-checked summary: three questions, two repeats.
func sampleRows() []Row {
	t := func(names ...string) []Tool {
		var out []Tool
		for _, n := range names {
			out = append(out, Tool{Name: n})
		}
		return out
	}
	return []Row{
		{CaseID: "A", Cat: "lookup", Split: "dev", Answerable: true, Rep: 0, System: "kb", Answer: "x", Facts: 1, Evidence: f64(1), JudgeScore: i(2), Tools: t("search_kb", "get_section"), ExpTools: []string{"search_kb"}, Seconds: f64(2), Usage: Usage{PromptTokens: 90, CompletionTokens: 10}},
		{CaseID: "A", Cat: "lookup", Split: "dev", Answerable: true, Rep: 1, System: "kb", Answer: "x", Facts: 0.5, Evidence: f64(0.5), JudgeScore: i(1), Tools: t("search_kb"), ExpTools: []string{"search_kb"}, Seconds: f64(4), Usage: Usage{TotalTokens: 100}},
		{CaseID: "B", Cat: "lookup", Split: "test", Answerable: true, Rep: 0, System: "kb", Answer: "Not in the KB.", Facts: 0, Evidence: f64(0), JudgeScore: i(0), Seconds: f64(6)},
		{CaseID: "B", Cat: "lookup", Split: "test", Answerable: true, Rep: 1, System: "kb", Answer: "It is 5.", Facts: 0, Evidence: f64(1), JudgeScore: i(0), Tools: t("get_task"), Seconds: f64(8)},
		{CaseID: "C", Cat: "abstain", Split: "dev", Answerable: false, Rep: 0, System: "kb", Answer: "not in the kb", Facts: 1, Seconds: f64(10)},
		{CaseID: "C", Cat: "abstain", Split: "dev", Answerable: false, Rep: 1, System: "kb", Answer: "It is 42.", Facts: 0, Seconds: f64(12)},
		{CaseID: "A", Answerable: true, System: "bare", Answer: "dunno", Facts: 0, JudgeScore: i(1)},
	}
}

func TestSummarizeMatchesHandCalculation(t *testing.T) {
	s := Summarize(sampleRows())
	if s.Questions != 3 || s.Reps != 2 || s.Answers != 6 {
		t.Fatalf("shape %+v", s)
	}
	all := s.Groups[0]
	// per-question means over the repeats: A 0.75, B 0, C 0.5
	near(t, "facts", *all.Facts.Mean, 1.25/3)
	// all facts found: A 1 of 2, B 0, C 1 of 2
	near(t, "full", *all.Full.Mean, 1.0/3)
	// judge /2: A 0.75, B 0; C was not judged, so two questions count
	near(t, "judge", *all.Judge.Mean, 0.375)
	if all.Judge.N != 2 || all.Facts.N != 3 || all.Invented.N != 2 { // C was never judged: it counts in neither
		t.Fatalf("n: %+v %+v %+v", all.Judge, all.Facts, all.Invented)
	}
	if lo, hi := all.Facts.CI[0], all.Facts.CI[1]; lo > *all.Facts.Mean || hi < *all.Facts.Mean || lo < 0 || hi > 1 {
		t.Fatalf("interval %v around %v", *all.Facts.CI, *all.Facts.Mean)
	}
	if again := Summarize(sampleRows()).Groups[0].Facts.CI; *again != *all.Facts.CI {
		t.Fatal("the interval must not change between calls")
	}
	// groups by category and split come after "all", sorted
	var names []string
	for _, g := range s.Groups {
		names = append(names, g.Name)
	}
	if strings.Join(names, ",") != "all,cat=abstain,cat=lookup,split=dev,split=test" {
		t.Fatalf("groups %v", names)
	}
	// repeat means: rep 0 (1+0+1)/3, rep 1 (0.5+0+0)/3
	near(t, "rep0", s.RepMeans[0], 2.0/3)
	near(t, "rep1", s.RepMeans[1], 0.5/3)
	near(t, "spread", *s.RepSpread, 0.5)
	if s.Bare == nil || *s.Bare.Judge.Mean != 0.5 {
		t.Fatalf("bare %+v", s.Bare)
	}
}

func TestSummarizeAbstentionEvidenceToolsCost(t *testing.T) {
	s := Summarize(sampleRows())
	if a := s.Abstention; a.Answerable["right"] != 1 || a.Answerable["wrong"] != 2 || a.Answerable["abstained"] != 1 || a.Unanswerable["abstained"] != 1 || a.Unanswerable["answered"] != 1 {
		t.Fatalf("abstention %+v", a)
	}
	if s.FalseAbstain.K != 1 || s.FalseAbstain.N != 4 || s.FalseAnswer.K != 1 || s.FalseAnswer.N != 2 || s.FalseAnswer.CI == nil {
		t.Fatalf("rates %+v %+v", s.FalseAbstain, s.FalseAnswer)
	}
	if g := s.Agentic; g == nil || g.FoundRight != 1 || g.FoundWrong != 1 || g.MissedRight != 0 || g.MissedWrong != 2 {
		t.Fatalf("2x2 %+v", g)
	}
	tl := s.Tools
	if tl == nil || tl.MaxRounds != 2 || tl.First["search_kb"] != 2 || tl.First["(none)"] != 3 || tl.First["get_task"] != 1 {
		t.Fatalf("tools %+v", tl)
	}
	near(t, "fired", tl.Fired, 0.5)
	near(t, "rounds", tl.MeanRounds, 4.0/6)
	near(t, "search then read", tl.SearchThenRead, 1.0/6)
	near(t, "as expected", *tl.AsExpected, 1)
	// tokens: 100, 100 and four rows without usage
	near(t, "tokens", *s.Cost.TokensMean, 200.0/6)
	near(t, "p50", *s.Cost.SecP50, 8) // sorted 2,4,6,8,10,12 -> index 3
	near(t, "p95", *s.Cost.SecP95, 12)
}

func TestWilsonAndEmptyInputs(t *testing.T) {
	ci := wilson(7, 7)
	near(t, "lo", ci[0], 0.6457)
	near(t, "hi", ci[1], 1)
	if wilson(0, 0) != nil || bootstrapCI(nil) != nil {
		t.Fatal("no data, no interval")
	}
	if s := Summarize(nil); s.Questions != 0 || len(s.Groups) != 1 || s.Groups[0].Facts.Mean != nil || s.Tools != nil || s.Agentic != nil {
		t.Fatalf("empty summary %+v", s)
	}
}

func TestBootstrapIntervalOfConstantsIsThatConstant(t *testing.T) {
	ci := bootstrapCI([]float64{0.25, 0.25, 0.25, 0.25})
	if ci == nil || ci[0] != 0.25 || ci[1] != 0.25 {
		t.Fatalf("%v", ci)
	}
}

// The vectors are the ones the command-line analysis was checked against by hand.
func TestKappaMatchesHandCalculation(t *testing.T) {
	m := [3][3]float64{{5, 1, 0}, {1, 4, 1}, {0, 1, 7}}
	near(t, "plain", *kappa(m, false), 0.6970)
	near(t, "linear", *kappa(m, true), 0.7778)
	near(t, "judge always right, person split", *kappa([3][3]float64{{10, 0, 0}, {5, 0, 0}}, false), 0)
	if k := kappa([3][3]float64{{}, {}, {0, 0, 9}}, true); k != nil {
		t.Errorf("one grade for everything: %v", *k)
	}
	if k := kappa([3][3]float64{}, true); k != nil {
		t.Errorf("nothing graded: %v", *k)
	}
}

// judged makes n items the judge graded j and the person p.
func judged(n, p, j int) []judgedItem {
	out := make([]judgedItem, n)
	for i := range out {
		score := p
		out[i] = judgedItem{blindItem: blindItem{N: i, Score: &score}, Judge: judgeGrade{Score: j}}
	}
	return out
}

func TestKappaReweightsStrata(t *testing.T) {
	// pool shares as sampled: the plain kappa of the sample
	var items []judgedItem
	for p, row := range [3][3]int{{5, 1, 0}, {1, 4, 1}, {0, 1, 7}} {
		for j, n := range row {
			items = append(items, judged(n, p, j)...)
		}
	}
	res := agreement(items, map[string]int{"0": 6, "1": 6, "2": 8})
	near(t, "linear", *res.Kappa, 0.7778)
	near(t, "plain", *res.PlainKappa, 0.6970)
	if res.N != 20 || res.Same != 16 || res.Lenient != 2 || res.Harsh != 2 || res.ByJudge[2].Agree != 7 || res.ByJudge[2].N != 8 {
		t.Fatalf("%+v", res)
	}

	// 90 "2" and 10 "0" in the pool, 10 of each graded: a "2" counts 9 times, a "0" once.
	// Matrix [person][judge]: [0][0]=8, [2][0]=2, [2][2]=72, [0][2]=18. Rows 26, 0, 74; columns 10, 0, 90.
	// Plain: disagreement 20 of 100; chance (26*90 + 74*10)/100 = 30.8; kappa 1 - 20/30.8.
	items = append(append(append(judged(8, 0, 0), judged(2, 2, 0)...), judged(8, 2, 2)...), judged(2, 0, 2)...)
	res = agreement(items, map[string]int{"2": 90, "0": 10})
	near(t, "reweighted", *res.PlainKappa, 1-20/30.8)
	near(t, "linear equals plain with no 1s", *res.Kappa, 1-20/30.8)
	if res.Pool != 100 || res.Same != 16 || len(res.Disagreements) != 4 {
		t.Fatalf("%+v", res)
	}
	if k := agreement(judged(19, 1, 2), map[string]int{"2": 19}); k.Kappa != nil || k.CI != nil || k.N != 19 {
		t.Fatalf("fewer than 20 graded: %+v", k)
	}
}

func TestKappaCIIsSeeded(t *testing.T) {
	items := append(append(judged(12, 2, 2), judged(6, 0, 0)...), judged(4, 1, 2)...)
	pool := map[string]int{"2": 50, "0": 6}
	a, b := agreement(items, pool), agreement(items, pool)
	if a.CI == nil || *a.CI != *b.CI || a.CI[0] > *a.Kappa || a.CI[1] < *a.Kappa {
		t.Fatalf("kappa %v, intervals %v and %v", *a.Kappa, a.CI, b.CI)
	}
}

func TestDrawBalancesStrataAndSpreadsQuestions(t *testing.T) {
	var pool []pooled
	add := func(n, score int, invented bool, caseID func(int) string) {
		for i := range n {
			pool = append(pool, pooled{runID: fmt.Sprint(len(pool)), caseID: caseID(i), score: score, invented: invented})
		}
	}
	own := func(p string) func(int) string { return func(i int) string { return fmt.Sprintf("%s%d", p, i) } }
	add(180, 2, false, func(i int) string { return fmt.Sprint(i % 60) })
	add(15, 1, false, own("one"))
	add(5, 0, false, own("zero"))
	add(3, 2, true, func(int) string { return "same" }) // one question, and still all three are drawn

	rnd := func() *rand.Rand { return rand.New(rand.NewPCG(1, 2)) }
	got := draw(pool, 40, rnd())
	counts, asked := map[string]int{}, map[string]int{}
	for _, p := range got {
		counts[stratumOf(p.score, p.invented)]++
		asked[p.caseID]++
	}
	if want := (map[string]int{"invented": 3, "0": 5, "1": 15, "2": 17}); !maps.Equal(counts, want) {
		t.Fatalf("counts %v, want %v", counts, want)
	}
	for id, n := range asked {
		if n > 1 && id != "same" {
			t.Errorf("question %s drawn %d times", id, n)
		}
	}
	if !slices.Equal(got, draw(pool, 40, rnd())) {
		t.Fatal("the same seed drew differently")
	}
	if small := draw(pool[:25], 40, rnd()); len(small) != 25 {
		t.Fatalf("a small pool is taken whole: %d", len(small))
	}
}

// Judge is the prompt and the reading of an eval run's judge, for one answer.
func TestJudgeWrapper(t *testing.T) {
	fm := &fakeModels{}
	j, tokens, err := Judge(context.Background(), fm, &auth.User{}, "j1", "alpha question", "ALPHA", "The answer is ALPHA.")
	if err != nil || j.Score == nil || *j.Score != 2 || tokens != 4 {
		t.Fatalf("%+v %d %v", j, tokens, err)
	}
	if len(fm.judged) != 1 || fm.judged[0] != "j1||"+judgePrompt("alpha question", "ALPHA", "The answer is ALPHA.", true) {
		t.Fatalf("judge call %q", fm.judged)
	}
	j, _, err = Judge(context.Background(), fm, &auth.User{}, "j1", "q", "r", "I made something up")
	if err != nil || j.Score == nil || *j.Score != 0 || j.Invented == nil || !*j.Invented {
		t.Fatalf("%+v %v", j, err)
	}
}
