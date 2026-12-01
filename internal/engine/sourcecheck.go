package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/cdmx-in/kera/internal/guard"
)

// Source check: a statement that cites a knowledge passage is compared with it. A number in the statement must occur in
// the passage (or in the conversation, the instructions or a tool result the model read), and so must a code such as
// RATE_LIMITED or INV-204. It is plain code: no model, no setup. It runs when the text of the reply is finished and
// changes none of it; the end of the run waits for it for at most half a second (maxCheckTime), and a problem in it
// never fails the run. What it cannot know: whether a value that does occur belongs to the
// thing the statement says it belongs to.
//
// It runs only for an assistant it was switched on for (features.source_check is true), and the setting
// chat.source_check can forbid it everywhere. It is off by default on purpose: measured on replies it was not tuned on,
// it found numbers a model was told to make up, but none of the mistakes the model made by itself (see the README).
// It is skipped for a run an outlet hook with "evidence": true handles (the grounding sidecar), so there are never two
// notes.

const (
	maxStatements = 60        // ponytail: later statements of one reply are not checked
	maxReplyBytes = 64 << 10  // and what comes after this
	maxValues     = 60        // numbers and codes looked up in one statement
	maxCheckBytes = 512 << 10 // a run with more text to compare with is not checked at all
	maxNoted      = 5         // statements a note quotes
	quoteChars    = 110
)

// maxCheckTime is how long a run waits for the check, and how long the check goes on looking (tests shorten it).
var maxCheckTime = 500 * time.Millisecond

// ---- statements -----------------------------------------------------------------------

var (
	citesRe  = regexp.MustCompile(`\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\]`)
	markerRe = regexp.MustCompile(`^\s*(?:(?:[-*+>]|\d{1,2}[.)])\s+)+`)
	ruleRe   = regexp.MustCompile(`^[\s|:*_=-]+$`)
	endRe    = regexp.MustCompile(`[.!?][*_)"']*(?:\s*\[\d{1,3}(?:\s*,\s*\d{1,3})*\])*`)
	startRe  = regexp.MustCompile("^\\s+[\"'(*`_]*[\\p{Lu}\\p{Nd}]")
	linkRe   = regexp.MustCompile(`\[([^\]]*)\]\([^)]*\)`)
	urlRe    = regexp.MustCompile(`https?://\S+`)
	spacesRe = regexp.MustCompile(`\s+([.,;:!?])`)
)

// sourceStatements is a reply's sentences, list items and table rows, without code blocks and headings. A sentence
// keeps the citations written after its full stop.
func sourceStatements(reply string) []string {
	var out []string
	add := func(s string) {
		if s = strings.TrimSpace(s); s != "" && strings.ContainsFunc(citesRe.ReplaceAllString(s, ""), isWordRune) {
			out = append(out, s)
		}
	}
	fence := ""
	for _, line := range strings.Split(reply, "\n") {
		t := strings.TrimSpace(markerRe.ReplaceAllString(line, "")) // a fence can stand inside a list item
		if fence != "" {
			if run := fenceRun(t); strings.HasPrefix(run, fence) && run == t {
				fence = ""
			}
			continue
		}
		// a line such as ```x``` is inline code, not the start of a block
		if run := fenceRun(t); run != "" && !(run[0] == '`' && strings.Contains(t[len(run):], "`")) {
			fence = run
			continue
		}
		line = strings.TrimSpace(markerRe.ReplaceAllString(line, ""))
		if line == "" || strings.HasPrefix(line, "#") || ruleRe.MatchString(line) {
			continue
		}
		if strings.HasPrefix(line, "|") {
			add(line)
			continue
		}
		start := 0
		for _, m := range endRe.FindAllStringIndex(line, -1) {
			if rest := line[m[1]:]; strings.TrimSpace(rest) == "" || startRe.MatchString(rest) {
				add(line[start:m[1]])
				start = m[1]
			}
		}
		add(line[start:])
	}
	return out
}

func isWordRune(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }

// fenceRun is the run of three or more backticks or tildes a line starts with.
func fenceRun(line string) string {
	for _, c := range []string{"`", "~"} {
		if n := len(line) - len(strings.TrimLeft(line, c)); n >= 3 {
			return line[:n]
		}
	}
	return ""
}

