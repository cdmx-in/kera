package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/cdmx-in/kera/internal/models"
	"github.com/cdmx-in/kera/internal/retrieval"
)

func TestSourceStatements(t *testing.T) {
	reply := "# Heading\n\nFirst sentence [1]. Second one is here [2]. It costs 4.50 EUR [1].\n- item A [1]\n- item B. More [2].\n" +
		"| a | b [3] |\n|---|---|\n```\ncode [1]\n```\nLast."
	got := sourceStatements(reply)
	want := []string{"First sentence [1].", "Second one is here [2].", "It costs 4.50 EUR [1].", "item A [1]", "item B.", "More [2].", "| a | b [3] |", "Last."}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q\nwant %q", got, want)
	}
	if n := citesOf("a [1] b [2, 3] [1]"); !reflect.DeepEqual(n, []int{1, 2, 3}) {
		t.Fatalf("cites %v", n)
	}
}

func TestNumberKeys(t *testing.T) {
	same := [][2]string{{"1,500", "1500"}, {"1.500,00", "1500.00"}, {"1,50,000", "150000"}, {"0.50", "0.5"}, {"100", "100.0"}, {"2,5", "2.5"}}
	for _, p := range same {
		a, b := numberKeys(p[0]), numberKeys(p[1])
		if !strings.Contains(strings.Join(a, "|")+"|", b[0]+"|") && !strings.Contains(strings.Join(b, "|")+"|", a[0]+"|") {
			t.Errorf("%s and %s should match: %v %v", p[0], p[1], a, b)
		}
	}
	if a := numberKeys("0.5"); strings.Contains(strings.Join(a, " "), "5 ") || a[0] == "5" {
		t.Errorf("0.5 must not be 5: %v", a)
	}
}

func checkOne(t *testing.T, reply string, passages map[int]string, other string) []scFlag {
	t.Helper()
	flags, _ := checkSources(context.Background(), reply, scInput{passages: passages, other: other})
	return flags
}

