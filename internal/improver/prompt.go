package improver

// This file is the held-out wall: it is the only code that builds what the improver model reads. It reads dev
// questions and answers; of the held-out ones it sees Scores, which have no text, and verdicts, which are numbers and
// fixed codes. Text a person or a model wrote earlier passes quotesHeldOut first.

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/cdmx-in/kera/internal/evals"
)

const (
	builtinRecipe = `- For each wrong answer, name the mistake and add one short rule that would have prevented it; merge duplicate rules.
- Add a rule for a right but weak answer only when the weakness repeats. Leave alone what the answers already get right.
- When you add a rule, make room: merge or shorten others. Remove a rule when a round showed that it caused a mistake or changed nothing.
- Change the model or the reasoning effort only when the scores point at the model, and only to an allowed one.
- In the reason, say which mistake each change answers.`

	proposalFraming = `You improve the instructions of an AI assistant. You are given its current instructions, its scores, its answers to a set of development questions with the tool calls behind them, and what earlier proposals changed and how they did. Propose one better version. The proposal is measured on other questions that you never see, so write general rules: do not copy questions or reference answers into the instructions.

Read the tool calls to find the step where an answer went wrong, and fix that step. The instructions cost tokens on every answer, and so does every tool call they ask for: when you add a rule, shorten, merge or remove others, so that the instructions do not only grow.

Reply with exactly these four tags and nothing else:
<reason>why, and for each change the mistake it answers and the tool calls that show it, if any</reason>
<model>the base model id</model>
<effort>the reasoning effort: low, medium or high, or nothing for no setting</effort>
<instructions>the complete new instructions, not only the change</instructions>`

	recipeFraming = `You improve the recipe that guides how an AI assistant's instructions are improved. You are given the recipe of the last round and what that round showed. Propose a better recipe: general advice on how to make proposals, a few short lines.

Reply with exactly these two tags and nothing else:
<reason>what this round showed that the new recipe takes into account</reason>
<recipe>the complete new recipe</recipe>`

	coworkNote = `These instructions are added to every task an assistant works on by itself, for all users; each question is the goal of such a task. Only the instructions can change: leave <model> and <effort> empty. The answers come from test runs that can only read, so they say what they would have changed.`

	maxWrong, maxWeak   = 20, 5
	maxInstructions     = 32 << 10
	leftOut             = "(left out: it quotes a held-out question)"
	clipQuestion, clipA = 2000, 1500
	maxCalls, clipArgs  = 8, 200 // tool calls shown under one answer
)

var efforts = []string{"", "low", "medium", "high"}

var wordRe = regexp.MustCompile(`[\p{L}\p{N}]+`)

func words(s string) []string { return wordRe.FindAllString(strings.ToLower(s), -1) }

// quotesHeldOut reports text that repeats six words in a row of a held-out question or reference answer (all of a
// shorter one, from three words or twelve bytes on). ponytail: it catches quoting, not paraphrase; a reference of one
// or two short words cannot be told from ordinary text.
func quotesHeldOut(text string, cases []evals.Case) bool {
	have := " " + strings.Join(words(text), " ") + " "
	for _, c := range cases {
		if c.Split != "test" {
			continue
		}
		for _, secret := range []string{c.Q, c.Ref} {
			w := words(secret)
			n := min(6, len(w))
			if n < 3 {
				if joined := strings.Join(w, " "); len(joined) >= 12 && strings.Contains(have, joined) {
					return true
				}
				continue
			}
			for i := 0; i+n <= len(w); i++ {
				if strings.Contains(have, " "+strings.Join(w[i:i+n], " ")+" ") {
					return true
				}
			}
		}
	}
	return false
}

func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "") + " [cut]"
}