// bodyOf is a statement's text as far as it is compared: without citations, link targets and bare URLs.
func bodyOf(s string) string {
	s = linkRe.ReplaceAllString(citesRe.ReplaceAllString(s, " "), "$1 ")
	return urlRe.ReplaceAllString(s, " ")
}

// citesOf is the citation numbers of a statement.
func citesOf(s string) []int {
	var out []int
	for _, m := range citesRe.FindAllStringSubmatch(s, -1) {
		for _, n := range strings.Split(m[1], ",") {
			if v, err := strconv.Atoi(strings.TrimSpace(n)); err == nil && !slices.Contains(out, v) {
				out = append(out, v)
			}
		}
	}
	return out
}

// ---- numbers --------------------------------------------------------------------------

// A number may be written "1,500.50", "1.500,50", "1 500" or "1,50,000". numberKeys is every value the written form can
// mean, so that the same value in another format is found, and "0.5" is still not "5".
var (
	numTokenRe = regexp.MustCompile(`\d+(?:[.,'’]\d+)*`)
	spaceNumRe = regexp.MustCompile(`(\d)[ \n\x{00a0}\x{202f}\x{2009}](\d{3})(\D|$)`) // \n: a number broken over two lines of a PDF
)

func numberKeys(tok string) []string {
	var out []string
	add := func(s string) { // text, not a float: ids of many digits must not become equal
		whole, frac, _ := strings.Cut(s, ".")
		k := strings.TrimLeft(whole, "0")
		if k == "" {
			k = "0"
		}
		if frac = strings.TrimRight(frac, "0"); frac != "" {
			k += "." + frac
		}
		if !slices.Contains(out, k) {
			out = append(out, k)
		}
	}
	tok = strings.NewReplacer("’", "", "'", "").Replace(tok)
	last := strings.LastIndexAny(tok, ".,")
	if last < 0 {
		add(tok)
		return out
	}
	sep := tok[last : last+1]
	// the whole number without any separators (all were for grouping), when no group is shorter than 2 digits
	if grouped(tok) {
		add(strings.NewReplacer(",", "", ".", "").Replace(tok))
		if len(tok)-last-1 == 3 && tok[0] != '0' { // "2,000" and "1.500" mean thousands, not 2 and 1.5 with three decimals
			return out
		}
	}
	// the last separator is the decimal one, the other kind (if any) was for grouping
	other := map[string]string{".": ",", ",": "."}[sep]
	if strings.Count(tok, sep) == 1 && (strings.Count(tok, other) == 0 || strings.LastIndex(tok, other) < last) {
		add(strings.ReplaceAll(tok[:last], other, "") + "." + tok[last+1:])
	}
	if len(out) == 0 { // such as a version number: only itself
		out = append(out, tok)
	}
	return out
}

// A token that is no single number is split into its parts, on both sides: a dotted date ("20.01.2027", found as 20, 1
// and 2027, such as a date written in words) and a list written without spaces ("80,443,8080"). A grouped amount such as
// "1,500" or "5,12,100" is never split: a part of it is a different number.
var (
	dateRe   = regexp.MustCompile(`^\d{1,2}\.\d{1,2}\.(?:\d{2}|\d{4})$`)
	amountRe = regexp.MustCompile(`^(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d{1,2}(?:,\d{2})*,\d{3}(?:\.\d+)?)$`)
)

func listParts(tok string) []string {
	switch {
	case dateRe.MatchString(tok):
		return strings.Split(tok, ".")
	case strings.Count(tok, ",") >= 2 && !amountRe.MatchString(tok):
		return strings.Split(tok, ",")
	}
	return nil
}

// A line of a table without spaces after its commas, such as a spreadsheet row ("Team,5,12,100"): each cell counts.
var (
	commaSpaceRe  = regexp.MustCompile(`,\s`)
	letterCommaRe = regexp.MustCompile(`\p{L},|,\p{L}`)
)

func isRow(line string) bool {
	return strings.Count(line, ",") >= 2 && !commaSpaceRe.MatchString(line) &&
		(!strings.Contains(line, " ") || letterCommaRe.MatchString(line))
}

// grouped reports separators that could all be grouping: two or three digits after each.
func grouped(tok string) bool {
	parts := strings.FieldsFunc(tok, func(r rune) bool { return r == ',' || r == '.' })
	for i, p := range parts {
		if (i == 0 && (len(p) == 0 || len(p) > 3)) || (i > 0 && len(p) != 2 && len(p) != 3) {
			return false
		}
	}
	return len(parts) > 1
}

