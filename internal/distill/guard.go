package distill

import (
	"context"
	"encoding/json"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5"

	"github.com/cdmx-in/kera/internal/evals"
)

// nearDice is the word overlap (Dice coefficient) from which a question is flagged as close to a held-out one.
const nearDice = 0.6

// FlagNearTest marks an example whose question shares most of its words with a held-out question.
const FlagNearTest = "near_test"

// Guard keeps held-out questions out of training data. It holds every eval question that must not be learned from:
// each test case, and every case that is not marked dev (that is every case of a set without a split). Build it
// with LoadGuard, once per check: the sets can change.
type Guard struct {
	exact map[string]bool
	near  []map[string]bool
}

// Verdict is what the guard says of one question.
type Verdict struct {
	Blocked bool // equal (ignoring case and punctuation) to a held-out question: it must not be used
	Near    bool // not equal, but most words are shared with one: show it to the reviewer
}

type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// LoadGuard reads the held-out questions of all eval sets. The fine-tuning module calls it again before a training
// starts, because a set may have gained test questions since the dataset was made.
func LoadGuard(ctx context.Context, db querier) (*Guard, error) {
	rows, err := db.Query(ctx, `SELECT cases FROM eval_set`)
	if err != nil {
		return nil, err
	}
	raws, err := pgx.CollectRows(rows, pgx.RowTo[[]byte])
	if err != nil {
		return nil, err
	}
	g := &Guard{exact: map[string]bool{}}
	for _, raw := range raws {
		var cases []evals.Case
		if err := json.Unmarshal(raw, &cases); err != nil {
			return nil, err
		}
		for _, c := range cases {
			if c.Split == "dev" {
				continue
			}
			g.add(c.Q)
		}
	}
	return g, nil
}

func (g *Guard) add(q string) {
	w := words(q)
	if len(w) == 0 {
		return
	}
	g.exact[strings.Join(w, " ")] = true
	if len(w) >= 3 {
		g.near = append(g.near, toSet(w))
	}
}

// Check judges one question.
// ponytail: the near check compares the question with every held-out question (questions x held-out, a few million
// set operations for the largest job). Words are runs of letters and digits split on anything else, so text without
// spaces (Chinese, Japanese) is one word and is only caught when equal, and there is no Unicode normalisation (accents,
// width). Upgrade path: shingles with MinHash, and NFKC folding before the comparison.
func (g *Guard) Check(q string) Verdict {
	w := words(q)
	if len(w) == 0 {
		return Verdict{}
	}
	if g.exact[strings.Join(w, " ")] {
		return Verdict{Blocked: true}
	}
	if len(w) < 3 {
		return Verdict{}
	}
	set := toSet(w)
	for _, b := range g.near {
		if dice(set, b) >= nearDice {
			return Verdict{Near: true}
		}
	}
	return Verdict{}
}

// words is the lower-case letters-and-digits words of s.
func words(s string) []string {
	return strings.FieldsFunc(strings.ToLower(s), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
}

func toSet(w []string) map[string]bool {
	m := make(map[string]bool, len(w))
	for _, x := range w {
		m[x] = true
	}
	return m
}

func dice(a, b map[string]bool) float64 {
	if len(a) > len(b) {
		a, b = b, a
	}
	n := 0
	for w := range a {
		if b[w] {
			n++
		}
	}
	return 2 * float64(n) / float64(len(a)+len(b))
}
