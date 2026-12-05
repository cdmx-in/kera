package evals

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestValidateSetIsADryRun(t *testing.T) {
	g := newRig(t)
	var c Check
	g.ok("POST", "/api/v1/evals/sets/validate", setJSON, &c)
	if !c.OK || c.Name != "Sample" || c.Questions != 3 || c.Dev != 2 || c.Test != 1 || c.WithFacts != 3 || c.Unanswerable != 1 {
		t.Fatalf("%+v", c)
	}
	// held-out of 1 and a one-fact unanswerable question are worth a word each
	var msgs []string
	for _, w := range c.Warnings {
		msgs = append(msgs, w.ID+":"+w.Msg)
	}
	if got := strings.Join(msgs, "|"); !strings.Contains(got, "q3:not answerable") || !strings.Contains(got, "only 1 held-out") {
		t.Fatalf("warnings %v", msgs)
	}
	var list []SetRow
	g.ok("GET", "/api/v1/evals/sets", "", &list)
	if len(list) != 0 {
		t.Fatalf("a dry run stored %d sets", len(list))
	}
}

func TestValidateSetRefusesWhatCreateRefuses(t *testing.T) {
	g := newRig(t)
	for name, body := range map[string]string{
		"lookahead": `{"title":"x","cases":[{"q":"a","facts":[["a(?=b)"]]}]}`,
		"no cases":  `{"title":"x","cases":[]}`,
		"bad split": `{"title":"x","cases":[{"q":"a","split":"train","facts":[["a"]]}]}`,
		"not json":  `nope`,
	} {
		code, b := g.do("POST", "/api/v1/evals/sets/validate", body)
		code2, _ := g.do("POST", "/api/v1/evals/sets", body)
		if code != 400 || code2 != 400 || !strings.Contains(string(b), "bad_set") {
			t.Errorf("%s: validate %d create %d: %s", name, code, code2, b)
		}
	}
}

func TestValidateSetWarnings(t *testing.T) {
	g := newRig(t)
	g.newSet()
	var c Check
	g.ok("POST", "/api/v1/evals/sets/validate", `{"cases":[
 {"id":"a","q":"Same?","ref":"r","facts":[["x*"]],"split":"dev"},
 {"id":"b","q":"same?","ref":"","facts":[],"split":"test"},
 {"id":"c","q":"Where is it?","ref":"r","answerable":false,"facts":[["not documented"],["who would know|ask the owner"]]}],
 "probes":["sources/a.md\nsources/b.md", "It is not documented here."]}`, &c)
	var got []string
	for _, w := range c.Warnings {
		got = append(got, w.ID+":"+w.Msg)
	}
	all := strings.Join(got, "|")
	for _, want := range []string{"no name", "a:fact 1: pattern \"x*\" matches the empty", "b:no required facts", "b:no reference", "b:the same question as a"} {
		if !strings.Contains(all, want) {
			t.Errorf("missing %q in %s", want, all)
		}
	}
	// "x*" matches any probe, the abstention matches one of c's two facts, and nothing else does
	b, _ := json.Marshal(c.ProbeHits)
	if string(b) != `[{"id":"a","probe":0,"found":1,"total":1},{"id":"a","probe":1,"found":1,"total":1},{"id":"c","probe":1,"found":1,"total":2}]` {
		t.Fatalf("probe hits %s", b)
	}
	// an existing name is called out
	g.ok("POST", "/api/v1/evals/sets/validate", setJSON, &c)
	if !strings.Contains(c.Warnings[0].Msg, "already exists") {
		t.Fatalf("%+v", c.Warnings)
	}
}

func TestSetDownloadIsAQuestionFile(t *testing.T) {
	g := newRig(t)
	set := g.newSet()
	_, file := g.do("GET", "/api/v1/evals/sets/"+set.ID, "")
	var again SetRow
	g.ok("PUT", "/api/v1/evals/sets/"+set.ID+"?name=Sample", string(file), &again)
	if len(again.Cases) != 3 || again.Cases[0].Facts[0][0] != "alpha" || again.System != "Be brief." {
		t.Fatalf("%+v", again)
	}
	var c Check
	g.ok("POST", "/api/v1/evals/sets/validate?name=Copy", string(file), &c)
	if !c.OK || c.Name != "Copy" {
		t.Fatalf("%+v", c)
	}
}

func TestListRunsFilters(t *testing.T) {
	g := newRig(t)
	set := g.newSet()
	var a, b RunRow
	g.ok("POST", "/api/v1/evals/runs", `{"set_id":"`+set.ID+`","model_id":"m1"}`, &a)
	g.waitRun(a.ID, "done")
	g.ok("POST", "/api/v1/evals/runs", `{"set_id":"`+set.ID+`","model_id":"m2"}`, &b)
	g.waitRun(b.ID, "done")
	count := func(q string) int {
		var rs []RunRow
		g.ok("GET", "/api/v1/evals/runs"+q, "", &rs)
		return len(rs)
	}
	for q, want := range map[string]int{"": 2, "?model_id=m2": 1, "?model_id=zz": 0, "?set_id=" + set.ID + "&status=done": 2, "?status=failed": 0, "?source=import": 0, "?source=live": 2} {
		if got := count(q); got != want {
			t.Errorf("%q: %d runs, want %d", q, got, want)
		}
	}
}