func TestCheckSources(t *testing.T) {
	p := map[int]string{
		1: "The Business plan keeps deleted projects for 90 days. The fee is 1,500 EUR. Use RATE_LIMITED for two approvers.",
		2: "The limit is 60 requests per minute from 10:00 to 15:00, 30 days a year.",
		3: "Please pay by 20 January 2027.",
		4: "Data is encrypted with AES 256.",
		5: "The budget is EUR 1\n200 per year.",
		6: "Team,25,49.50,500\nports 80,443,8080",
		7: "Stichtag 20.01.2027",
		8: "Due in May 2027, on 20 May 2027; twenty-one days; until 9 PM.",
		9: "Status PAYMENT_HOLD, file travel_policy, encoding UTF8.",
	}
	cases := []struct {
		name, reply, other string
		want               []string // the missing values, in order; nil = no flag
	}{
		{"supported", "The Business plan keeps deleted projects for 90 days [1].", "", nil},
		{"other format", "The fee is 1.500,00 EUR [1].", "", nil},
		{"word for digit", "It needs 2 approvers [1].", "", nil},
		{"wrong number", "The Business plan keeps deleted projects for 120 days [1].", "", []string{"120"}},
		{"number of another passage", "The limit is 90 requests per minute [2].", "", []string{"90"}},
		{"number in the question", "A trip of 12 days is covered [2].", "I travel 12 days", nil},
		{"uncited statement is not compared", "The limit is 999.", "", nil},
		{"unknown citation", "The limit is 999 [77].", "", nil},
		{"calculation", "Total: 60 + 90 = 150 [1].", "", nil},
		{"a number that is part of an identifier in the source", "Encrypted with AES 256 [4].", "", nil},
		{"a number broken over two lines", "The budget is EUR 1,200 [5].", "", nil},
		{"month as a number", "Due by 2027-01-20 [3].", "", nil},
		{"afternoon hour", "The limit applies until 3:00 pm [2].", "", nil},
		{"a value worked out in the reply", "12 × 30 = 360 [1]\n\nSo it costs 360 EUR [1].", "", nil},
		{"wrong code", "The call fails with RATE_BLOCKED [1].", "", []string{"RATE_BLOCKED"}},
		{"code in the source", "The call fails with `RATE_LIMITED` [1].", "", nil},
		{"citation in two passages", "The limit is 60 and the fee 1,500 EUR [1][2].", "", nil},
		{"list item", "- the fee is 2,000 EUR [1]", "", []string{"2,000"}},
		{"same value in a citation list", "Between 10:00 and 15:00 the limit is 60 [2].", "", nil},
		{"code fence", "```\n999 [1]\n```", "", nil},
		{"table without spaces", "The Team plan has 25 seats and costs 49.50 EUR [6].", "", nil},
		{"list without spaces", "Open the ports 80, 443 and 8080 [6].", "", nil},
		{"dotted date written out", "The date is 20. Januar 2027 [7].", "", nil},
		{"dotted date in the reply", "Due 20.01.2027 [3].", "", nil},
		{"month of May", "Due 2027-05-20 [8].", "", nil},
		{"compound number word", "Twenty-one days, or 21 days [8].", "", nil},
		{"no-break space before am or pm", "From 9\u00a0pm [8].", "", nil},
		{"code in a joined token", "Set Status:PAYMENT_HOLD or travel_policy.pdf [9].", "", nil},
		{"code without the hyphen", "Encoded in UTF-8 [9].", "", nil},
		{"setting is not arithmetic", "Use timeout=999 [9].", "", []string{"999"}},
		{"wrong code in a joined token", "Set Status:PAYMENT_BLOCK [9].", "", []string{"Status:PAYMENT_BLOCK"}},
		{"fence in a list item", "- ```bash\n  999 [1]\n  ```\nThe fee is 999 EUR [1].", "", []string{"999"}},
		{"fence of four", "````\n999 [1]\n```\n999 [1]\n````\nFee 999 [1].", "", []string{"999"}},
		{"inline code line is not a fence", "```x```\nThe fee is 999 EUR [1].", "", []string{"999"}},
		{"code of another passage", "The code is RATE_LIMITED [2].", "", []string{"RATE_LIMITED"}},
		{"hyphen or space in a code", "Encrypted with AES-256 [4].", "", nil},
		{"unit and hyphen forms of a number", "A 90-day plan, 1,500EUR/unit, 10:00am-3:00pm, 20-Jan-2027 [1][2][3].", "", nil},
		{"link target and bare URL are not compared", "See [the guide](https://example.com/2024/05/guide) and https://example.com/2023/08 [1].", "", nil},
		{"a word for a round number", "It takes thirty days [2].", "", nil},
		{"month abbreviation", "Due 20 Jan 2027 and 2027-01-20 [3].", "", nil},
		{"less than is not arithmetic", "The fee is <= 2,000 EUR [1].", "", []string{"2,000"}},
		{"equals shows arithmetic", "Total 12 + 30 = 42 [1].", "", nil},
	}
	for _, c := range cases {
		flags := checkOne(t, c.reply, p, c.other)
		var got []string
		for _, f := range flags {
			got = append(got, f.Missing...)
		}
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: missing %q, want %q", c.name, got, c.want)
		}
	}
}

func TestSourceNotice(t *testing.T) {
	if sourceNotice(nil) != nil {
		t.Fatal("no flags, no notice")
	}
	f := scFlag{Statement: "The fee is **2,000 EUR** [1].", Missing: []string{"2,000"}}
	b := string(sourceNotice([]scFlag{f, f, f, f, f, f, f}))
	for _, want := range []string{`"kind":"grounding"`, "7 statements to verify", "The fee is 2,000 EUR", "and 2 more"} {
		if !strings.Contains(b, want) {
			t.Errorf("notice %s misses %q", b, want)
		}
	}
}

