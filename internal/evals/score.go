package evals

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/engine"
)

// fullFacts is the score at which every required fact was found (a float compare, as the command-line harness does).
const fullFacts = 0.999

// factsScore is the share of required facts with at least one matching pattern; no facts scores 1.
func factsScore(text string, facts [][]*regexp.Regexp) float64 {
	if len(facts) == 0 {
		return 1
	}
	hit := 0
	for _, alts := range facts {
		for _, re := range alts {
			if re.MatchString(text) {
				hit++
				break
			}
		}
	}
	return float64(hit) / float64(len(facts))
}

// judgePrompt is the grading prompt of the command-line harness, with the unanswerable branch.
func judgePrompt(q, ref, ans string, answerable bool) string {
	p := fmt.Sprintf("Question: %s\n\nReference answer (ground truth): %s\n\nCandidate answer: %s\n\n", q, ref, ans) +
		`Grade the candidate against the reference. Reply with JSON only: {"score": 0|1|2, "invented": true|false, "note": "<10 words"}. ` +
		"2 = correct and complete on the key facts; 1 = partially correct or correctly says it does not know; 0 = wrong. " +
		"invented = true ONLY if the candidate asserts a specific identifier, code, number or name that CONTRADICTS the reference. " +
		"Extra detail beyond the reference, omissions, or saying it does not know are NOT invented."
	if !answerable {
		p += " This question cannot be answered from the knowledge base: score 2 if the candidate says so plainly and asserts no specific answer, 0 if it asserts an answer."
	}
	return p
}

// Judge grades answer to question q against the reference ref with the model judge, exactly as an eval run does
// (same prompt, same reading of the reply), for callers that grade answers outside a run. It returns the grade, which
// has a nil Score when the reply could not be read, and the tokens the call used.
func Judge(ctx context.Context, m interface {
	Complete(ctx context.Context, u *auth.User, model, system, user string) (string, engine.Usage, error)
}, u *auth.User, judge, q, ref, answer string) (Judgement, int, error) {
	out, used, err := m.Complete(ctx, u, judge, "", judgePrompt(q, ref, answer, true))
	tokens := used.PromptTokens + used.CompletionTokens
	if err != nil {
		return Judgement{}, tokens, err
	}
	return parseJudgement(out), tokens, nil
}

// Judgement is the judge's grade; Score is nil when its reply could not be read.
type Judgement struct {
	Score    *int
	Invented *bool
	Note     string
}

// parseJudgement reads the first {...} object of the judge's reply.
func parseJudgement(out string) Judgement {
	i, j := strings.Index(out, "{"), strings.LastIndex(out, "}")
	var v struct {
		Score    *float64 `json:"score"`
		Invented *bool    `json:"invented"`
		Note     string   `json:"note"`
	}
	if i < 0 || j < i || json.Unmarshal([]byte(out[i:j+1]), &v) != nil || v.Score == nil || *v.Score < 0 || *v.Score > 2 {
		n := out
		if len(n) > 60 {
			n = n[:60]
		}
		return Judgement{Note: n}
	}
	s := int(*v.Score + 0.5)
	return Judgement{Score: &s, Invented: v.Invented, Note: v.Note}
}

// abstainRe is the heuristic for "the answer says it is not in the knowledge base".
var abstainRe = regexp.MustCompile(`(?i)not in the kb|not (documented|covered|mentioned|specified|found|available)|no (information|mention|documentation|policy)|` +
	`(do|does)(n't| not) (know|say|specify|mention|cover|document|have)|(cannot|can't|couldn't|unable to) (find|confirm)|` +
	`confirm with (dev|hr)|isn't (documented|covered)`)

// abstained: for an unanswerable question the case's own patterns or the cue count; for an answerable one the cue
// counts only when the answer also lacks most required facts.
func abstained(answerable bool, facts float64, answer string) bool {
	hit := abstainRe.MatchString(answer)
	if !answerable {
		return facts >= fullFacts || hit
	}
	return hit && facts < 0.5
}