// numTokens is the numbers of a text: digits not inside an identifier such as S3 or GW-210. A unit may follow (15kg).
func numTokens(text string) []string {
	var out []string
	for _, m := range numTokenRe.FindAllStringIndex(text, -1) {
		if i := m[0]; i > 0 {
			p, size := utf8.DecodeLastRuneInString(text[:i])
			if p == '_' || unicode.IsLetter(p) || unicode.IsDigit(p) {
				continue
			}
			if p == '-' || p == '/' { // GW-210, v2/accounts
				if q, _ := utf8.DecodeLastRuneInString(text[:i-size]); unicode.IsLetter(q) {
					continue
				}
			}
		}
		if rest := text[m[1]:]; rest != "" {
			n := 0
			for n < len(rest) && (rest[n] >= 'a' && rest[n] <= 'z' || rest[n] >= 'A' && rest[n] <= 'Z') {
				n++
			}
			if n > 3 || (n < len(rest) && rest[n] == '_') {
				continue
			}
		}
		out = append(out, text[m[0]:m[1]])
	}
	return out
}

// numberWords of the languages the check knows. A digit in a statement may stand for a word in the passage.
var numberWords = map[string]string{"one": "1", "two": "2", "three": "3", "four": "4", "five": "5", "six": "6", "seven": "7",
	"eight": "8", "nine": "9", "ten": "10", "eleven": "11", "twelve": "12", "thirteen": "13", "fourteen": "14", "fifteen": "15",
	"sixteen": "16", "seventeen": "17", "eighteen": "18", "nineteen": "19", "first": "1", "third": "3",
	"fourth": "4", "fifth": "5", "sixth": "6", "seventh": "7", "eighth": "8", "ninth": "9", "tenth": "10", "once": "1",
	"twice": "2", "noon": "12", "midnight": "0", "twenty": "20", "thirty": "30", "forty": "40",
	"fifty": "50", "sixty": "60", "seventy": "70", "eighty": "80", "ninety": "90"}

var wordRe = regexp.MustCompile(`[\p{L}]+`)

// monthNames: a date may be written with the month as a word in the source and as a number in the reply ("may" is left
// out, it is mostly a verb). English, German, French and Spanish.
var monthNames = map[string]string{}

func init() {
	for i, names := range []string{"january januar janvier enero jan", "february februar février fevrier febrero feb", "march märz mars marzo",
		"april avril abril apr", "", "june juni juin junio jun", "july juli juillet julio jul", "august août aout agosto aug",
		"september septembre septiembre sep sept", "october oktober octobre octubre oct okt", "november novembre noviembre nov",
		"december dezember décembre decembre diciembre dec dez"} {
		for _, n := range strings.Fields(names) {
			monthNames[n] = strconv.Itoa(i + 1)
		}
	}
}

// mayRe is a date in May (the word alone is mostly a verb), tensRe a compound such as twenty-one.
var (
	mayRe  = regexp.MustCompile(`(?i)\b(?:may|mai)\s+\d{1,4}\b|\b\d{1,2}\.?\s+(?:may|mai)\b`)
	tensRe = regexp.MustCompile(`\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[- ](one|two|three|four|five|six|seven|eight|nine)\b`)
)

// clockRe is a time of day with minutes, meridiemRe one with am or pm: the hour may be written the other way in a reply.
var (
	clockRe    = regexp.MustCompile(`(\d{1,2}):\d{2}`)
	meridiemRe = regexp.MustCompile(`(\d{1,2})(?::\d{2})?[\s\x{00a0}\x{202f}]*([ap])\.?[\s\x{00a0}\x{202f}]*m\b`)
)

