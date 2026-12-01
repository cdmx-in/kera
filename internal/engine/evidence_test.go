package engine

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cdmx-in/kera/internal/retrieval"
)

// outletLog is a hook server that keeps the outlet envelopes it gets, by hook id, and answers with reply.
type outletLog struct {
	url   string
	mu    sync.Mutex
	got   map[string]map[string]json.RawMessage
	reply string
}

func newOutletLog(t *testing.T) *outletLog {
	l := &outletLog{got: map[string]map[string]json.RawMessage{}, reply: `{}`}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var env map[string]json.RawMessage
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &env)
		var hook struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(env["hook"], &hook)
		l.mu.Lock()
		defer l.mu.Unlock()
		l.got[hook.ID] = env
		_, _ = io.WriteString(w, l.reply)
	}))
	t.Cleanup(srv.Close)
	l.url = srv.URL
	return l
}

func (l *outletLog) add(t *testing.T, pool *pgxpool.Pool, id, config string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `INSERT INTO hook_server (id, url, events, scope, config)
		VALUES ($1, $2, '{outlet}', 'global', $3)`, id, l.url, config); err != nil {
		t.Fatal(err)
	}
}

func (l *outletLog) evidence(t *testing.T, id string) (items []Evidence, complete bool) {
	t.Helper()
	l.mu.Lock()
	defer l.mu.Unlock()
	env := l.got[id]
	if env == nil {
		t.Fatalf("hook %s got no outlet call", id)
	}
	if err := json.Unmarshal(env["evidence"], &items); err != nil {
		t.Fatalf("hook %s evidence %s: %v", id, env["evidence"], err)
	}
	_ = json.Unmarshal(env["evidence_complete"], &complete)
	return items, complete
}

func TestOutletHookEvidence(t *testing.T) {
	h := newHarness(t)
	retrieval.Register(fakeRetriever{})
	defer retrieval.Register(nil)
	if _, err := h.pool.Exec(context.Background(), `INSERT INTO model (id, base_model_id, knowledge) VALUES ('kb', 'm1', '[{"name":"Policies","mode":"full"}]')`); err != nil {
		t.Fatal(err)
	}
	log := newOutletLog(t)
	log.add(t, h.pool, "asks", `{"evidence": true}`)
	log.add(t, h.pool, "plain", `{}`)
	log.reply = `{"events":[{"type":"block","data":{"block":{"type":"notice","kind":"grounding","text":"checked"}}}]}`

	run, err := h.e.Start(context.Background(), h.u, &Request{Model: "kb", Messages: []WireMessage{{Role: "user", Content: json.RawMessage(`"hi"`)}}})
	if err != nil {
		t.Fatal(err)
	}
	wait(t, run)

	items, complete := log.evidence(t, "asks")
	if !complete || len(items) != 1 || items[0] != (Evidence{Cite: 1, Name: "policy.md", Text: "whole policy"}) {
		t.Fatalf("evidence %+v, complete %v", items, complete)
	}
	if _, ok := log.got["plain"]["evidence"]; ok {
		t.Fatal("a hook that did not ask got the evidence")
	}
	// a block a hook answers with is part of the reply, and not of its text
	run.mu.Lock()
	defer run.mu.Unlock()
	last := run.state.Parts[len(run.state.Parts)-1]
	if last.Type != "block" || !strings.Contains(string(last.Block), `"kind":"grounding"`) || strings.Contains(run.state.Text(), "checked") {
		t.Fatalf("last part %+v, text %q", last, run.state.Text())
	}
}

// The results of the tools that ran before a restart reach the outlet hook after it.
func TestOutletHookEvidenceSurvivesResume(t *testing.T) {
	h := newDurable(t)
	b := h.peer(t)
	log := newOutletLog(t)
	log.add(t, h.pool, "asks", `{"evidence": true}`)
	h.tool.block("write_a")
	cid, run := h.task(t, h.e, "calls: write_b, write_a, write_b")
	h.tool.await(t, "write_a")
	h.crash(t, h.e, run)
	h.tool.release("write_a")
	if m := h.resumeOn(t, b, cid, run.MessageID); m.Status != "done" {
		t.Fatalf("resumed %q %q", m.Status, m.Error)
	}
	b.Wait()

	items, complete := log.evidence(t, "asks")
	var got []string
	for _, it := range items {
		got = append(got, it.Name+": "+it.Text)
	}
	// the call in doubt has only an error for a result, which is no evidence
	if want := "write_b: write_b ok #1, write_b: write_b ok #2"; !complete || strings.Join(got, ", ") != want {
		t.Fatalf("evidence %q, complete %v", got, complete)
	}
}

func TestEvidenceLog(t *testing.T) {
	var off *evidenceLog
	off.add(Evidence{Name: "a", Text: "x"})
	if items, complete := off.list(); items == nil || len(items) != 0 || complete {
		t.Fatalf("not collected: %v %v", items, complete)
	}
	l := &evidenceLog{}
	l.add(Evidence{Name: "a", Text: strings.Repeat("x", maxEvidenceBytes)})
	l.add(Evidence{Name: "b", Text: "one byte too many"})
	if items, complete := l.clone().list(); len(items) != 1 || complete {
		t.Fatalf("over the bound: %d items, complete %v", len(items), complete)
	}
}
