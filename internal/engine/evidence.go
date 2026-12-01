package engine

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"sync"
)

// Evidence is text the model had to answer from: a numbered passage put into the prompt, or a tool result as the
// model read it. An outlet hook whose config has "evidence": true receives the list, so it can check the answer
// against it. Nothing is collected for a run no such hook applies to.
type Evidence struct {
	Cite int    `json:"cite,omitempty"` // the passage's citation number [n]; 0 for a tool result
	Name string `json:"name"`           // the file of a passage, or the tool
	Text string `json:"text"`
}

// maxEvidenceBytes bounds the evidence of one run, which is held in memory and in the checkpoint.
// ponytail: later text is left out and the list is marked incomplete; raise it if long tool runs reach it.
const maxEvidenceBytes = 1 << 20

// evidenceLog is a run's evidence. nil means it is not being collected.
type evidenceLog struct {
	mu         sync.Mutex
	Items      []Evidence `json:"items,omitempty"`
	Incomplete bool       `json:"incomplete,omitempty"`
	// Builtin: the built-in source check reads the log too. Notes is text only it reads (the conversation, the
	// instructions, headings); it is never sent to a hook. NotesFull: it stopped growing, so it is not all of it.
	Builtin   bool     `json:"builtin,omitempty"`
	Notes     []string `json:"notes,omitempty"`
	NotesFull bool     `json:"notes_full,omitempty"`
	notesLen  int
}

// note adds text for the built-in source check, if it reads the log.
func (l *evidenceLog) note(text string) {
	if l == nil || !l.Builtin || text == "" {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.notesLen == 0 { // a log read back from a checkpoint
		for _, n := range l.Notes {
			l.notesLen += len(n)
		}
	}
	if l.NotesFull || l.notesLen+len(text) > maxCheckBytes {
		l.NotesFull = true
		return
	}
	l.Notes = append(l.Notes, text)
	l.notesLen += len(text)
}

// notes is the text added by note, and whether it is all of it.
func (l *evidenceLog) notes() (string, bool) {
	if l == nil {
		return "", false
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return strings.Join(l.Notes, "\n"), !l.NotesFull
}

func (l *evidenceLog) add(ev Evidence) {
	if l == nil || ev.Text == "" {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	n := len(ev.Text)
	for _, it := range l.Items {
		n += len(it.Text)
	}
	if n > maxEvidenceBytes {
		l.Incomplete = true
		return
	}
	l.Items = append(l.Items, ev)
}

// list is a copy of the evidence, and whether it is all of it.
func (l *evidenceLog) list() ([]Evidence, bool) {
	if l == nil {
		return []Evidence{}, false
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]Evidence{}, l.Items...), !l.Incomplete
}

// clone is the copy a checkpoint stores.
func (l *evidenceLog) clone() *evidenceLog {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return &evidenceLog{Items: slices.Clone(l.Items), Incomplete: l.Incomplete, Builtin: l.Builtin, Notes: slices.Clone(l.Notes), NotesFull: l.NotesFull, notesLen: l.notesLen}
}

func (h hookServer) wantsEvidence() bool {
	var c struct {
		Evidence bool `json:"evidence"`
	}
	return json.Unmarshal(h.Config, &c) == nil && c.Evidence
}

// collectsEvidence reports an outlet hook of this run that asks for the evidence. When the hooks cannot be read, the
// error says so: nothing is collected for a hook then, and a hook that asks later is told the list is incomplete.
func (e *Engine) collectsEvidence(ctx context.Context, x *exec) (bool, error) {
	hooks, err := e.hooksFor(ctx, x, "outlet")
	return slices.ContainsFunc(hooks, hookServer.wantsEvidence), err
}