// numberSet is the values a text holds, for a lookup of what a statement says.
func numberSet(text string) map[string]bool {
	set := map[string]bool{}
	// every run of digits, also inside an identifier (AES-256), so that "AES 256" is found; "1 500" counts as 1500 and
	// as 1 and 500
	texts := []string{text}
	if joined := joinDigits(text); joined != text {
		texts = append(texts, joined)
	}
	for _, t := range texts {
		for _, tok := range numTokenRe.FindAllString(t, -1) {
			for _, part := range append(listParts(tok), tok) {
				for _, k := range numberKeys(part) {
					set[k] = true
				}
			}
		}
	}
	for _, line := range strings.Split(text, "\n") {
		if line = strings.TrimSpace(line); !isRow(line) {
			continue
		}
		for _, cell := range strings.Split(line, ",") {
			for _, tok := range numTokenRe.FindAllString(cell, -1) {
				for _, k := range numberKeys(tok) {
					set[k] = true
				}
			}
		}
	}
	low := strings.ToLower(text)
	if mayRe.MatchString(text) {
		set["5"] = true
	}
	for _, m := range tensRe.FindAllStringSubmatch(low, -1) {
		n, _ := strconv.Atoi(numberWords[m[1]])
		k, _ := strconv.Atoi(numberWords[m[2]])
		set[strconv.Itoa(n+k)] = true
	}
	for _, m := range clockRe.FindAllStringSubmatch(low, -1) {
		if h, _ := strconv.Atoi(m[1]); h > 12 && h < 24 {
			set[strconv.Itoa(h-12)] = true
		}
	}
	for _, m := range meridiemRe.FindAllStringSubmatch(low, -1) {
		if h, _ := strconv.Atoi(m[1]); m[2] == "p" && h < 12 {
			set[strconv.Itoa(h+12)] = true
		} else if m[2] == "a" && h == 12 {
			set["0"] = true
		}
	}
	for _, w := range wordRe.FindAllString(low, -1) {
		if v := numberWords[w]; v != "" {
			set[v] = true
		}
		if v := monthNames[w]; v != "" {
			set[v] = true
		}
	}
	return set
}

// joinDigits joins numbers written with a space as separator ("1 500").
func joinDigits(text string) string {
	for range 4 { // each pass joins one more group
		next := spaceNumRe.ReplaceAllString(text, "$1$2$3")
		if next == text {
			break
		}
		text = next
	}
	return text
}

// ---- codes ----------------------------------------------------------------------------

var (
	tokenRe = regexp.MustCompile(`\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|[A-Za-z0-9_]+(?:(?:::|[.:/-])[A-Za-z0-9_]+)*`)
	codeRe  = regexp.MustCompile(`^[A-Z]{2,}-\d+$`)
)

var wordSuffixRe = regexp.MustCompile(`(?:-[a-z]+)+$`)

// codesOf is the identifiers of a statement: names with an underscore or two colons, and ones such as INV-204. Other
// words with digits (100GB, 20-Jan-2027, FY2026, v2.10.3) are left alone: they are written in too many ways.
func codesOf(body string) []string {
	var out []string
	for _, t := range tokenRe.FindAllString(body, -1) {
		if len(out) == maxValues {
			break
		}
		t = strings.Trim(t, "_")
		if strings.Contains(t, "_") {
			t = wordSuffixRe.ReplaceAllString(t, "") // PAYMENT_HOLD-related
		}
		if !strings.ContainsFunc(t, unicode.IsLetter) {
			continue
		}
		if (strings.Contains(t, "_") || strings.Contains(t, "::") || codeRe.MatchString(t)) && !slices.Contains(out, t) {
			out = append(out, t)
		}
	}
	return out
}

var codeReplacer = strings.NewReplacer(",", "", "[", "", "]", "", "\\", "", "`", "", "-", " ")

// normaliseCode makes two spellings of one identifier equal, such as [a_b]:x and a_b:x, or SHA-256 and SHA 256.
func normaliseCode(s string) string {
	return codeReplacer.Replace(strings.ToLower(s))
}

// occurs reports the code as a whole token, not as part of a longer one.
func occurs(code, haystack string) bool {
	return occursForm(normaliseCode(code), haystack) || occursForm(strings.ReplaceAll(strings.ToLower(code), "-", ""), haystack)
}

func occursForm(needle, haystack string) bool {
	for off := 0; ; {
		i := strings.Index(haystack[off:], needle)
		if i < 0 {
			return false
		}
		i += off
		before, _ := utf8.DecodeLastRuneInString(haystack[:i])
		after, _ := utf8.DecodeRuneInString(haystack[i+len(needle):])
		if !isTokenRune(before) && !isTokenRune(after) {
			return true
		}
		off = i + 1
	}
}

