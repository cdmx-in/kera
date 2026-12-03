package improver

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"

	"github.com/cdmx-in/kera/internal/cowork"
)

func (g *rig) coworkTarget() string {
	g.t.Helper()
	var out struct{ ID string }
	g.ok("POST", "/api/v1/improver/targets", `{"kind":"cowork","set_id":"set1","run_model":"helper"}`, &out)
	g.settings(out.ID, func(st *Settings) { st.JudgeModel, st.ImproverModel = "judge", "improver" })
	return out.ID
}

// answers are the calls that answered a question.
func (f *fake) answers() []call {
	var out []call
	for _, c := range f.sent() {
		if !isImprover(c) && c.Model != "judge" {
			out = append(out, c)
		}
	}
	return out
}

// A Cowork evaluation is a task's test run: the task instructions are in the prompt, a tool that writes is not run,
// and no chat, message, file or memory is left behind.
func TestCoworkEvaluationStoresNothing(t *testing.T) {
	g := newRig(t)
	ran := &sync.Map{}
	g.withApp(provider{ran: ran}) // not read-only: refused for an assistant target, left out here
	g.sql(`INSERT INTO config (key, value) VALUES ('tools.spill_chars', '10'), ('chat.memory.enable', 'true')`)
	g.sql(`UPDATE "user" SET settings = '{"ui":{"memory":true}}' WHERE id = 'u1'`)
	g.fake.answer = func(c call) (string, string) {
		if c.ToolResult == "" {
			return "", "app_tool"
		}
		return "RIGHT fact " + factRe.FindString(c.User), ""
	}
	before := g.count(traces)
	round := g.wait(g.start(g.coworkTarget()).ID, "awaiting_version", "failed")
	if round.Status != "awaiting_version" {
		t.Fatalf("%+v", round)
	}
	if _, r := g.verdict(round.ID); r.Status == "failed" {
		t.Fatalf("%+v", r)
	}
	if _, ok := ran.Load("ran"); ok {
		t.Fatal("a tool that writes ran")
	}
	if got := g.count(traces); got != before {
		t.Fatalf("evaluating left %d rows behind", got-before)
	}
	first, _, _ := strings.Cut(cowork.DefaultPrompt, "\n")
	current, candidate := 0, 0
	for _, c := range g.fake.answers() {
		if !strings.Contains(c.System, "You help.") || !strings.Contains(c.System, "test run") {
			t.Fatalf("not a task's test run: %q", c.System)
		}
		for _, name := range c.Tools {
			if name == "app_tool" || strings.Contains(name, "memor") {
				t.Fatalf("offered %s", name)
			}
		}
		if strings.Contains(c.System, first) {
			current++
		}
		if strings.Contains(c.System, "You help. BETTER") {
			candidate++
		}
	}
	if current == 0 || candidate == 0 || current+candidate != len(g.fake.answers()) {
		t.Fatalf("current %d, candidate %d of %d", current, candidate, len(g.fake.answers()))
	}
}

func TestCoworkPromptKeptAndWritten(t *testing.T) {
	g := newRig(t)
	ctx := context.Background()
	if got := cowork.Prompt(ctx, g.st); got != cowork.DefaultPrompt { // and now it is cached
		t.Fatal(got)
	}
	id := g.coworkTarget()
	var list []TargetRow
	g.ok("GET", "/api/v1/improver/targets", "", &list)
	page := g.page(id)
	if len(list) != 1 || list[0].Name != coworkName || page.Name != coworkName || currentVersion(page).Instructions != cowork.DefaultPrompt || currentVersion(page).Model != "" {
		t.Fatalf("%+v %+v", list, page)
	}
	// only the instructions can change
	n := 0
	g.fake.improve = func(system, user string) string {
		if strings.Contains(system, "<recipe>") {
			return "<recipe>r2</recipe>"
		}
		if n++; n == 1 {
			return "<model>base</model><instructions>You help. BETTER</instructions>"
		}
		if n == 2 {
			return "<effort>high</effort><instructions>You help. BETTER</instructions>"
		}
		if !strings.Contains(user, "Only the instructions can change") || strings.Contains(user, "Models allowed") {
			t.Error("the improver is not told what it can change")
		}
		return "<model></model><effort></effort><instructions>Work well. BETTER</instructions>"
	}
	round := g.wait(g.start(id).ID, "awaiting_version", "failed")
	if got := g.count(`SELECT count(*) FROM improver_version WHERE status = 'refused'`); got != 2 {
		t.Fatalf("%d refused", got)
	}
	v, r := g.verdict(round.ID)
	if v.Status != "kept" || !v.Applied {
		t.Fatalf("%+v %+v", v, r)
	}
	if got := cowork.Prompt(ctx, g.st); got != "Work well. BETTER" {
		t.Fatal(got)
	}
	if n := g.count(`SELECT count(*) FROM audit_event WHERE action = 'settings.update' AND actor_id = 'u1'`); n != 1 {
		t.Fatalf("%d audit events", n)
	}
	if n := g.count(`SELECT count(*) FROM model WHERE system_prompt <> 'You help.' AND id = 'helper'`); n != 0 {
		t.Fatal("the run assistant changed")
	}
}

func TestCoworkPromptNotWrittenWhenManagedOrChanged(t *testing.T) {
	for name, c := range map[string]struct {
		setup, during, status string
	}{
		"managed by the config file": {`INSERT INTO config (key, value, managed) VALUES ('cowork.prompt', '"From the file."', true)`, "", "kept"},
		"changed during the round":   {"", `INSERT INTO config (key, value) VALUES ('cowork.prompt', '"By a person."')`, "rolled_back"},
		"edited during the round": {`INSERT INTO config (key, value) VALUES ('cowork.prompt', '"First."')`,
			`UPDATE config SET value = '"By a person."' WHERE key = 'cowork.prompt'`, "rolled_back"},
	} {
		g := newRig(t)
		if c.setup != "" {
			g.sql(c.setup)
		}
		id := g.coworkTarget()
		round := g.wait(g.start(id).ID, "awaiting_version", "failed")
		if c.during != "" {
			g.sql(c.during)
		}
		stored := func() (s string) {
			_ = g.pool.QueryRow(context.Background(), `SELECT value::text FROM config WHERE key = 'cowork.prompt'`).Scan(&s)
			return s
		}
		before := stored()
		v, _ := g.verdict(round.ID)
		if v.Status != c.status || v.Applied || stored() != before {
			t.Fatalf("%s: %+v %+v, %s", name, v, v.Verdict, stored())
		}
	}
}

func TestCoworkTargetNeedsARunModel(t *testing.T) {
	g := newRig(t)
	for _, body := range []string{
		`{"kind":"cowork","set_id":"set1"}`,
		`{"kind":"cowork","ref":"helper","set_id":"set1","run_model":"helper"}`,
		`{"kind":"cowork","set_id":"set1","run_model":"nope"}`,
		`{"kind":"pipeline","set_id":"set1"}`,
	} {
		if code, b := g.do("POST", "/api/v1/improver/targets", body); code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", body, code, b)
		}
	}
	g.coworkTarget()
	if code, _ := g.do("POST", "/api/v1/improver/targets", `{"kind":"cowork","set_id":"set1","run_model":"base"}`); code != http.StatusConflict {
		t.Errorf("a second Cowork target: %d", code)
	}
}
