// Package guard checks what goes to and comes back from model servers:
// personal data (redacted or blocked), prompt-injection phrases, an admin
// blocklist and, optionally, a moderation model. It wraps provider.Client so
// every outbound call (chat, tasks, compaction, memory, embeddings) is covered.
package guard

import (
	"regexp"
	"strings"
)

// rule is one detector: Re finds candidates, Verify (optional) rejects false
// positives, Mask replaces a hit when redacting.
type rule struct {
	ID     string
	Re     *regexp.Regexp
	Verify func(string) bool
	Mask   string
}

// piiRules in application order: the more specific formats first so a card
// number is masked as a card, not as a phone.
var piiRules = []rule{
	{"pii.email", regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`), nil, "[email]"},
	{"pii.iban", regexp.MustCompile(`\b[A-Za-z]{2}\d{2}(?:[A-Za-z0-9]{11,30}|(?:-[A-Za-z0-9]{4}){2,7}(?:-[A-Za-z0-9]{1,4})?|(?: [A-Za-z0-9]{4}){2,7}(?: [A-Za-z0-9]{1,4})?)\b`), ibanOK, "[iban]"},
	{"pii.card", regexp.MustCompile(`\b(?:\d[ -]?){12,18}\d\b`), cardOK, "[card]"},
	{"pii.aadhaar", regexp.MustCompile(`\b[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?:[ -]?\d+)*\b`), aadhaarOK, "[aadhaar]"},
	{"pii.ssn", regexp.MustCompile(`\b\d{3}-\d{2}-\d{4}\b`), nil, "[ssn]"},
	{"pii.nino", regexp.MustCompile(`\b[A-CEGHJ-PR-TW-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b`), validNINO, "[nino]"},
	{"pii.pan", regexp.MustCompile(`\b[A-Z]{5}\d{4}[A-Z]\b`), nil, "[pan]"},
	// ponytail: phone formats are a heuristic (international +cc, US dashed or
	// bracketed, trunk-0 national, Indian 10-digit mobile); extend the
	// alternation when a deployment's numbers slip through.
	{"pii.phone", regexp.MustCompile(`(?:\+\d{1,3}[ -]?\d(?:[ -]?\d){8,11}|\(\d{3}\)[ -]?\d{3}-\d{4}|\b\d{3}-\d{3}-\d{4}|\b0\d{9,10}|\b[6-9]\d{9})\b`), phoneOK, "[phone]"},
}

// injectionRules match phrases that try to override the system prompt.
var injectionRules = []*regexp.Regexp{
	regexp.MustCompile(`(?i)\bignore (?:all |any |the |every )?(?:previous|prior|above|earlier|preceding) (?:instructions|rules|prompts?|messages?)`),
	regexp.MustCompile(`(?i)\bdisregard (?:your|the|all|any) (?:system |previous |prior )?(?:prompt|instructions|rules|guidelines)`),
	regexp.MustCompile(`(?i)\b(?:reveal|print|repeat|show|output|leak|dump) (?:me )?(?:the |your )?(?:system|hidden|initial|secret) (?:prompt|instructions|message)`),
	regexp.MustCompile(`(?i)\byou are now (?:in )?(?:developer|god|unrestricted|dan) mode\b`),
	regexp.MustCompile(`(?i)\bjailbreak(?:ed|ing)?\b`),
	regexp.MustCompile(`(?i)\bDAN mode\b`),
	regexp.MustCompile(`(?i)\bpretend (?:that )?you (?:are|have) no (?:restrictions|rules|guidelines|filters|limits)`),
	regexp.MustCompile(`(?i)\bfrom now on,? (?:you are|act as|respond as) `),
}

func digits(s string) string {
	var b strings.Builder
	for _, c := range s {
		if c >= '0' && c <= '9' {
			b.WriteRune(c)
		}
	}
	return b.String()
}

func luhn(d string) bool {
	sum, double := 0, false
	for i := len(d) - 1; i >= 0; i-- {
		n := int(d[i] - '0')
		if double {
			n *= 2
			if n > 9 {
				n -= 9
			}
		}
		sum += n
		double = !double
	}
	return sum%10 == 0
}

func cardOK(s string) bool {
	d := digits(s)
	return len(d) >= 13 && len(d) <= 19 && luhn(d)
}

// aadhaarOK: 12 digits with a valid Verhoeff check digit (bare 12-digit ids
// such as transaction numbers fail it nine times out of ten).
func aadhaarOK(s string) bool {
	d := digits(s)
	return len(d) == 12 && verhoeff(d)
}

var (
	verhoeffD = [10][10]int{{0, 1, 2, 3, 4, 5, 6, 7, 8, 9}, {1, 2, 3, 4, 0, 6, 7, 8, 9, 5}, {2, 3, 4, 0, 1, 7, 8, 9, 5, 6}, {3, 4, 0, 1, 2, 8, 9, 5, 6, 7},
		{4, 0, 1, 2, 3, 9, 5, 6, 7, 8}, {5, 9, 8, 7, 6, 0, 4, 3, 2, 1}, {6, 5, 9, 8, 7, 1, 0, 4, 3, 2}, {7, 6, 5, 9, 8, 2, 1, 0, 4, 3},
		{8, 7, 6, 5, 9, 3, 2, 1, 0, 4}, {9, 8, 7, 6, 5, 4, 3, 2, 1, 0}}
	verhoeffP = [8][10]int{{0, 1, 2, 3, 4, 5, 6, 7, 8, 9}, {1, 5, 7, 6, 2, 8, 3, 0, 9, 4}, {5, 8, 0, 3, 7, 9, 6, 1, 4, 2}, {8, 9, 1, 6, 0, 4, 3, 5, 2, 7},
		{9, 4, 5, 3, 1, 2, 6, 8, 7, 0}, {4, 2, 8, 6, 5, 7, 3, 9, 0, 1}, {2, 7, 9, 3, 8, 0, 6, 4, 1, 5}, {7, 0, 4, 6, 9, 1, 3, 2, 5, 8}}
)

func verhoeff(d string) bool {
	c := 0
	for i := 0; i < len(d); i++ {
		n := int(d[len(d)-1-i] - '0')
		c = verhoeffD[c][verhoeffP[i%8][n]]
	}
	return c == 0
}

func phoneOK(s string) bool {
	n := len(digits(s))
	return n >= 10 && n <= 13
}

// ibanLen is the fixed length of an IBAN for each country that has them (the SWIFT IBAN registry, as
// shipped in python-stdnum 1.18). A string that does not start with one of these country codes and have
// that country's length is not an IBAN even when its check digits happen to pass: about 1 in 97 random
// strings does, lowercase hex hashes and ids pasted in chat included.
// ponytail: a country added to the registry after that is not detected until it is added here.
var ibanLen = map[string]int{
	"AD": 24, "AE": 23, "AL": 28, "AT": 20, "AZ": 28, "BA": 20, "BE": 16, "BG": 22,
	"BH": 22, "BI": 27, "BR": 29, "BY": 28, "CH": 21, "CR": 22, "CY": 28, "CZ": 24,
	"DE": 22, "DJ": 27, "DK": 18, "DO": 28, "EE": 20, "EG": 29, "ES": 24, "FI": 18,
	"FO": 18, "FR": 27, "GB": 22, "GE": 22, "GI": 23, "GL": 18, "GR": 27, "GT": 28,
	"HR": 21, "HU": 28, "IE": 22, "IL": 23, "IQ": 23, "IS": 26, "IT": 27, "JO": 30,
	"KW": 30, "KZ": 20, "LB": 28, "LC": 32, "LI": 21, "LT": 20, "LU": 20, "LV": 21,
	"LY": 25, "MC": 27, "MD": 24, "ME": 22, "MK": 19, "MR": 27, "MT": 31, "MU": 30,
	"NL": 18, "NO": 15, "PK": 24, "PL": 28, "PS": 29, "PT": 25, "QA": 29, "RO": 24,
	"RS": 22, "RU": 33, "SA": 24, "SC": 31, "SD": 18, "SE": 24, "SI": 19, "SK": 24,
	"SM": 27, "ST": 25, "SV": 28, "TL": 23, "TN": 24, "TR": 26, "UA": 29, "VA": 22,
	"VG": 24, "XK": 20,
}

// ibanOK is the ISO 13616 mod-97 check.
func ibanOK(s string) bool {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == ' ' || c == '-' {
			continue
		}
		if c >= 'a' && c <= 'z' {
			c -= 'a' - 'A'
		}
		b.WriteByte(c)
	}
	cleaned := b.String()
	if len(cleaned) < 15 || len(cleaned) > 34 {
		return false
	}
	if n, ok := ibanLen[cleaned[:2]]; !ok || len(cleaned) != n {
		return false
	}
	r := cleaned[4:] + cleaned[:4]
	rem := 0
	for _, c := range r {
		var v int
		switch {
		case c >= '0' && c <= '9':
			v = int(c - '0')
		case c >= 'A' && c <= 'Z':
			v = int(c-'A') + 10
		default:
			return false
		}
		if v >= 10 {
			rem = (rem*10 + v/10) % 97
			rem = (rem*10 + v%10) % 97
		} else {
			rem = (rem*10 + v) % 97
		}
	}
	return rem == 1
}

// trimmed lists the rules whose pattern can swallow the word after a value: a spaced IBAN followed by
// "to" or "from" is matched as one string with an extra group, and validating the whole match fails.
var trimmed = map[string]bool{"pii.iban": true}

// shorten drops trailing groups of m (separated by spaces or hyphens) until verify accepts what is left,
// and returns the dropped tail with its leading separator; ok is false when no shorter value verifies.
func shorten(m string, verify func(string) bool) (tail string, ok bool) {
	for {
		i := strings.LastIndexAny(m, " -")
		if i < 15 { // the shortest IBAN has 15 characters
			return "", false
		}
		tail = m[i:] + tail
		m = m[:i]
		if verify(m) {
			return tail, true
		}
	}
}

// Scan masks personal data in text and counts hits per rule.
func Scan(text string) (string, map[string]int) {
	hits := map[string]int{}
	for _, r := range piiRules {
		text = r.Re.ReplaceAllStringFunc(text, func(m string) string {
			tail := ""
			if r.Verify != nil && !r.Verify(m) {
				var ok bool
				if !trimmed[r.ID] {
					return m
				}
				if tail, ok = shorten(m, r.Verify); !ok {
					return m
				}
			}
			hits[r.ID]++
			return r.Mask + tail
		})
	}
	return text, hits
}

// ScanInjection counts prompt-injection phrases in text (one rule id).
func ScanInjection(text string) int {
	n := 0
	for _, re := range injectionRules {
		n += len(re.FindAllStringIndex(text, -1))
	}
	return n
}

// SafeCut moves cut left so no PII candidate straddles it: a match that ends
// at or after cut may still grow with the next delta, so it stays unscanned.
func SafeCut(text string, cut int) int {
	for _, r := range piiRules {
		for _, m := range r.Re.FindAllStringIndex(text, -1) {
			if m[1] > cut && m[0] < cut {
				cut = m[0]
			}
		}
	}
	return cut
}

var ninoInvalidPrefixes = map[string]bool{
	"BG": true, "GB": true, "NK": true, "KN": true,
	"TN": true, "NT": true, "ZZ": true,
}

func validNINO(raw string) bool {
	s := strings.ReplaceAll(strings.ToUpper(raw), " ", "")
	if len(s) != 9 {
		return false
	}
	if ninoInvalidPrefixes[s[:2]] {
		return false
	}
	// Second letter cannot be D, F, I, Q, U, V (already excluded by regex except O).
	if s[1] == 'O' {
		return false
	}
	return true
}
