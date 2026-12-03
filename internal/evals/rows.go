package evals

import "encoding/json"

// Tool is one server-side tool call of an answer (arguments and the start of the result).
type Tool struct {
	Name   string          `json:"name"`
	Args   json.RawMessage `json:"args"`
	Result string          `json:"result"`
	Error  bool            `json:"error,omitempty"`
}

// Usage is token counts as the completion API reports them.
type Usage struct {
	PromptTokens     int `json:"prompt_tokens"`
	CompletionTokens int `json:"completion_tokens"`
	TotalTokens      int `json:"total_tokens"`
	JudgeTokens      int `json:"judge_tokens,omitempty"` // what grading the answer cost, not part of total_tokens
}

func (u Usage) total() int {
	if u.TotalTokens > 0 {
		return u.TotalTokens
	}
	return u.PromptTokens + u.CompletionTokens
}

// Row is one stored answer joined with what its question says (category, split, answerable, expected tools).
type Row struct {
	CaseID        string
	Idx           int // position of the question in its set
	Cat, Split    string
	Answerable    bool
	Rep           int
	System        string // kb | bare
	Q, Ref        string
	Answer        string
	Facts         float64
	Evidence      *float64
	JudgeScore    *int
	JudgeInvented *bool
	JudgeNote     string
	Tools         []Tool
	ExpTools      []string
	Usage         Usage
	Sources       int
	Seconds       *float64
	Error         string
}