func isTokenRune(r rune) bool {
	return r != utf8.RuneError && (r == '_' || unicode.IsLetter(r) || unicode.IsDigit(r))
}

// ---- the check ------------------------------------------------------------------------

// scFlag is a statement with a value that is not where it should be.
type scFlag struct {
	Statement string
	Missing   []string
}

// scInput is what a reply is checked against.
type scInput struct {
	passages map[int]string // citation number -> its text
	other    string         // the conversation, the instructions, tool results
}

// calcRe is a statement that shows its own arithmetic ("3 × 5 = 15"): a value in it is worked out, not copied. A
// setting such as timeout=999 is not one.
var calcRe = regexp.MustCompile(`[\d)%€$£][\s*_]*=(?:[^=]|$)|[≈×÷]`)

// checkSources is the flagged statements of a reply, and how many cited statements were compared. It stops when the
// context ends or the time is up; what is left is not flagged.
func checkSources(ctx context.Context, reply string, in scInput) (flags []scFlag, checked int) {
	if len(reply) > maxReplyBytes { // at a line end, so that no number is cut in two
		reply = reply[:maxReplyBytes]
		reply = reply[:strings.LastIndexByte(reply, '\n')+1]
	}
	started := time.Now()
	late := func() bool { return ctx.Err() != nil || time.Since(started) > maxCheckTime }
	statements := sourceStatements(reply)
	worked := "" // what the reply works out itself ("12 × 3 = 36") is not a value to copy from a source
	for _, s := range firstN(statements, maxStatements) {
		if b := bodyOf(s); calcRe.MatchString(b) {
			worked += b + "\n"
		}
	}
	sets, texts := map[int]map[string]bool{}, map[int]string{} // of the passages, when a statement cites them
	// long texts, so they are read only when a value is not in the cited passage
	otherSet := sync.OnceValue(func() map[string]bool { return numberSet(in.other + "\n" + worked) })
	otherCodes := sync.OnceValue(func() string { return normaliseCode(in.other) })
	for i, s := range statements {
		if i >= maxStatements || late() {
			break
		}
		nums := citesOf(s)
		if len(nums) == 0 || slices.ContainsFunc(nums, func(n int) bool { _, ok := in.passages[n]; return !ok }) {
			continue // no citation, or one of something that is not a passage: nothing to compare with
		}
		checked++
		for _, n := range nums {
			if sets[n] == nil {
				sets[n], texts[n] = numberSet(in.passages[n]), normaliseCode(in.passages[n])
			}
		}
		body := bodyOf(s)
		var missing []string
		if !calcRe.MatchString(body) {
			cited := func(tok string) bool {
				return slices.ContainsFunc(numberKeys(tok), func(k string) bool {
					return k == "0" || slices.ContainsFunc(nums, func(n int) bool { return sets[n][k] })
				})
			}
			lookup := func(tok string) bool {
				if cited(tok) || slices.ContainsFunc(numberKeys(tok), func(k string) bool { return otherSet()[k] }) {
					return true
				}
				// the parts of a date or a list must all be in the cited passages, not just anywhere in the conversation
				parts := listParts(tok)
				return len(parts) > 0 && !slices.ContainsFunc(parts, func(p string) bool { return !cited(p) })
			}
			missing = notFound(firstN(numTokens(joinDigits(body)), maxValues), lookup)
			if len(missing) > 0 && len(notFound(firstN(numTokens(body), maxValues), lookup)) == 0 {
				missing = nil // "5 100 GB" is two numbers here, not 5100
			}
		}
		has := func(code string) bool {
			return slices.ContainsFunc(nums, func(n int) bool { return occurs(code, texts[n]) }) || occurs(code, otherCodes())
		}
		for _, c := range codesOf(body) {
			if late() { // one lookup can read all the sources: the statement is left unflagged rather than half checked
				return flags, checked
			}
			if !has(c) && !hasParts(c, has) && !slices.Contains(missing, c) {
				missing = append(missing, c)
			}
		}
		if len(missing) > 0 {
			flags = append(flags, scFlag{Statement: s, Missing: missing})
		}
	}
	return flags, checked
}

// maxCodeParts is how many parts a joined code may have to be looked up part by part.
const maxCodeParts = 8

