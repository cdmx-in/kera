# Running evals and Improvement over the API

Everything Admin > Evals and Admin > Improvement do goes through the HTTP API, so a script can do it with an admin API key
(`kera apikey create --user <admin email> --name <name>`; the key is shown once and sent as `Authorization: Bearer <key>`).
The [`skills/kera-evals`](../skills/kera-evals/SKILL.md) skill for Claude Code wraps these routes. Routes are in
[evals.md](evals.md#api), [improver.md](improver.md#api) and [distillation.md](distillation.md); this page says which one serves each task.

| Task | Route |
|---|---|
| List models (to pick the model under test and the judge) | `GET /api/models` (any signed-in user; admins see all) |
| List, read, create, replace, delete a question set | `GET/POST /api/v1/evals/sets`, `GET/PUT/DELETE /sets/{id}` |
| Check a question file before storing it (dry run, facts that always match, probe texts) | `POST /api/v1/evals/sets/validate` |
| Export a set as a question file | `GET /api/v1/evals/sets/{id}` (re-importable as is) |
| Add, edit or remove one question | none: read the set, change `cases`, `PUT` it back (refused while Improvement measures the set) |
| Start a run (set, model, repeats, judge, judge model) | `POST /api/v1/evals/runs` |
| List runs, filtered | `GET /api/v1/evals/runs?set_id=&model_id=&status=&source=&limit=` |
| One run, its summary and progress | `GET /api/v1/evals/runs/{id}` |
| Answers of a run, with judge grades and notes | `GET /api/v1/evals/runs/{id}/results` |
| Cancel, delete a run | `POST /runs/{id}/cancel`, `DELETE /runs/{id}` |
| Export, import a run | `GET /runs/{id}/export`, `POST /runs/import` |
| Compare two runs | `GET /api/v1/evals/compare?a=&b=` |
| Judge check: pool, start, grade, finish, kappa, delete | `GET/POST /checks`, `GET/DELETE /checks/{id}`, `PUT /checks/{id}/items/{n}`, `POST /checks/{id}/finish` |
| What a new target starts from, with the token estimate per answer | `GET /api/v1/improver/new?kind=&ref=&set_id=` |
| Eval sets as Improvement sees them (dev, held-out, problems) | `GET /api/v1/improver/sets` |
| List, add (with settings), read, change settings, remove a target | `GET/POST /improver/targets`, `GET/PUT/DELETE /targets/{id}` |
| Start, stop a round; poll it | `POST /targets/{id}/rounds`, `POST /rounds/{id}/stop`, `GET /targets/{id}` (`open_round.status`, `versions`, `rounds`) |
| Approve, reject a proposed version (with a reason) | `POST /improver/versions/{id}/approve`, `.../reject` |
| Approve, reject a proposed recipe | `POST /improver/rounds/{id}/recipe/approve`, `.../reject` |
| Keep a rolled-back proposal anyway | `POST /improver/versions/{id}/keep` |
| Distillation: create, start, review, finish, export | `/api/v1/distill/...` ([distillation.md](distillation.md)) |

A round's status is one of `measuring`, `proposing`, `awaiting_version`, `evaluating`, `proposing_recipe`, `awaiting_recipe`
(these two wait for an admin), `done`, `stopped`, `failed`.
