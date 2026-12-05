# Route reference

All routes are admin-only, sent with `Authorization: Bearer <admin API key>` (the script does this). Errors are
`{"code", "message", "field"?}`. `kera_api.py call METHOD PATH [--file body.json]` reaches any of them; most have a
named command (in brackets). Ids are strings. Times are epoch seconds. Held-out questions are those with `"split": "test"`.

## Models

| Route | |
|---|---|
| `GET /api/models` | `{data: [{id, name, local, kind, info: {base_model_id}}]}`. An assistant has a `base_model_id`. [`models`] |

## Question sets (`/api/v1/evals`)

| Route | |
|---|---|
| `GET /sets` | `[{id, name, case_count, run_count, ...}]` [`sets`] |
| `GET /sets/{id}` | the set with `cases`; it is a question file and goes back to `PUT`/`POST` as it is [`set-get --out`] |
| `POST /sets/validate[?name=]` | dry run: `{ok, name, questions, dev, test, unsplit, with_facts, unanswerable, warnings: [{id?, msg}], probe_hits: [{id, probe, found, total}]}`; body is a question file plus optional `"probes": [text]`; 400 `bad_set` with `field` as creating would [`set-validate`] |
| `POST /sets[?name=]` | create from a question file; 201 the set; 409 name taken [`set-create`] |
| `PUT /sets/{id}[?name=]` | replace; 409 while Improvement measures the set [`set-put`, `q-put`, `q-rm`] |
| `DELETE /sets/{id}` | 409 with runs or a target [`set-delete`] |

Question file: `{"title", "description"?, "system"?, "cases": [{"id", "cat"?, "split": "dev"|"test", "q", "ref", "facts": [[regex, ...], ...], "answerable": true|false, "tools"?: [name]}]}`.
Facts: a fact is found when any of its regexes matches (case-insensitive, Go RE2). At most 500 questions, 40 facts of 40 patterns.

## Runs

| Route | |
|---|---|
| `POST /runs` | `{set_id, model_id, repeats (1-5), judge, judge_model}`; 201 the run; 400 `no_judge`, `no_facts`, `bad_run` [`run-start`] |
| `GET /runs?set_id=&model_id=&status=&source=&limit=` | newest first (limit up to 500); status `queued running done failed cancelled`; source `live` or `import` [`runs`] |
| `GET /runs/{id}` | `{run: {status, done, total, error, split, version_id, ...}, summary: {groups: [{facts, judge, invented, full: {n, mean, ci}}], rep_spread, abstention, agentic, tools, cost}}`; means 0-1 [`run-get`, `run-wait`] |
| `GET /runs/{id}/results` | `{kb: [{id, rep, split, q, ref, ans, facts, evidence, usage, tools, judge: {score, invented, note}}], bare}` [`run-results`] |
| `POST /runs/{id}/cancel`, `DELETE /runs/{id}` | delete refused for a run in progress or one an Improvement round made [`run-cancel`, `run-delete`] |
| `GET /runs/{id}/export`, `POST /runs/import` | the harness's raw JSON `{meta, kb, bare}` [`run-export`, `run-import`] |
| `GET /compare?a=&b=` | `{a, b, summary_a, summary_b, cases: [{id, split, a_facts, b_facts, delta, a_judge, b_judge}]}` [`compare`] |

## Judge checks

| Route | |
|---|---|
| `GET /checks?set_id=&judge_model=` | `{pool, checks}` [`check-list`] |
| `POST /checks` | `{set_id, judge_model}`: 201 a new check, 200 your open one; 400 `too_few` [`check-start`] |
| `GET /checks/{id}` | `{check, items: [{n, q, ref, answer, score, invented, note}]}` for the grader while open; `{check, result: {n, kappa, weighted..., ci}}` finished [`check-get`] |
| `PUT /checks/{id}/items/{n}` | `{score: 0-2, invented, note}` [`check-grade`] |
| `POST /checks/{id}/finish` | 20 or more graded, else 409 `too_few_graded` [`check-finish`] |
| `DELETE /checks/{id}` | |

## Improvement (`/api/v1/improver`)

| Route | |
|---|---|
| `GET /sets` | sets with `dev`, `test`, `with_facts`, `in_use`, `problem` [`improver-sets`] |
| `GET /new?kind=assistant&ref=<model>&set_id=` | `{settings, model, effort, managed, min_spend_limit, default_judge, tokens_per_answer}`; `tokens_per_answer` is 0 with no finished run to go by; Cowork: `kind=cowork&run_model=` [`target-new`] |
| `GET /targets` | `[{id, kind, ref, name, set_id, set_name, round_status}]` [`targets`] |
| `POST /targets` | `{kind: "assistant", ref, set_id, settings?}` or `{kind: "cowork", set_id, run_model, settings?}`; 201 `{id}`; 409 one exists; 400 `bad_settings` [`target-create`] |
| `GET /targets/{id}` | page: `{name, managed, set: {dev, test}, settings, rule, problem, judge, round_tokens, open_round, versions, rounds, current_version_id, recipe}` [`target-get`, `target-wait`] |
| `PUT /targets/{id}` | `{set_id, settings}` [`target-settings`] |
| `DELETE /targets/{id}` | removes the target and its scoring runs [`target-delete`] |
| `POST /targets/{id}/rounds` | 201 the round; 409 `round_open`, `not_evaluable` [`round-start`] |
| `POST /rounds/{id}/stop` | [`round-stop`] |
| `POST /versions/{id}/approve`, `/reject` | reject `{reason}` (up to 4000 chars); 422 `quotes_held_out`; 409 when nothing waits [`version-approve`, `version-reject`] |
| `POST /versions/{id}/keep` | 409 `not_keepable`, `round_open`, `target_changed`, `superseded` [`version-keep`] |
| `POST /rounds/{id}/recipe/approve`, `/reject` | reject `{reason}` [`recipe-approve`, `recipe-reject`] |

