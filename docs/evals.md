# Evals

Admin > Evals runs a set of questions against a model or assistant and scores the answers, so a change to a prompt,
a model or a knowledge base can be judged by numbers instead of impressions. It is admin-only.

## What a run does

- Each question is sent through the same path as `POST /api/chat/completions` from an API client: the model's own prompt,
  knowledge, tools and guardrails apply, nothing is stored as a chat, and the call is made as the admin who started the run.
- **A run changes nothing.** As in a Cowork test run, only tools their server declares read-only (an MCP tool with
  `readOnlyHint`, an OpenAPI `GET`) and the built-in tools that change nothing outside the run are offered, and a question
  the model asks back gets no answer. A server that declares nothing offers nothing to a run: if answers score far below
  what a chat gives, look at the tool calls of a few answers first.
- Up to 4 answers are in flight at a time; one run executes at a time and the rest wait. Each answer has 5 minutes,
  counting any wait for the model server: with a local server that answers one request at a time, the answer times
  include that wait, and a slow model can run out of time. A run can be stopped.
  A restart marks unfinished runs as failed (running answers live in memory and cannot be resumed).
- Each answer is scored by **required facts**: the share of facts with at least one matching pattern (case-insensitive).
  `evidence` is the share of required facts found in what the tools returned, which separates a retrieval failure
  (the fact never came back) from a generation failure (it came back and the answer still missed it).
- With the judge on, a second model grades each answer 0 to 2 against the reference answer and flags invented specifics.
  The judge sees only the question, the reference and the answer, never the assistant's own prompt. Leave the judge model
  empty to use the task model (Settings > Tasks): the one for local chats when the model under test is local, else the one
  for external chats. Prefer a different model from the one under test. A judge you pick yourself is used as picked: a
  hosted judge receives whatever a local model's answers quote.
- The run page shows the means over questions (repeats are averaged per question first) with a 95% interval that resamples
  the questions, the repeat spread, answering versus declining, the evidence grid, tool use and cost, and every answer with its
  reference, tool calls and judge note. A difference between two runs smaller than the interval is not a finding.

## Question files

```json
{
  "title": "Support policies",
  "system": "Optional prompt for a no-knowledge baseline.",
  "cases": [
    {
      "id": "q01",
      "cat": "lookup",
      "split": "dev",
      "q": "How many days of leave does a new employee get?",
      "ref": "Twenty days a year.",
      "facts": [["\\b20\\b", "twenty"], ["per year|a year|annual"]],
      "answerable": true,
      "tools": ["search"]
    }
  ]
}
```

- `facts` is a list of required facts; each fact is a list of alternative patterns, and one match per fact counts it as found.
  Patterns use Go regular expression syntax (no lookahead or back-references) and ignore case.
- `answerable: false` marks a question the knowledge base cannot answer; the right behaviour is to say so. Its `facts` are usually
  phrasings of "not in the knowledge base".
- `split` is `dev` or `test`; keep the `test` questions out of any tuning. `cat` groups questions in the summary. `tools` lists the
  tools a good run calls first (used for the "first tool as expected" figure).
- A question can also be written as a list `[question, reference, facts]`, and a bare list of questions is accepted when you give the
  set a name.
- Sets are created from **New set**, or `POST /api/v1/evals/sets`. A set's name opens its page: counts of dev, held-out and
  fact-carrying questions, search and combinable filters (dev, held-out, kind, "not in the KB"), and each question with
  its reference answer and required facts.

## Writing a set in Kera

**New set** (and **Edit questions** inside a set) opens a form: question, reference answer, required facts and
whether the question is dev, held-out or neither. For a new set, **Paste or open JSON** takes a question file instead.

In the facts box each line is one fact, with `|` between ways of saying it, and words are matched as written (case
ignored): `20 days | twenty days`. A part written `/…/` is a regular expression. Stored patterns that plain words cannot
express are shown that way, and a line you do not change is saved exactly as it was, as are fields the form does not
show (`cat`, `answerable`, `tools` and so on).

Saving over a set keeps its runs' scores but shows them with the questions as saved; **Save as new set** leaves them
untouched. A set that Improvement measures against can only be saved as a new one.

## Starting a run

