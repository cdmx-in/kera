package improver

import (
	"context"
	"net/http"
	"slices"
	"strings"

	"github.com/cdmx-in/kera/internal/api"
	"github.com/cdmx-in/kera/internal/auth"
	"github.com/cdmx-in/kera/internal/engine"
	"github.com/cdmx-in/kera/internal/models"
)

const minSpendLimit = 10_000

// Settings steer a target's rounds. A round keeps a copy of them as they were when it started, with the model choices
// filled in and the set it measures on.
type Settings struct {
	Measures      map[string]Measure `json:"measures"`
	SpendLimit    int64              `json:"spend_limit"` // tokens per round
	ModelsAllowed []string           `json:"models_allowed"`
	ImproverModel string             `json:"improver_model"` // "" = the task model, else the target's own base model
	JudgeModel    string             `json:"judge_model"`    // the same
	SetID         string             `json:"set_id,omitempty"`
	RunModel      string             `json:"run_model,omitempty"` // Cowork only: the assistant or model the tasks are run with
}

// defaultSettings: with 12 held-out questions one question is 8.3 points, and repeats of an unchanged assistant moved
// about that much.
func defaultSettings(model string) Settings {
	return Settings{Measures: map[string]Measure{"judge": {Noise: 8, Tolerance: 8}, "facts": {Noise: 8, Tolerance: 8},
		"invented": {Noise: 8, Tolerance: 8}, "tokens": {Noise: 15, Tolerance: 30}}, SpendLimit: 3_000_000, ModelsAllowed: []string{model}}
}

func bad(field, msg string) error { return api.FieldErr(field, "bad_settings", msg) }

// chatModel resolves a model that can answer.
func (s *Service) chatModel(ctx context.Context, u *auth.User, field, id string) (*models.Resolved, error) {
	m, err := s.models.Resolve(ctx, u, id)
	if err != nil {
		return nil, bad(field, id+": "+err.Error())
	}
	if m.Kind != "" {
		return nil, bad(field, id+" is not a chat model")
	}
	return m, nil
}

// check validates what an admin saves. base is the target's current base model, which may stay whatever it is.
func (s *Service) check(ctx context.Context, u *auth.User, t Target, st Settings, base string) error {
	t.Settings = st
	cowork := t.Kind == kindCowork
	if cowork != (st.RunModel != "") {
		return bad("run_model", "the Cowork prompt, and only it, needs an assistant to run the tasks with")
	}
	for name, m := range st.Measures {
		if !slices.Contains(measureNames, name) {
			return bad("measures", "unknown measure "+name)
		}
		top := 100.0
		if name == "tokens" {
			top = 1000
		}
		if m.Noise < 0 || m.Noise > top || m.Tolerance < 0 || m.Tolerance > top {
			return bad("measures", name+": noise and tolerance must be from 0 to the top of the scale")
		}
		for _, p := range []*float64{m.Min, m.Max} {
			if p != nil && (*p < 0 || (name != "tokens" && *p > 100)) {
				return bad("measures", name+": an objective must be from 0 to 100 (tokens: 0 or more)")
			}
		}
	}
	if len(st.Measures) != len(measureNames) {
		return bad("measures", "give noise and tolerance for "+strings.Join(measureNames, ", "))
	}
	if st.SpendLimit < minSpendLimit {
		return bad("spend_limit", "the spending limit is at least 10000 tokens")
	}
	if cowork && len(st.ModelsAllowed) > 0 {
		return bad("models_allowed", "only the Cowork instructions can change, not a model")
	}
	if !cowork && len(st.ModelsAllowed) == 0 {
		return bad("models_allowed", "allow at least one model")
	}
	for _, id := range st.ModelsAllowed {
		m, err := s.chatModel(ctx, u, "models_allowed", id)
		if err != nil {
			return err
		}
		if m.BaseModelID != "" && id != base {
			return bad("models_allowed", id+" is an assistant; allow base models")
		}
	}
	// also what "Automatic" picks: settings a round would refuse are not saved
	filled, err := s.fill(ctx, u, t, st)
	if err != nil {
		return err
	}
	return s.checkLocal(ctx, u, t, filled)
}