Settings: `{measures: {judge|facts|invented|tokens: {noise, tolerance, min?, max?}}, spend_limit (>= 10000 tokens), models_allowed: [model ids], improver_model, judge_model, run_model? (Cowork)}`. Empty `improver_model` and `judge_model` mean the task model.
Round status: `measuring`, `proposing`, `awaiting_version`*, `evaluating`, `proposing_recipe`, `awaiting_recipe`*, `done`, `stopped`, `failed` (* waits for an admin).
Version status: `measured`, `proposed`, `approved`, `rejected`, `kept`, `rolled_back`; `applied` is true for the version users get. Verdict `code`: `better`, `no_gain`, `worse`, `objective`, `no_grade`, `target_changed`.

## Distillation (`/api/v1/distill`)

| Route | |
|---|---|
| `GET /new` | `{settings: {parallel, drop_below, spend_limit, val_percent}, min_examples, max_questions, min_spend_limit, default_judge}` [`distill-new`] |
| `GET /jobs`, `GET /jobs/{id}` | job: `{id, name, status, source, teacher_model, judge_model, locality, settings, done, total, tokens, counts: {pending, kept, dropped}, flagged, error}` [`distill-jobs`, `distill-get`] |
| `POST /jobs` | `{name, source: {kind: "set", set_id, declared?} \| {kind: "paste", text, declared?} \| {kind: "import", jsonl, declared?}, teacher_model, judge_model?, settings?}`; 201 the job plus `removed`; 400 with `field` `teacher_model` or `judge_model` when private data would reach a non-local model [`distill-create`] |
| `POST /jobs/{id}/start` | optional `{spend_limit}`; 400 `spend_limit` not above what is spent [`distill-start`] |
| `POST /jobs/{id}/cancel`, `/finish` | finish: 400 `nothing_kept` [`distill-cancel`, `distill-finish`] |
| `DELETE /jobs/{id}` | [`distill-delete`] |
| `GET /jobs/{id}/examples?status=&flagged=1&answered=1&offset=&limit=` | `{items: [{id, question, answer, reference, judge_score, status: pending\|kept\|dropped, edited, split, flags}], total}` [`distill-examples`] |
| `PATCH /examples/{id}` | `{status?, answer?}`; 409 unless the job is in review, failed or cancelled [`distill-example`, `distill-keep`] |
| `GET /jobs/{id}/export` | NDJSON `{"messages": [...], "split"}`; header `X-Distill-Blocked` counts questions left out as held-out [`distill-export`] |

## Fine-tuning (`/api/v1/finetune`)

Admin only. The routes under `/api/v1/trainer/jobs/{id}` are the trainer container's (job token), not covered here.

| Route | |
|---|---|
| `GET /new` | `{students: [{id, name, params_b, vram_gb, note, usable, reason}], presets: [{id, label, ...}], kera_url, trainer_image, min_examples, override_phrase}` [`finetune-new`] |
| `GET /jobs`, `GET /jobs/{id}` | job: `{id, name, status, phase, message, distill_job_id, student, preset, where, locality, private_override, examples: {train, val}, blocked, assistant_id, eval_set_id, trainer: {connected, gpu, vram_gb, last_seen}, step, total_steps, loss, eta_seconds, model_name, adapter_only, verdict, scores: {base, tuned, ci_base, ci_tuned, n}, eval_run_ids, error}` [`finetune-jobs`, `finetune-get`] |
| `POST /jobs` | `{name, distill_job_id, student, preset, where: "remote", assistant_id, eval_set_id, override?}`; 201 the job **plus `token` and `command`, shown once (secrets: withheld by the script)**; 400 with `field` (`override`, `eval_set_id`, `assistant_id`, `student`, `distill_job_id`, ...); 409 another job is open [`finetune-create`] |
| `POST /jobs/{id}/token` | new token and command, **secrets**; the old token stops at once; only while waiting, training or uploading; 409 otherwise [`finetune-token`] |
| `POST /jobs/{id}/cancel` | an open job; 409 when it is not open [`finetune-cancel`] |
| `POST /jobs/{id}/evaluate` | ask the test questions again: from `ready`, or `failed` while the model is still in Ollama; 400 `eval_set_id` without test questions [`finetune-evaluate`] |
| `POST /jobs/{id}/deploy` | `ready` with a verdict only; 409 otherwise or when already deployed [`finetune-deploy`] |
| `DELETE /jobs/{id}` | 409 while open (cancel first) [`finetune-delete`] |
| `GET /jobs/{id}/events?after=` | `{items: [{n, at, phase, step, total_steps, loss, lr, message}], next}`, at most 1000 a call [`finetune-events`, `finetune-wait`] |

Status: `waiting` (for the trainer), `training`, `uploading`, `registering`, `evaluating`, `ready`, `deployed`, `failed`, `cancelled`; the first five are open.
Verdict: `better`, `worse`, `cant_tell` (empty until evaluated). Student and preset ids come from `GET /new`.