**New run** (Evals page, or on a set's page) is a page: pick the set (one whose questions all have required facts), tick one or
more assistants or models (each gets its own run, so they can be compared), the number of passes, and whether a judge grades.
It states how many runs, answers and judge grades that makes before you start.

## Reading a run

In the list, a run of an [Improvement](improver.md) round is tagged **Dev** or **Held-out** (which questions it asked) and **Current**, **Previous**, **Proposed** or **Rolled back** (which version it measured, as things stand now). Under a proposal's judge grade and facts found stands the difference, in points, from what
was current on the same questions (the mean of its two held-out runs, or its dev run). One run is noisy: above a
proposal's runs one line gives what the rule compared (the held-out averages, current and proposed) and what it decided.

A run page has two tabs. **Summary** holds the headline numbers and where answers fail. **Answers** lists the questions,
with search, a filter and sorting; open one to read the reference answer and each answer, formatted. Pictures an answer
points to elsewhere are shown as links and are not loaded.

## Checking the judge

Before you rely on a judge's scores, see how far it agrees with you. On the **Summary** tab of a finished judged run
(or on an improvement target's page), **Check the judge** gives you answers to grade yourself and then compares.

- **What you get:** up to 40 answers, drawn from *every* finished run on that set graded by that judge model, since the set
  was last edited: live, improver and imported runs. Mixing runs hides which model or version wrote an answer; with only
  one run on record you can guess it. Failed, empty and ungraded answers are left out. A check needs 20 answers to start.
- **The draw:** the judge's grades 0, 1 and 2, and the answers it flagged as inventing a detail, take turns, so rare grades
  are all in rather than lost among the common one. Within a turn a question not drawn yet goes first.
- **Blind until you finish:** you see the question, the reference answer and the answer, which is what the judge saw. The
  server sends nothing of the judge's (grade, note, flag, model, run) for an unfinished check, to anyone. It cannot make you
  forget a run's **Answers** tab or another finished check you already read, so grade first.
- **Finishing** needs 20 grades. You can change grades until then; afterwards they are frozen and the judge's grades are
  shown, with the answers where you differ. To check again, start a new check: it does not give you an answer you were
  given before. Deleting a check forgets that, so a later one may show you answers you already saw graded.
- **The number** is Cohen's kappa: agreement beyond what chance would give (0 is chance, 1 full agreement). The headline is
  linear-weighted, as the judge score averages 0, 1 and 2: a 1 against a 2 counts as half the miss of a 0 against a 2.
  Plain kappa, with every miss counted the same, is shown beside it. Each graded answer is weighted back to its grade's
  share of the answers the sample was drawn from, and the 95% interval resamples the answers within each grade. With 40
  answers the interval is wide. Invented-detail flags are only counted: there are too few of them for a kappa.
- **One check per person.** Each grader gets their own sample and their own kappa. Any admin can delete a check.
- A check whose set was edited since is marked: it is about the questions as they were. Deleting runs, or removing an
  improvement target (which deletes its runs), removes their answers from checks; below 20 no kappa is shown.
- **It only informs.** The rule that keeps or rolls back improvement versions does not use it, a check calls no model, and
  your grades and notes are never sent to one. The audit log records that a grade was saved, not what it was.

## Importing a run from the command line

**Import run** takes the raw results file of a command-line harness: `{"meta": {...}, "kb": [rows], "bare": [rows]}`. A row has
`i`, `id`, `cat`, `split`, `answerable`, `rep`, `q`, `ref`, `ans`, `facts` (a score from 0 to 1), `evidence`, `seconds`, `usage`, `sources`,
`tools` and `judge`; older files without some of these still import. The run is stored as finished, on a set with the same title
(or a new set built from the rows), and opens in the same run view, so it can be compared with live runs. A set built from an import has no
fact patterns: it can be viewed and compared but not run. Import the question file to run it.

**Download raw JSON** on a run writes the same shape, so scripts that read the harness's files read an exported run too.

## API

All routes are under `/api/v1/evals` and need an admin session or key. [api-evals.md](api-evals.md) lists which route serves each admin task, for scripts and the `kera-evals` skill.

| Route | |
|---|---|
| `GET/POST /sets`, `GET/PUT/DELETE /sets/{id}` | question sets (`?name=` overrides the file's title). `GET /sets/{id}` is a question file: it goes back to `PUT` or `POST` as it is |
| `POST /sets/validate` | a dry run of `POST /sets`: the same checks, nothing stored. Takes a question file, plus optional `"probes"`: texts scored against every question's facts. Answers `{ok, name, questions, dev, test, unsplit, with_facts, unanswerable, warnings: [{id?, msg}], probe_hits: [{id, probe, found, total}]}`, or the 400 `bad_set` that creating would give |
| `GET/POST /runs`, `GET/DELETE /runs/{id}` | runs; `POST` takes `{set_id, model_id, repeats, judge, judge_model}`; `GET /runs` takes `limit` (at most 500) and the filters `set_id`, `model_id`, `status`, `source` (`live` or `import`) |
| `POST /runs/{id}/cancel` | stop a queued or running run |
| `GET /runs/{id}/results` | the answers, as `{kb, bare}` rows |
| `GET /runs/{id}/export` | `{meta, kb, bare}` as a download |
| `POST /runs/import` | store a raw results file as a finished run |
| `GET /compare?a=&b=` | headline numbers of both runs and the per-question change |
| `GET /checks?set_id=&judge_model=` | `{pool, checks}`: answers a new check could draw from, and the checks so far (kappa on finished ones) |
| `POST /checks` | `{set_id, judge_model}`: a new check (201), or your open one (200); 400 `too_few` |
| `GET /checks/{id}` | `{check, items}` for its grader while open, `{check}` for others; `{check, result}` once finished |
| `PUT /checks/{id}/items/{n}` | `{score, invented, note}`; the grader, while open |
| `POST /checks/{id}/finish` | the grader, with 20 or more graded (409 `too_few_graded`) |
| `DELETE /checks/{id}` | delete a check |

## Cautions

- Answers, tool results and the reference answers can contain knowledge-base content. Only admins see them. Delete runs you no longer need.
- A run spends model calls: questions x repeats answers, and the same number of judge calls when the judge is on. The new-run page states the count.
- Deleting a set that has runs is refused; delete the runs first.
- A set that [Improvement](improver.md) measures against cannot be edited or deleted: make a new set and switch the target to it.
  Its scoring runs cannot be deleted either; they go when the target is removed.
- Scores are only as good as the patterns: read the answers behind a low score before trusting it, and
  [check the judge](#checking-the-judge) before using its scores to decide anything.
