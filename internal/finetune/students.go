package finetune

// Student is a small model a fine-tune can train. The list is in code, not in settings: each entry is a model whose
// training recipe was checked to fit a 24 GB GPU (4-bit QLoRA) and whose licence lets you ship what you train.
type Student struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	HFID       string  `json:"hf_id"`       // the Hugging Face repository the trainer downloads
	OllamaBase string  `json:"ollama_base"` // the Ollama model the tuned one is built on (template and parameters come from it)
	ParamsB    float64 `json:"params_b"`
	VRAMGB     float64 `json:"vram_gb"` // rough GPU memory a QLoRA run needs at the longest preset
	Note       string  `json:"note"`
	// Usable is false, with the Reason, when a job with this student would be refused now (set in GET /new, not stored).
	Usable bool   `json:"usable"`
	Reason string `json:"reason"`

	// adapters: Ollama has accepted LoRA adapters for this model family (Llama, Mistral, Gemma). Whether the running
	// Ollama still does is asked when a job is made (OllamaAdmin.AcceptsAdapters); a recent one does not, and then
	// the trainer merges the adapter and uploads a quantised GGUF instead.
	adapters bool
}

// students: every hf_id was checked on huggingface.co (public, not gated, the licence below); every ollama_base was
// checked in the Ollama library. Gated repositories (the official Llama, Gemma and Mistral ones) are left out because
// the trainer has no Hugging Face login; an ungated mirror is used where one exists.
var students = []Student{
	{ID: "qwen2.5-1.5b", Name: "Qwen 2.5 1.5B Instruct", HFID: "Qwen/Qwen2.5-1.5B-Instruct", OllamaBase: "qwen2.5:1.5b", ParamsB: 1.5, VRAMGB: 8,
		Note: "Smallest and quickest: good for a first try and for narrow, repetitive questions. Apache 2.0 licence."},
	{ID: "qwen2.5-7b", Name: "Qwen 2.5 7B Instruct", HFID: "Qwen/Qwen2.5-7B-Instruct", OllamaBase: "qwen2.5:7b", ParamsB: 7.6, VRAMGB: 20,
		Note: "Much better at following instructions and writing, but it needs a 24 GB GPU and takes several times longer. Apache 2.0 licence."},
	{ID: "mistral-7b-v0.3", Name: "Mistral 7B Instruct v0.3", HFID: "unsloth/mistral-7b-instruct-v0.3", OllamaBase: "mistral:7b", ParamsB: 7.2, VRAMGB: 20,
		Note: "A well-known 7B model with a different style from Qwen; worth trying if the first result reads stiffly. Apache 2.0 licence.", adapters: true},
}

// Preset is how hard a student is trained. The numbers are the usual QLoRA starting points; the descriptions say
// what an admin gets, in words.
type Preset struct {
	ID          string  `json:"id"`
	Label       string  `json:"label"`
	Description string  `json:"description"`
	Rank        int     `json:"rank"`
	Alpha       int     `json:"alpha"`
	Epochs      int     `json:"epochs"`
	LR          float64 `json:"lr"`
	MaxSeqLen   int     `json:"max_seq_len"`
}

var presets = []Preset{
	{ID: "quick", Label: "Quick try", Description: "One pass over the examples with a small adapter. Roughly the shortest run that shows whether the idea works.",
		Rank: 8, Alpha: 16, Epochs: 1, LR: 2e-4, MaxSeqLen: 1024},
	{ID: "balanced", Label: "Balanced", Description: "Two passes with a medium adapter: the usual choice for a few hundred examples.",
		Rank: 16, Alpha: 32, Epochs: 2, LR: 2e-4, MaxSeqLen: 2048},
	{ID: "thorough", Label: "Thorough", Description: "Three passes with a larger adapter and a gentler learning rate. Slowest, and with few examples it can memorise them.",
		Rank: 32, Alpha: 64, Epochs: 3, LR: 1e-4, MaxSeqLen: 2048},
}

func studentByID(id string) (Student, bool) {
	for _, s := range students {
		if s.ID == id {
			return s, true
		}
	}
	return Student{}, false
}

func presetByID(id string) (Preset, bool) {
	for _, p := range presets {
		if p.ID == id {
			return p, true
		}
	}
	return Preset{}, false
}