// fileEndings may follow a name that the source gives without them, such as travel_policy.pdf.
var fileEndings = []string{"pdf", "md", "txt", "csv", "json", "yaml", "yml", "html", "docx", "xlsx"}

// hasParts reports a code written as several joined ones ("Status:PAYMENT_HOLD") when every part of it is there.
func hasParts(code string, has func(string) bool) bool {
	if n := strings.Count(code, ".") + strings.Count(code, ":") + strings.Count(code, "/"); n == 0 || n > maxCodeParts {
		return false
	}
	parts := strings.FieldsFunc(code, func(r rune) bool { return r == '.' || r == ':' || r == '/' })
	if len(parts) > 1 && slices.Contains(fileEndings, strings.ToLower(parts[len(parts)-1])) {
		parts = parts[:len(parts)-1]
	}
	return slices.ContainsFunc(parts, func(p string) bool { return len(codesOf(p)) > 0 }) &&
		!slices.ContainsFunc(parts, func(p string) bool { return !has(p) })
}

func firstN[T any](v []T, n int) []T { return v[:min(len(v), n)] }

// notFound is the tokens, each once, for which found says no.
func notFound(toks []string, found func(string) bool) []string {
	var out []string
	for _, t := range toks {
		if !found(t) && !slices.Contains(out, t) {
			out = append(out, t)
		}
	}
	return out
}

// sourceNotice is the block under a reply, or nil. It never says that a reply was checked and found right.
func sourceNotice(flags []scFlag) json.RawMessage {
	if len(flags) == 0 {
		return nil
	}
	head := "Source check: 1 statement to verify."
	if len(flags) > 1 {
		head = fmt.Sprintf("Source check: %d statements to verify.", len(flags))
	}
	var items []string
	for _, f := range flags[:min(len(flags), maxNoted)] {
		items = append(items, fmt.Sprintf("“%s”: not in the cited source: %s", quoteStatement(f.Statement), strings.Join(clipList(f.Missing), ", ")))
	}
	if n := len(flags) - maxNoted; n > 0 {
		items = append(items, fmt.Sprintf("and %d more", n))
	}
	b, _ := json.Marshal(map[string]any{"type": "notice", "kind": "grounding", "text": head, "items": items})
	return b
}

func clipList(v []string) []string {
	var out []string
	for i, s := range v {
		if i == 5 {
			return append(out, fmt.Sprintf("and %d more", len(v)-5))
		}
		out = append(out, clip(s, 40))
	}
	return out
}

func quoteStatement(s string) string {
	s = linkRe.ReplaceAllString(s, "$1")
	s = strings.NewReplacer("*", "", "`", "").Replace(citesRe.ReplaceAllString(s, ""))
	s = strings.Trim(strings.TrimSpace(s), "|")
	s = spacesRe.ReplaceAllString(strings.Join(strings.Fields(s), " "), "$1")
	if len(s) <= quoteChars {
		return s
	}
	cut := clip(s, quoteChars)
	if i := strings.LastIndex(cut, " "); i > 0 {
		cut = cut[:i]
	}
	return strings.TrimSuffix(cut, "…") + "…"
}

// ---- wiring ---------------------------------------------------------------------------

// sourceCheckOn reports whether the built-in check applies to the run: switched on for the assistant and not forbidden
// by the setting, knowledge to cite, and no outlet hook that asks for the evidence and so makes its own check.
func (e *Engine) sourceCheckOn(ctx context.Context, x *exec) bool {
	if x.m.Features["source_check"] != true || !e.Settings.Bool(ctx, "chat.source_check") {
		return false
	}
	if len(x.m.Knowledge) == 0 && len(x.collections) == 0 {
		return false
	}
	hook, err := e.collectsEvidence(ctx, x)
	return err == nil && !hook
}

// sourceInput is the passages and the rest the model read, from the evidence log. It is false when that is missing,
// incomplete or too long: what is missing could be what supports the reply.
func (x *exec) sourceInput() (scInput, bool) {
	items, complete := x.evidence.list()
	notes, all := x.evidence.notes()
	if !complete || !all || len(items) == 0 {
		return scInput{}, false
	}
	in := scInput{passages: map[int]string{}}
	var other strings.Builder
	size := len(notes)
	for _, it := range items {
		size += len(it.Text)
		if size > maxCheckBytes {
			return scInput{}, false
		}
		if it.Cite > 0 {
			in.passages[it.Cite] += it.Text + "\n" + it.Name + "\n"
			continue
		}
		if it.Name == "query_knowledge_files" {
			if passages := toolPassages(it.Text); passages != nil {
				for n, t := range passages {
					in.passages[n] += t
				}
				continue
			}
		}
		other.WriteString(plainText(it.Text) + "\n")
	}
	other.WriteString(notes)
	in.other = other.String()
	return in, len(in.passages) > 0
}

