package evals

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/cdmx-in/kera/internal/api"
)

// The raw JSON is the command-line harness's kera-eval-raw.json: {meta, kb: rows, bare: rows}.
// Importing it stores a finished run; exporting a run writes the same shape, so the harness's own
// analysis scripts read either.

type rawJudge struct {
	Score    *float64 `json:"score"`
	Invented *bool    `json:"invented"`
	Note     string   `json:"note"`
}

type rawRow struct {
	I          *int      `json:"i"`
	ID         string    `json:"id"`
	Cat        string    `json:"cat"`
	Split      string    `json:"split"`
	Answerable *bool     `json:"answerable"`
	Rep        int       `json:"rep"`
	Q          string    `json:"q"`
	Ref        string    `json:"ref"`
	Ans        string    `json:"ans"`
	Facts      float64   `json:"facts"`
	Evidence   *float64  `json:"evidence"`
	Seconds    *float64  `json:"seconds"`
	Usage      Usage     `json:"usage"`
	Sources    any       `json:"sources"` // a count, or a list of citations
	Tools      []Tool    `json:"tools"`
	ExpTools   []string  `json:"exp_tools"`
	Judge      *rawJudge `json:"judge"`
}

type rawFile struct {
	Meta map[string]any `json:"meta"`
	KB   []rawRow       `json:"kb"`
	Bare []rawRow       `json:"bare"`
}

func sourceCount(v any) int {
	switch t := v.(type) {
	case float64:
		return int(t)
	case []any:
		return len(t)
	}
	return 0
}

func (f rawFile) title() string {
	if t, _ := f.Meta["title"].(string); strings.TrimSpace(t) != "" {
		return strings.TrimSpace(t)
	}
	return "Imported run"
}

// parseRaw reads a raw file into rows and the questions they imply. Older files lack i, rep, id,
// answerable or the whole meta block; each defaults the way the harness's own loader does.
func parseRaw(body []byte) (rawFile, []Row, []Case, error) {
	var f rawFile
	if err := json.Unmarshal(body, &f); err != nil {
		return f, nil, nil, api.Errf(http.StatusBadRequest, "bad_json", "not a raw eval file: "+err.Error())
	}
	if len(f.KB) == 0 {
		return f, nil, nil, api.Errf(http.StatusBadRequest, "bad_raw", "no answers in the kb list: expected {meta, kb: [...], bare: [...]}")
	}
	var rows []Row
	cases := map[string]Case{}
	order := map[string]int{}
	for _, side := range []struct {
		name string
		rs   []rawRow
	}{{"kb", f.KB}, {"bare", f.Bare}} {
		for k, r := range side.rs {
			i := k
			if r.I != nil {
				i = *r.I
			}
			id := r.ID
			if id == "" {
				id = fmt.Sprintf("q%02d", i+1)
			}
			answerable := r.Answerable == nil || *r.Answerable
			row := Row{CaseID: id, Idx: i, Cat: r.Cat, Split: r.Split, Answerable: answerable, Rep: r.Rep, System: side.name, Q: r.Q, Ref: r.Ref, Answer: r.Ans,
				Facts: r.Facts, Evidence: r.Evidence, Tools: r.Tools, ExpTools: r.ExpTools, Usage: r.Usage, Sources: sourceCount(r.Sources), Seconds: r.Seconds}
			if r.Judge != nil {
				if r.Judge.Score != nil {
					s := int(*r.Judge.Score + 0.5)
					row.JudgeScore = &s
				}
				row.JudgeInvented, row.JudgeNote = r.Judge.Invented, r.Judge.Note
			}
			rows = append(rows, row)
			if _, ok := cases[id]; !ok && side.name == "kb" {
				cases[id] = Case{ID: id, Cat: r.Cat, Split: r.Split, Q: r.Q, Ref: r.Ref, Answerable: answerable, Tools: r.ExpTools, Facts: [][]string{}}
				order[id] = i
			}
		}
	}
	list := make([]Case, 0, len(cases))
	for _, c := range cases {
		list = append(list, c)
	}
	sort.Slice(list, func(a, b int) bool { return order[list[a].ID] < order[list[b].ID] })
	return f, rows, list, nil
}

