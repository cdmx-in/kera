package settings

import "encoding/json"

// Defaults are the values used when a key has no row. Every runtime setting
// the code reads should be listed here so `kera export` can show the full set.
var Defaults = map[string]json.RawMessage{
	"site.name":           raw(`"Kera"`),
	"site.timezone":       raw(`"UTC"`),
	"site.default_models": raw(`[]`),
	"site.model_order":    raw(`[]`),
	"site.suggestions":    raw(`[]`),

	"auth.login_form":            raw(`false`), // unused: the sign-in form follows auth.password.enabled
	"auth.signup.oauth":          raw(`true`),
	"auth.signup.password":       raw(`false`),
	"auth.signup.default_role":   raw(`"user"`),
	"auth.jwt_expiry_hours":      raw(`720`),
	"auth.oauth.merge_by_email":  raw(`true`),
	"auth.oauth.update_picture":  raw(`true`),
	"auth.oauth.allowed_domains": raw(`[]`),

	// null = automatic: password sign-in is on while no OAuth login provider exists and off once one does;
	// true or false overrides that (identity.passwordEnabled).
	"auth.password.enabled": raw(`null`),

	// Default permissions for every non-admin user; groups can only add.
	"user.permissions": raw(`{
		"features": {"api_keys": false, "web_search": true, "code_interpreter": true, "memory": true, "temporary_chat": true, "cowork": true, "cowork_schedule": false},
		"chat": {"file_upload": true, "share": true, "export": true, "delete": true},
		"workspace": {"models": false, "knowledge": false, "prompts": false}
	}`),

	"tasks.model_external": raw(`""`),
	"tasks.model_local":    raw(`""`),
	"tasks.title":          raw(`true`),
	"tasks.tags":           raw(`true`),
	"tasks.follow_ups":     raw(`true`),
	"tasks.query":          raw(`true`),

	"chat.max_tool_iterations":  raw(`30`),
	"chat.local_lock":           raw(`false`),
	"chat.compaction.enable":    raw(`true`),
	"chat.compaction.threshold": raw(`120000`),
	"chat.compaction.retention": raw(`30`),
	"chat.memory.enable":        raw(`false`),
	"chat.memory.review_every":  raw(`5`),
	"chat.memory.local_only":    raw(`true`),
	"compat.throwaway_chats":    raw(`true`),

	// Context management inside a run (internal/engine/budget.go, spill.go, docs/context-management.md).
	// enable switches size tracking, clearing and mid-run compaction; window_local is the context window assumed for a
	// local model that declares none (params.context_window, then params.num_ctx, come first; a hosted model uses
	// chat.compaction.threshold). Above clear_at of the window, tool results older than keep_rounds rounds are cleared down
	// to clear_to. tools.spill_chars: a longer tool result is stored as a file (0 = one eighth of the window, at least 8000
	// characters; -1 = never). compact: summarise the run so far when clearing is not enough. digest: earlier turns carry a
	// short list of the steps they took. model_retries: extra tries of a model call that failed before it answered.
	// repeat_limit: the same call this many times in a row is not run again (0 = off). parallel_tools: run read-only
	// calls of one round at once.
	"chat.context.enable":       raw(`true`),
	"chat.context.window_local": raw(`16000`),
	"chat.context.clear_at":     raw(`0.7`),
	"chat.context.clear_to":     raw(`0.5`),
	"chat.context.keep_rounds":  raw(`4`),
	"chat.context.compact":      raw(`true`),
	"chat.context.digest":       raw(`true`),
	"tools.spill_chars":         raw(`0`),
	"chat.model_retries":        raw(`2`),
	"chat.repeat_limit":         raw(`3`),
	"chat.parallel_tools":       raw(`true`),

	// Source check (internal/engine/sourcecheck.go): when a reply cites knowledge passages, numbers and codes in the
	// statements that cite one must occur in it, and the statements where they do not are listed under the reply. No
	// model is used and the reply does not change. It runs only for assistants with features.source_check: true; false
	// here forbids it for all of them.
	"chat.source_check": raw(`true`),

	// Durable runs (internal/engine/durable.go, docs/durable-runs.md): a run of a stored chat that a restart or a crash
	// interrupts goes on from its last checkpoint. Off: it ends with an error that says the server restarted.
	"runs.resume": raw(`true`),

	// Run trace (internal/engine/trace.go): sizes and timings of each model round and tool call, kept for
	// retention_days and then purged. No text is stored.
	"trace.enable":         raw(`true`),
	"trace.retention_days": raw(`30`),

	// Guardrails on every model call. Modes: off | log | redact | block (output_pii: off | log | redact;
	// injection and moderation: off | log | block). Audit-first defaults: nothing changes until an admin flips a mode.
	"guardrails.pii":              raw(`"log"`),
	"guardrails.output_pii":       raw(`"off"`),
	"guardrails.injection":        raw(`"log"`),
	"guardrails.blocklist":        raw(`[]`),
	"guardrails.moderation":       raw(`"off"`),
	"guardrails.moderation.model": raw(`"omni-moderation-latest"`),
	"guardrails.local_exempt":     raw(`true`),

	// Links to a page a model wrote (internal/artifacts, docs/pages.md): true lets the owner of a link make it public, and
	// a public link then opens without signing in. Off: every link needs sign-in, and public links already made stop
	// opening for anyone signed out at once (they are not deleted or changed).
	"artifacts.public": raw(`false`),
	// Where the "Report" link on a page points: a mailto: or https: address, "" for no link (settings.ReportURL).
	"artifacts.report_url": raw(`""`),

	// Audit log (internal/audit): days an event is kept; 0 keeps every event. The purge runs daily.
	"audit.retention_days": raw(`365`),

	// Cowork (task mode): the prompt added after the preset prompt ("" = cowork.DefaultPrompt) and its tool-round cap.
	"cowork.prompt":              raw(`""`),
	"cowork.max_tool_iterations": raw(`100`),
	// Scheduled tasks (internal/schedule): saved tasks per user, scheduled runs at once (0 pauses every schedule),
	// and the minutes after which an unattended run is stopped.
	"cowork.schedule.max_per_user":   raw(`5`),
	"cowork.schedule.max_concurrent": raw(`2`),
	"cowork.schedule.max_minutes":    raw(`120`),
	// Desktop sidecar live view: its API and websockify base URLs ("" = off); desktop.key is a secret without default.
	"desktop.url":      raw(`""`),
	"desktop.view_url": raw(`""`),

	// Integrations (internal/connectors): each runs every interval_minutes while enabled.
	// connectors.google_workspace.credentials (service-account JSON) is a secret without default.
	"connectors.google_workspace.enabled":           raw(`false`),
	"connectors.google_workspace.interval_minutes":  raw(`60`),
	"connectors.google_workspace.admin_email":       raw(`""`),
	"connectors.google_workspace.oauth_provider":    raw(`"google"`),
	"connectors.google_workspace.exclude":           raw(`[]`),
	"connectors.google_workspace.delete_after_days": raw(`30`),

	"rag.chunk_size":             raw(`1000`),
	"rag.chunk_overlap":          raw(`100`),
	"rag.markdown_headers":       raw(`true`),
	"rag.top_k":                  raw(`30`),
	"rag.top_k_rerank":           raw(`8`),
	"rag.fuse_queries":           raw(`true`), // several search queries are ranked together; false searches each alone and concatenates
	"rag.neighbors":              raw(`1`),    // chunks joined before and after each hit into one passage; 0 returns the lone chunk
	"rag.passage_max_chars":      raw(`3000`), // longest passage after joining neighbours
	"rag.min_results":            raw(`3`),    // a relevance threshold never leaves fewer passages than this
	"rag.relevance_threshold":    raw(`0`),
	"rag.hybrid.head_weight":     raw(`0.25`), // weight of headings and file names in keyword search; 0 turns it off
	"rag.hybrid.bm25_weight":     raw(`0.5`),
	"rag.full_context_max_chars": raw(`400000`),
	"rag.fts_config":             raw(`"english"`), // text-search config of new collections (a Postgres regconfig)

	"web.search.engine":             raw(`"duckduckgo"`),
	"web.search.result_count":       raw(`5`),
	"web.search.max_calls_per_turn": raw(`3`),
	"web.fetch.max_chars":           raw(`30000`),
	"web.fetch.max_calls_per_turn":  raw(`3`),
	"web.search.url":                raw(`""`), // searxng base URL; web.search.api_key (brave) is a secret without default
	"web.fetch.allow_private":       raw(`false`),
	"cowork.web.max_searches":       raw(`15`), // the per-run web budgets of a task (a chat reply keeps the two per-turn ones above)
	"cowork.web.max_fetches":        raw(`15`),

	// Added for `kera apply` (internal/apply). Secrets apply writes as {"enc": ...}
	// (code_interpreter.token, spend.source.dsn) have no default; read them with apply.ReadSecret.
	"site.url":                     raw(`""`),
	"models.base_public":           raw(`false`), // raw discovered models usable by every user without a grant
	"ui.brand":                     raw(`{}`),
	"ui.tool_display":              raw(`{}`),
	"ui.integrations":              raw(`[]`),
	"rag.embedding.connection":     raw(`""`),
	"rag.embedding.model":          raw(`"nomic-embed-text"`), // the usual small Ollama embedding model; connection "" means "ollama"
	"rag.embedding.dim":            raw(`0`),
	"rag.embedding.doc_prefix":     raw(`""`), // prefix of text to embed; empty = the known prefix of the model, else none; "none" = no prefix at all; applied by kera reindex
	"rag.embedding.query_prefix":   raw(`""`), // prefix of a search query; same rules
	"rag.embedding.batch":          raw(`32`),
	"rag.reranker.url":             raw(`""`),
	"rag.reranker.model":           raw(`""`),
	"rag.reranker.local_runs":      raw(`"skip"`), // skip | allow: local-model runs and an external reranker (rag.reranker.api_key is a secret without default)
	"rag.reranker.local_url":       raw(`""`),
	"rag.extractor.url":            raw(`""`),
	"files.max_mb":                 raw(`100`), // upload limit per file
	"files.workers":                raw(`2`),   // extraction workers; a change needs a restart
	"rag.template":                 raw(`""`),
	"rag.placement":                raw(`"system"`), // system | data: retrieved passages in the system prompt, or in a reference message before the newest user turn
	"code_interpreter.engine":      raw(`""`),
	"code_interpreter.url":         raw(`""`),
	"code_interpreter.timeout":     raw(`60`),
	"code_interpreter.shared_dir":  raw(`""`),
	"code_interpreter.kernel_dir":  raw(`"/mnt/data"`),
	"code_interpreter.prompt":      raw(`""`),
	"code_interpreter.prelude":     raw(`""`),
	"code_interpreter.max_file_mb": raw(`50`),
	// Languages for execute_code's language argument; only those whose program exists in the sandbox are offered.
	"code_interpreter.languages": raw(`{
		"python": {"label": "Python", "aliases": ["py", "python3"]},
		"javascript": {"label": "JavaScript (Node.js)", "ext": ".js", "command": ["node", "{file}"], "aliases": ["js", "node", "nodejs"]},
		"typescript": {"label": "TypeScript (Node.js)", "ext": ".ts", "aliases": ["ts"],
			"command": ["node", "--experimental-strip-types", "--disable-warning=ExperimentalWarning", "{file}"],
			"check": ["node", "--experimental-strip-types", "-e", ""], "fallback": ["tsx", "{file}"]},
		"php": {"label": "PHP", "ext": ".php", "command": ["php", "{file}"]},
		"bash": {"label": "Bash", "ext": ".sh", "command": ["bash", "{file}"], "aliases": ["shell", "sh"]},
		"ruby": {"label": "Ruby", "ext": ".rb", "command": ["ruby", "{file}"], "aliases": ["rb"]},
		"go": {"label": "Go", "ext": ".go", "command": ["env", "GOTMPDIR={dir}", "go", "run", "{file}"], "aliases": ["golang"]},
		"java": {"label": "Java (single-file source)", "ext": ".java", "command": ["java", "{file}"]},
		"r": {"label": "R", "ext": ".R", "command": ["Rscript", "{file}"], "aliases": ["rscript"]}
	}`),
	// Alertmanager /api/v2/alerts URL: pipelines that failed or are late are posted there every minute (pipeline/alert.go).
	"pipelines.alert_url": raw(`""`),
	"spend.source.kind":   raw(`""`),
	// Cap on one tool result passed to the model (characters; a tool server's max_result_chars wins; 0 = no cap).
	"tools.max_result_chars": raw(`100000`),
}

func raw(s string) json.RawMessage {
	var v any
	if err := json.Unmarshal([]byte(s), &v); err != nil {
		panic("bad default: " + s)
	}
	b, _ := json.Marshal(v)
	return b
}