// toolPassages is the numbered passages of a query_knowledge_files result; nil when it is not one (or was cut).
func toolPassages(text string) map[int]string {
	type hit struct {
		Source  int    `json:"source"`
		File    string `json:"file"`
		Text    string `json:"text"`
		Section string `json:"section"`
		Page    int    `json:"page"`
	}
	var hits []hit
	if json.Unmarshal([]byte(text), &hits) != nil {
		return nil
	}
	out := map[int]string{}
	if !slices.ContainsFunc(hits, func(h hit) bool { return h.Source > 0 }) {
		return nil // not a passage list, such as a tool server's tool of the same name
	}
	for _, h := range hits {
		if h.Source > 0 {
			out[h.Source] += fmt.Sprintf("%s\n%s\n%s\n%d\n", h.Text, h.File, h.Section, h.Page)
		}
	}
	return out
}

// plainText is a JSON tool result as its strings and numbers, or the text itself.
func plainText(text string) string {
	var v any
	dec := json.NewDecoder(strings.NewReader(text))
	dec.UseNumber() // an id of 19 digits must not become a rounded float
	if dec.Decode(&v) != nil || dec.More() {
		return text
	}
	var b strings.Builder
	var walk func(any)
	walk = func(v any) {
		switch t := v.(type) {
		case map[string]any:
			for k, e := range t {
				b.WriteString(k + "\n")
				walk(e)
			}
		case []any:
			for _, e := range t {
				walk(e)
			}
		case string:
			b.WriteString(t + "\n")
		case json.Number:
			b.WriteString(t.String() + "\n")
		case bool:
			fmt.Fprintln(&b, t)
		}
	}
	walk(v)
	return b.String()
}

// sourceCheck adds the notice to a finished reply, when there is something to note. Nothing here can fail the run, and the
// run waits for at most maxCheckTime: what has not finished by then is dropped, also what cannot be interrupted.
func (e *Engine) sourceCheck(ctx context.Context, x *exec) {
	defer func() {
		if v := recover(); v != nil {
			slog.Error("source check panic", "run", x.run.ID, "value", v)
		}
	}()
	if x.evidence == nil || !x.evidence.Builtin || !e.sourceCheckOn(ctx, x) {
		return
	}
	started := time.Now()
	x.run.mu.Lock()
	reply := x.run.state.Text()
	x.run.mu.Unlock()
	if !strings.Contains(reply, "[") {
		return
	}
	in, ok := x.sourceInput()
	if !ok {
		return
	}
	// the model read masked text: what it says can differ from the stored text, and a note must not tell one from the other
	masked := e.Models.MasksInput(x.m)
	type result struct {
		flags   []scFlag
		checked int
	}
	done := make(chan result, 1)
	go func() {
		defer func() {
			if v := recover(); v != nil {
				slog.Error("source check panic", "run", x.run.ID, "value", v)
				done <- result{}
			}
		}()
		if masked && masksAny(in) {
			done <- result{}
			return
		}
		flags, checked := checkSources(ctx, reply, in)
		done <- result{flags, checked}
	}()
	select {
	case r := <-done:
		if r.checked > 0 {
			slog.Info("source check", "run", x.run.ID, "model", x.m.ID, "checked", r.checked, "flagged", len(r.flags),
				"ms", time.Since(started).Milliseconds())
		}
		if b := sourceNotice(r.flags); b != nil {
			x.run.block(b)
		}
	case <-ctx.Done():
	case <-time.After(maxCheckTime):
		slog.Info("source check stopped: out of time", "run", x.run.ID, "model", x.m.ID)
	}
}

// masksAny reports text the guardrails mask before the model reads it.
func masksAny(in scInput) bool {
	for _, t := range in.passages {
		if s, _ := guard.Scan(t); s != t {
			return true
		}
	}
	s, _ := guard.Scan(in.other)
	return s != in.other
}