// checkLocal keeps what a local model read on local models: a local assistant's answers can quote local-only data, and
// they go to the improver and the judge. So a local target may only use local models, and once any version may run on a
// local model, the improver and the judge must be local too. also names models a version already runs on.
func (s *Service) checkLocal(ctx context.Context, u *auth.User, t Target, st Settings, also ...string) error {
	target, err := s.chatModel(ctx, u, "ref", t.modelID())
	if err != nil {
		return err
	}
	local := target.Local
	for _, id := range also {
		if id == "" { // a Cowork version has no model of its own
			continue
		}
		m, err := s.chatModel(ctx, u, "ref", id)
		if err != nil {
			return err
		}
		local = local || m.Local
	}
	for _, id := range st.ModelsAllowed {
		m, err := s.chatModel(ctx, u, "models_allowed", id)
		if err != nil {
			return err
		}
		if target.Local && !m.Local {
			return bad("models_allowed", id+": a local assistant can only move to local models")
		}
		local = local || m.Local
	}
	// st has its judge and improver filled in; t.Settings still says which of them were left to "Automatic"
	for _, c := range []struct{ field, id, picked string }{
		{"judge_model", st.JudgeModel, t.Settings.JudgeModel},
		{"improver_model", st.ImproverModel, t.Settings.ImproverModel},
	} {
		m, err := s.chatModel(ctx, u, c.field, c.id)
		if err != nil {
			return err
		}
		if local && !m.Local {
			who := c.id + ": "
			if c.picked == "" {
				who = "Automatic picks " + c.id + ", which is hosted: "
			}
			return bad(c.field, who+"pick a local model, because answers of a local model go to it")
		}
	}
	return nil
}

// fill puts the default judge and improver where the settings leave them to "Automatic".
func (s *Service) fill(ctx context.Context, u *auth.User, t Target, st Settings) (Settings, error) {
	if st.ImproverModel != "" && st.JudgeModel != "" {
		return st, nil
	}
	m, err := s.chatModel(ctx, u, "ref", t.modelID())
	if err != nil {
		return st, err
	}
	eng, err := s.chat()
	if err != nil {
		return st, err
	}
	def, err := eng.TaskModelID(ctx, u, m.ID)
	if err != nil {
		return st, err
	}
	if def == "" {
		def = m.BaseModelID
	}
	if def == "" {
		def = m.ID
	}
	if st.ImproverModel == "" {
		st.ImproverModel = def
	}
	if st.JudgeModel == "" {
		st.JudgeModel = def
	}
	return st, nil
}

// resolve is the settings a round runs with: empty model choices filled in and checked again.
func (s *Service) resolve(ctx context.Context, u *auth.User, t Target) (Settings, error) {
	st := t.Settings
	st.SetID = t.SetID
	st, err := s.fill(ctx, u, t, st)
	if err != nil {
		return st, err
	}
	return st, s.checkLocal(ctx, u, t, st)
}

// notEvaluable refuses a target whose answers depend on a tool that writes: it is not offered while measuring, so the
// numbers would say nothing about what users get. Memory is left out silently (it would change the admin's memory).
// The Cowork prompt is not refused: it is measured as a task's test run, which names what it left out.
func (s *Service) notEvaluable(ctx context.Context, u *auth.User, t Target, o engine.AskOptions) error {
	if t.Kind == kindCowork {
		return nil
	}
	eng, err := s.chat()
	if err != nil {
		return err
	}
	withheld, err := eng.WithheldInTest(ctx, u, t.modelID(), o)
	if err != nil {
		return err
	}
	withheld = slices.DeleteFunc(withheld, func(n string) bool { return strings.HasPrefix(n, "builtin:memory/") })
	if len(withheld) == 0 {
		return nil
	}
	return api.Errf(http.StatusConflict, "not_evaluable", "This assistant has tools that may change things. Measuring leaves them out, so it would not behave as it does for users: "+
		strings.Join(withheld, ", "))
}