func TestSourceInput(t *testing.T) {
	x := &exec{evidence: &evidenceLog{}}
	x.evidence.note("dropped: the built-in check does not read this log")
	if len(x.evidence.Notes) != 0 {
		t.Fatal("notes are only for a run the built-in check applies to")
	}
	x.evidence = &evidenceLog{Builtin: true}
	if _, ok := x.sourceInput(); ok {
		t.Fatal("nothing collected")
	}
	x.evidence.add(Evidence{Cite: 1, Name: "a.md", Text: "first"})
	x.evidence.add(Evidence{Name: "query_knowledge_files", Text: `[{"source":2,"file":"b.md","section":"4.2 Refunds","page":37,"text":"second"},{"source":1,"file":"a.md","text":"first again"}]`})
	x.evidence.add(Evidence{Name: "lookup", Text: `{"total": 42}`})
	x.evidence.note("you are helpful")
	in, ok := x.sourceInput()
	if !ok || !strings.Contains(in.passages[1], "first again") || !strings.Contains(in.passages[2], "second") ||
		!strings.Contains(in.other, "42") || !strings.Contains(in.other, "helpful") || strings.Contains(in.other, "second") ||
		!strings.Contains(in.passages[2], "4.2") || !strings.Contains(in.passages[2], "37") {
		t.Fatalf("%+v %v", in, ok)
	}
	x.evidence.note(strings.Repeat("x", maxCheckBytes)) // too much: the rest of the run is not known, so nothing is checked
	if _, ok := x.sourceInput(); ok {
		t.Fatal("notes that stopped must not be checked")
	}
	if _, complete := x.evidence.list(); !complete {
		t.Fatal("notes must not make the evidence incomplete for a hook")
	}
	x.evidence = &evidenceLog{Builtin: true}
	x.evidence.add(Evidence{Cite: 1, Name: "a.md", Text: "first"})
	x.evidence.Incomplete = true
	if _, ok := x.sourceInput(); ok {
		t.Fatal("incomplete evidence must not be checked")
	}
	x.evidence.Incomplete = false
	x.evidence.add(Evidence{Name: "big", Text: strings.Repeat("y", maxCheckBytes)})
	if _, ok := x.sourceInput(); ok {
		t.Fatal("more text than the check reads")
	}
}

// The check runs when a run ends, adds its note after the text, and leaves the text alone.
func TestSourceCheckRun(t *testing.T) {
	h := newHarness(t)
	retrieval.Register(fakeRetriever{})
	defer retrieval.Register(nil)
	ctx := context.Background()
	if _, err := h.pool.Exec(ctx, `INSERT INTO model (id, base_model_id, knowledge, features) VALUES ('kb', 'm1', '[{"name":"Policies","mode":"full"}]', '{"source_check": true}'),
		('default', 'm1', '[{"name":"Policies","mode":"full"}]', '{}'), ('plain', 'm1', '[]', '{"source_check": true}')`); err != nil {
		t.Fatal(err)
	}
	ask := func(model, q string) (*Run, []event) {
		run, err := h.e.Start(ctx, h.u, &Request{Model: model, Messages: []WireMessage{{Role: "user", Content: json.RawMessage(strconv.Quote(q))}}})
		if err != nil {
			t.Fatal(err)
		}
		return run, wait(t, run)
	}
	note := func(run *Run) string {
		run.mu.Lock()
		defer run.mu.Unlock()
		for _, p := range run.state.Parts {
			if p.Type == "block" {
				return string(p.Block)
			}
		}
		return ""
	}

	run, evs := ask("kb", "wrong fee")
	if got := note(run); !strings.Contains(got, `"kind":"grounding"`) || !strings.Contains(got, "4,711") {
		t.Fatalf("note %q", got)
	}
	if run.stateText() != "The fee is 4,711 EUR [1]." {
		t.Fatalf("the text changed: %q", run.stateText())
	}
	if evs[len(evs)-1].Type != "done" {
		t.Fatalf("last event %+v", evs[len(evs)-1])
	}
	// supported: the passage has no number at all, so a reply without one gets no note
	if run, _ := ask("kb", "hi"); note(run) != "" {
		t.Fatalf("unexpected note %q", note(run))
	}
	// an assistant nobody switched it on for: no note, and nothing is kept for one
	if run, _ := ask("default", "wrong fee"); note(run) != "" {
		t.Fatalf("on without being switched on: %q", note(run))
	}
	// no knowledge, no note
	if run, _ := ask("plain", "wrong fee"); note(run) != "" {
		t.Fatalf("plain model: note %q", note(run))
	}
	// off for one model, then off globally
	if _, err := h.pool.Exec(ctx, `UPDATE model SET features = '{"source_check": false}' WHERE id = 'kb'`); err != nil {
		t.Fatal(err)
	}
	if run, _ := ask("kb", "wrong fee"); note(run) != "" {
		t.Fatalf("switched off for the model: %q", note(run))
	}
	if _, err := h.pool.Exec(ctx, `UPDATE model SET features = '{"source_check": true}' WHERE id = 'kb'`); err != nil {
		t.Fatal(err)
	}
	if err := h.e.Settings.Set(ctx, "chat.source_check", false, false); err != nil {
		t.Fatal(err)
	}
	if run, _ := ask("kb", "wrong fee"); note(run) != "" {
		t.Fatalf("switched off: %q", note(run))
	}
	if err := h.e.Settings.Set(ctx, "chat.source_check", true, false); err != nil {
		t.Fatal(err)
	}
	// a hook that asks for the evidence makes its own check: no second note
	log := newOutletLog(t)
	log.add(t, h.pool, "asks", `{"evidence": true}`)
	log.reply = `{}`
	if run, _ := ask("kb", "wrong fee"); note(run) != "" {
		t.Fatalf("a hook handles the run, but a note was added: %q", note(run))
	}
}