// devRows are the answers of the latest counted dev run of a version. The run must be a dev run, and its rows are
// filtered again by what the set says, so that a held-out answer cannot get through either way.
func (s *Service) devRows(ctx context.Context, r *Round, t Target, versionID string, set evals.SetRow) ([]evals.Row, error) {
	var runID string
	err := s.db.QueryRow(ctx, `SELECT r.id `+countedRuns+` ORDER BY r.created_at DESC LIMIT 1`,
		versionID, "dev", r.Settings.SetID, t.modelID(), r.Settings.JudgeModel).Scan(&runID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	rows, err := s.evals.Rows(ctx, runID)
	if err != nil {
		return nil, err
	}
	dev := map[string]bool{}
	for _, c := range set.Cases {
		if c.Split == "dev" {
			dev[c.ID] = true
		}
	}
	return slices.DeleteFunc(rows, func(row evals.Row) bool { return !dev[row.CaseID] }), nil
}

func evidenceOf(row evals.Row) (rank int, text string) {
	switch {
	case row.Evidence == nil:
		return 1, "no tools were used"
	case *row.Evidence >= 0.999:
		return 2, "yes"
	}
	return 0, "no"
}

// pickRows chooses what the improver reads: the wrong answers, and the right ones that stand on the least.
func pickRows(rows []evals.Row) (wrong, weak []evals.Row) {
	for _, row := range rows {
		invented := row.JudgeInvented != nil && *row.JudgeInvented
		switch {
		case invented || (row.JudgeScore != nil && *row.JudgeScore < 2):
			wrong = append(wrong, row)
		case row.JudgeScore != nil:
			weak = append(weak, row)
		}
	}
	slices.SortStableFunc(weak, func(a, b evals.Row) int {
		ea, _ := evidenceOf(a)
		eb, _ := evidenceOf(b)
		return cmp.Or(cmp.Compare(a.Facts, b.Facts), cmp.Compare(ea, eb), cmp.Compare(a.CaseID, b.CaseID))
	})
	return wrong[:min(len(wrong), maxWrong)], weak[:min(len(weak), maxWeak)]
}

// writeCalls says what the assistant did on the way to an answer. What the tools returned is left out, only its size is
// told: it is knowledge-base text, which can hold a held-out answer in other words.
func writeCalls(b *strings.Builder, row evals.Row, cases []evals.Case) {
	u := row.Usage
	fmt.Fprintf(b, "Tokens used: %d. Tool calls: %d\n", max(u.TotalTokens, u.PromptTokens+u.CompletionTokens), len(row.Tools))
	for i, c := range row.Tools {
		if i == maxCalls {
			fmt.Fprintf(b, "  and %d more\n", len(row.Tools)-maxCalls)
			break
		}
		args := strings.Join(strings.Fields(string(c.Args)), " ")
		if quotesHeldOut(args, cases) {
			args = leftOut
		}
		got := fmt.Sprintf("returned %d characters", len(c.Result))
		switch r := strings.TrimSpace(c.Result); {
		case c.Error:
			got = "failed"
		case r == "" || r == "[]" || r == "{}":
			got = "returned nothing"
		}
		fmt.Fprintf(b, "  %d. %s %s: %s\n", i+1, c.Name, clip(args, clipArgs), got)
	}
}

func writeRows(b *strings.Builder, title string, rows []evals.Row, facts map[string]int, cases []evals.Case) {
	if len(rows) == 0 {
		return
	}
	fmt.Fprintf(b, "### %s\n", title)
	for _, row := range rows {
		grade := "not graded"
		if row.JudgeScore != nil {
			grade = fmt.Sprintf("%d of 2", *row.JudgeScore)
		}
		if row.JudgeInvented != nil && *row.JudgeInvented {
			grade += ", invented a detail"
		}
		_, evidence := evidenceOf(row)
		n := facts[row.CaseID]
		fmt.Fprintf(b, "\nQuestion: %s\nReference answer: %s\nThe assistant's answer: %s\nJudge: %s (%s)\nRequired facts in the answer: %d of %d. In what the tools returned: %s\n",
			clip(row.Q, clipQuestion), clip(row.Ref, clipA), clip(row.Answer, clipA), grade, row.JudgeNote, int(math.Round(row.Facts*float64(n))), n, evidence)
		writeCalls(b, row, cases)
		if row.Error != "" {
			fmt.Fprintf(b, "The run failed: %s\n", clip(row.Error, 300))
		}
	}
}

func scoreLine(s Scores) string {
	v := func(p *float64) string {
		if p == nil {
			return "unknown"
		}
		return fmt.Sprintf("%.1f", *p)
	}
	return fmt.Sprintf("judge %s, facts %s, invented %s, tokens per answer %s (%d graded runs)", v(s.Judge), v(s.Facts), v(s.Invented), v(s.Tokens), s.graded())
}

func verdictLine(r *Result) string {
	if r == nil {
		return "no verdict"
	}
	var parts []string
	v := func(p *float64) string {
		if p == nil {
			return "?"
		}
		return fmt.Sprintf("%g", *p)
	}
	for _, c := range r.Measures {
		parts = append(parts, fmt.Sprintf("%s %s -> %s (change %s)", c.Name, v(c.Cur), v(c.Cand), v(c.Delta)))
	}
	return r.Code + ": " + strings.Join(parts, "; ")
}

// changedLines lists the lines a proposal added to and removed from the instructions it started from.
// ponytail: a set difference of lines, so a moved line is no change; instructions are lists of rules, not code.
func changedLines(before, after string) string {
	lines := func(s string) (out []string) {
		for l := range strings.SplitSeq(s, "\n") {
			if l = strings.TrimSpace(l); l != "" {
				out = append(out, l)
			}
		}
		return out
	}
	var b strings.Builder
	only := func(mark string, in, notIn []string) {
		for _, l := range in {
			if !slices.Contains(notIn, l) {
				fmt.Fprintf(&b, "    %s %s\n", mark, l)
			}
		}
	}
	was, now := lines(before), lines(after)
	only("+", now, was)
	only("-", was, now)
	return strings.TrimRight(b.String(), "\n")
}

// history renders the proposals of the target's last five rounds.
func (s *Service) history(ctx context.Context, t Target, cases []evals.Case) (string, error) {
	vs, err := s.versionsWhere(ctx, `target_id = $1 AND origin = 'improver' AND round_id IN
		(SELECT id FROM improver_round WHERE target_id = $1 ORDER BY created_at DESC LIMIT 5)`, t.ID)
	if err != nil {
		return "", err
	}
	// what each proposal started from, which can be older than those rounds
	all, err := s.versionsWhere(ctx, `target_id = $1`, t.ID)
	if err != nil {
		return "", err
	}
	instructions := map[string]string{}
	for _, v := range all {
		instructions[v.ID] = v.Instructions
	}
	safe := func(text string) string {
		if quotesHeldOut(text, cases) {
			return leftOut
		}
		return clip(text, 2000)
	}
	var b strings.Builder
	for _, v := range slices.Backward(vs) { // oldest first
		fmt.Fprintf(&b, "- Proposal (%s, model %s, effort %q): %s\n  Result: %s\n", v.Status, safe(v.Model), safe(v.Effort), safe(v.Reason), verdictLine(v.Verdict))
		if before, ok := instructions[v.ParentID]; ok && v.Status != "refused" {
			if d := changedLines(before, v.Instructions); d != "" {
				fmt.Fprintf(&b, "  Lines it changed:\n%s\n", safe(d))
			}
		}
		switch {
		case v.Note == "":
		case v.Status == "refused":
			fmt.Fprintf(&b, "  Refused before anyone saw it: %s\n", safe(v.Note))
		default:
			fmt.Fprintf(&b, "  The admin rejected it: %s\n", safe(v.Note))
		}
	}
	return b.String(), nil
}

// recipeOf is the recipe a round runs with. An earlier one that now quotes a held-out question (the set was switched)
// gives way to the built-in one.
func recipeOf(r *Round, cases []evals.Case) string {
	if r.Recipe == "" || quotesHeldOut(r.Recipe, cases) {
		return builtinRecipe
	}
	return r.Recipe
}

// promptHead is what both prompts share.
func (s *Service) promptHead(ctx context.Context, r *Round, t Target, cur Version, set evals.SetRow) (string, error) {
	dev, test, err := s.both(ctx, r, t, cur.ID)
	if err != nil {
		return "", err
	}
	history, err := s.history(ctx, t, set.Cases)
	if err != nil {
		return "", err
	}
	var b strings.Builder
	fmt.Fprintf(&b, "## Recipe\n%s\n\n## Current version\nModel: %s\nReasoning effort: %q\nInstructions:\n<current>\n%s\n</current>\n\n",
		recipeOf(r, set.Cases), cur.Model, cur.Effort, cur.Instructions)
	fmt.Fprintf(&b, "## Scores of the current version (0 to 100; judge and facts higher is better, invented and tokens lower)\nDevelopment questions: %s\nHeld-out questions (you only get these numbers): %s\n\n",
		scoreLine(dev), scoreLine(test))
	if history != "" {
		fmt.Fprintf(&b, "## Earlier proposals\n%s\n", history)
	}
	fmt.Fprintf(&b, "## The rule that keeps or rolls back a version\n%s\nTokens left in this round: %d\n", RuleText(r.Settings), max(r.Settings.SpendLimit-r.Spent, 0))
	return b.String(), nil
}

// proposalPrompt is the improver's input for a new version.
func (s *Service) proposalPrompt(ctx context.Context, r *Round, t Target, cur Version) (system, user string, err error) {
	set, err := s.evals.Set(ctx, r.Settings.SetID)
	if err != nil {
		return "", "", err
	}
	head, err := s.promptHead(ctx, r, t, cur, set)
	if err != nil {
		return "", "", err
	}
	rows, err := s.devRows(ctx, r, t, cur.ID, set)
	if err != nil {
		return "", "", err
	}
	facts := map[string]int{}
	for _, c := range set.Cases {
		facts[c.ID] = len(c.Facts)
	}
	var b strings.Builder
	b.WriteString(head)
	if t.Kind == kindCowork {
		b.WriteString("\n" + coworkNote + "\n")
	} else {
		fmt.Fprintf(&b, "\nModels allowed: %s\nEfforts allowed: low, medium, high, or nothing\n", strings.Join(allowedModels(r.Settings, cur), ", "))
	}
	b.WriteString("\n## Answers to the development questions\n")
	wrong, weak := pickRows(rows)
	writeRows(&b, "Wrong answers", wrong, facts, set.Cases)
	writeRows(&b, "Right answers that stand on the least", weak, facts, set.Cases)
	return proposalFraming, b.String(), nil
}

// recipePrompt is the improver's input after a verdict.
func (s *Service) recipePrompt(ctx context.Context, r *Round, t Target, cur Version) (system, user string, err error) {
	set, err := s.evals.Set(ctx, r.Settings.SetID)
	if err != nil {
		return "", "", err
	}
	head, err := s.promptHead(ctx, r, t, cur, set)
	if err != nil {
		return "", "", err
	}
	if note := r.RecipeNote; note != "" {
		if quotesHeldOut(note, set.Cases) {
			note = leftOut
		}
		head += "\nThe admin rejected your last recipe: " + note + "\n"
	}
	return recipeFraming, head, nil
}

func allowedModels(st Settings, cur Version) []string {
	if slices.Contains(st.ModelsAllowed, cur.Model) {
		return st.ModelsAllowed
	}
	return append([]string{cur.Model}, st.ModelsAllowed...)
}

// tag returns the text between the first <name> and the last </name>, so that the instructions may hold tags of their
// own. Tags rather than JSON: small models break JSON escaping.
func tag(text, name string) (string, bool) {
	_, rest, ok := strings.Cut(text, "<"+name+">")
	end := strings.LastIndex(rest, "</"+name+">")
	if !ok || end < 0 {
		return "", false
	}
	return strings.TrimSpace(rest[:end]), true
}

// answerOnly drops the thinking some models write ahead of their answer.
func answerOnly(text string) string {
	if i := strings.LastIndex(text, "</think>"); i >= 0 {
		return text[i+len("</think>"):]
	}
	return text
}

// proposal reads the improver's reply and says why it cannot be shown to anyone, "" when it can. The reply is never
// read for a judgment on itself: only decide judges, on scores.
func proposal(reply string, st Settings, cur Version) (v Version, cause string) {
	reply = answerOnly(reply)
	v = Version{Instructions: "", Model: cur.Model, Effort: cur.Effort}
	// the other tags are read outside the instructions, which may mention them
	outside := reply
	if before, rest, ok := strings.Cut(reply, "<instructions>"); ok {
		if end := strings.LastIndex(rest, "</instructions>"); end >= 0 {
			outside = before + rest[end+len("</instructions>"):]
		}
	}
	v.Reason, _ = tag(outside, "reason")
	v.Reason = clip(v.Reason, 4000)
	if m, ok := tag(outside, "model"); ok && m != "" {
		v.Model = clip(m, 200)
	}
	if e, ok := tag(outside, "effort"); ok {
		if v.Effort = clip(strings.ToLower(e), 20); v.Effort == "empty" {
			v.Effort = ""
		}
	}
	instructions, ok := tag(reply, "instructions")
	v.Instructions = instructions
	switch {
	case !ok || instructions == "":
		cause = "the reply had no <instructions>"
	case len(instructions) > maxInstructions:
		v.Instructions = clip(instructions, maxInstructions)
		cause = "the instructions are longer than 32 KB"
	case st.RunModel != "" && (v.Model != cur.Model || v.Effort != cur.Effort):
		cause = "only the instructions can change here, not the model or the reasoning effort"
	case v.Model != cur.Model && !slices.Contains(st.ModelsAllowed, v.Model):
		cause = "the model " + v.Model + " is not allowed"
	case v.Effort != cur.Effort && !slices.Contains(efforts, v.Effort):
		cause = "the reasoning effort " + v.Effort + " is not allowed"
	case v.content().same(cur.content()):
		cause = "nothing is changed"
	}
	return v, cause
}