// importRun stores a raw file as a finished run on a matching or new set.
func (s *Service) importRun(ctx context.Context, userID string, body []byte) (RunRow, error) {
	f, rows, cases, err := parseRaw(body)
	if err != nil {
		return RunRow{}, err
	}
	name := f.title()
	var setID string
	if ex, ok := s.st.setByName(ctx, name); ok && covers(ex.Cases, cases) {
		setID = ex.ID
	} else {
		if ok {
			name += " (imported " + time.Now().Format("2006-01-02 15:04") + ")"
		}
		set := Set{Name: name, Description: "Built from an imported run: it has no required-fact patterns, so it can be viewed and compared but not run.", Cases: cases}
		if len(cases) > maxCases {
			return RunRow{}, bad("cases", fmt.Sprintf("a set takes at most %d questions", maxCases))
		}
		if setID, err = s.st.createSet(ctx, s.st.db, userID, set); err != nil {
			return RunRow{}, err
		}
	}
	reps := 1
	for _, r := range rows {
		reps = max(reps, r.Rep+1)
	}
	meta := f.Meta
	if meta == nil {
		meta = map[string]any{}
	}
	meta["imported_at"] = time.Now().UTC().Format(time.RFC3339)
	mj, _ := json.Marshal(meta)
	model, _ := meta["model"].(string)
	judge, _ := meta["judge"].(string)
	kb := 0
	for _, r := range rows {
		if r.System == "kb" {
			kb++
		}
	}
	summary, _ := json.Marshal(Summarize(rows))
	tx, err := s.st.db.Begin(ctx)
	if err != nil {
		return RunRow{}, err
	}
	defer tx.Rollback(ctx)
	id, err := s.st.createRun(ctx, tx, userID, setID, coalesce(model, "(unknown)"), min(reps, 5), judge, "import", len(rows), "done", mj)
	if err != nil {
		return RunRow{}, err
	}
	for _, r := range rows {
		if err := s.st.insertResult(ctx, tx, id, r); err != nil {
			return RunRow{}, err
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE eval_run SET done = total, summary = $2, finished_at = now(), repeats = $3 WHERE id = $1`, id, summary, min(reps, 5)); err != nil {
		return RunRow{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return RunRow{}, err
	}
	return s.st.getRun(ctx, id)
}

// covers reports whether the stored questions include every imported id with the same text.
func covers(have, want []Case) bool {
	by := map[string]string{}
	for _, c := range have {
		by[c.ID] = c.Q
	}
	for _, c := range want {
		if q, ok := by[c.ID]; !ok || q != c.Q {
			return false
		}
	}
	return true
}

// exportRow is one answer in the raw shape.
type exportRow struct {
	I          int       `json:"i"`
	ID         string    `json:"id"`
	Cat        string    `json:"cat,omitempty"`
	Split      string    `json:"split,omitempty"`
	Answerable bool      `json:"answerable"`
	Rep        int       `json:"rep"`
	Q          string    `json:"q"`
	Ref        string    `json:"ref"`
	Ans        string    `json:"ans"`
	Facts      float64   `json:"facts"`
	Evidence   *float64  `json:"evidence"`
	Seconds    *float64  `json:"seconds"`
	Usage      Usage     `json:"usage"`
	Sources    int       `json:"sources"`
	Tools      []Tool    `json:"tools"`
	ExpTools   []string  `json:"exp_tools,omitempty"`
	Judge      rawJudge2 `json:"judge"`
	Error      string    `json:"error,omitempty"`
}

type rawJudge2 struct {
	Score    *int   `json:"score"`
	Invented *bool  `json:"invented"`
	Note     string `json:"note"`
}

type rawOut struct {
	Meta map[string]any `json:"meta,omitempty"`
	KB   []exportRow    `json:"kb"`
	Bare []exportRow    `json:"bare"`
}

func rawRows(rows []Row) (kb, bare []exportRow) {
	kb, bare = []exportRow{}, []exportRow{}
	for _, r := range rows {
		e := exportRow{I: r.Idx, ID: r.CaseID, Cat: r.Cat, Split: r.Split, Answerable: r.Answerable, Rep: r.Rep, Q: r.Q, Ref: r.Ref, Ans: r.Answer, Facts: r.Facts,
			Evidence: r.Evidence, Seconds: r.Seconds, Usage: r.Usage, Sources: r.Sources, Tools: nonNilTools(r.Tools), ExpTools: r.ExpTools,
			Judge: rawJudge2{Score: r.JudgeScore, Invented: r.JudgeInvented, Note: r.JudgeNote}, Error: r.Error}
		if r.System == "bare" {
			bare = append(bare, e)
		} else {
			kb = append(kb, e)
		}
	}
	return
}

// exportMeta is the meta block of an exported run (what the harness writes, plus where it came from).
func exportMeta(run RunRow) map[string]any {
	m := map[string]any{}
	_ = json.Unmarshal(run.Meta, &m)
	m["title"], m["model"], m["repeats"], m["judge"], m["run_id"], m["source"] = run.SetName, run.ModelID, run.Repeats, run.JudgeModel, run.ID, run.Source
	return m
}