// A model whose input is redacted read other text than the one stored, and a note must not show what was removed.
func TestSourceCheckMasksInput(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()
	for _, c := range []struct {
		pii, over string
		local     bool
		want      bool
	}{{"log", "", false, false}, {"redact", "", false, true}, {"redact", "", true, false}, {"redact", "off", false, false}} {
		if err := h.e.Settings.Set(ctx, "guardrails.pii", c.pii, false); err != nil {
			t.Fatal(err)
		}
		m := &models.Resolved{ID: "m", Local: c.local, Features: map[string]any{}}
		if c.over != "" {
			m.Features["guardrails"] = map[string]any{"pii": c.over}
		}
		if got := h.e.Models.MasksInput(m); got != c.want {
			t.Errorf("%+v: %v", c, got)
		}
	}
	if !masksAny(scInput{passages: map[int]string{1: "call 4111 1111 1111 1111"}}) || masksAny(scInput{passages: map[int]string{1: "the fee is 12 EUR"}, other: "hello"}) {
		t.Error("masksAny")
	}
}

// Many values, long texts and a huge reply stay cheap: no more than a fraction of a second.
func TestSourceCheckBounds(t *testing.T) {
	var big strings.Builder
	for i := 0; big.Len() < maxCheckBytes-1; i++ {
		fmt.Fprintf(&big, "Item %d costs %d,500 EUR as of 2027-01-%02d. ", i, i, i%28+1)
	}
	in := scInput{passages: map[int]string{1: big.String()[:maxCheckBytes/2]}, other: big.String()[maxCheckBytes/2:]}
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	if _, checked := checkSources(gone, "The fee is 999 [1].", in); checked != 0 {
		t.Error("a run that is being stopped must not be checked")
	}
	for name, reply := range map[string]string{
		"values":  strings.Repeat("Item a costs 99,999 EUR and X_1_Y 88,888 EUR [1]. ", 400),
		"unicode": strings.Repeat("the limit is １２３ ", 200) + "[1].",
	} {
		started := time.Now()
		checkSources(context.Background(), reply, in)
		if d := time.Since(started); d > 30*time.Second { // generous: the race detector slows it by ten
			t.Errorf("%s took %s", name, d)
		}
	}
}

// The review's cases: a part of an amount, a changed year and a changed end of a name are not what the source says.
func TestCheckSourcesNotLenient(t *testing.T) {
	for _, c := range []struct{ source, reply, said string }{
		{"The fee is 1,500 EUR.", "The fee is 500 EUR [1].", ""},
		{"Limit 12,000 EUR.", "Limit 12 EUR [1].", ""},
		{"Die Gebühr beträgt 0,5 %.", "The fee is 5 % [1].", ""},
		{"Fine EUR 20,000,000 or 4%.", "Fine EUR 4,000,000 [1].", ""},
		{"12,000.00 EUR, plus 500 setup", "Total 12,500.00 EUR [1].", ""},
		{"Due 20.01.2027.", "Due 20.01.2028 [1].", "is it 2028?"},
		{"Key INV_2024.0042", "Key INV_2024.0099 [1].", ""},
		{"Queue jobs_eu.primary", "Queue jobs_eu.secondary [1].", ""},
		{"Path app_config/prod", "Path app_config/staging [1].", ""},
		{"The setting is timeout.", "Set timeout = 999 [1].", ""},
		{"Plain amounts, 1,500 EUR, in prose.", "It is 500 EUR [1].", ""},
	} {
		if f := checkOne(t, c.reply, map[int]string{1: c.source}, c.said); len(f) == 0 {
			t.Errorf("%q against %q was accepted", c.reply, c.source)
		}
	}
	for _, c := range []struct{ source, reply string }{
		{"Starter,5,12,100", "The Starter plan has 5 seats and 100 GB [1]."},
		{"Team Plus,25,49.50,500", "Team Plus has 25 seats at 49.50 EUR [1]."},
		{"5,12,100\nname,a,b", "Row: 12 [1]."},
		{"The sum is 60+90=150 EUR.", "60+90=150 [1]."},
		{"State PAYMENT_HOLD", "A PAYMENT_HOLD-related case [1]."},
	} {
		if f := checkOne(t, c.reply, map[int]string{1: c.source}, ""); len(f) != 0 {
			t.Errorf("%q against %q was flagged: %v", c.reply, c.source, f[0].Missing)
		}
	}
}

// One statement with a very long joined code, against long text full of near matches, must stop on time.
func TestSourceCheckCodeChainBounded(t *testing.T) {
	reply := "See " + strings.Repeat("a_b.", 16000) + "a_b [1]."
	started := time.Now()
	checkSources(context.Background(), reply, scInput{passages: map[int]string{1: "x"}, other: strings.Repeat("a_bx", 120000) + " a_b"})
	if d := time.Since(started); d > 8*time.Second { // generous for the race detector; it took 18 s without the bounds
		t.Errorf("took %s", d)
	}
}

// When the time is up there is no note.
func TestSourceCheckOutOfTime(t *testing.T) {
	was := maxCheckTime
	maxCheckTime = 0
	defer func() { maxCheckTime = was }()
	if f := checkOne(t, "The fee is 999 EUR [1].", map[int]string{1: "no number"}, ""); len(f) != 0 {
		t.Fatalf("%v", f)
	}
}

// A checkpoint keeps what the check reads, and the cap on it holds after a resume.
func TestSourceCheckNotesInCheckpoint(t *testing.T) {
	l := &evidenceLog{Builtin: true}
	l.note("the instructions")
	l.note(strings.Repeat("x", maxCheckBytes-100))
	b, err := json.Marshal(l.clone())
	if err != nil {
		t.Fatal(err)
	}
	var got evidenceLog
	if err := json.Unmarshal(b, &got); err != nil || !got.Builtin || len(got.Notes) != 2 || got.Notes[0] != "the instructions" || got.NotesFull {
		t.Fatalf("%v %d", err, len(got.Notes))
	}
	got.note(strings.Repeat("y", 200))
	if _, all := got.notes(); all || len(got.Notes) != 2 {
		t.Fatalf("the cap was lost: %d notes, all %v", len(got.Notes), all)
	}
}
