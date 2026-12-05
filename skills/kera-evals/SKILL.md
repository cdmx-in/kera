---
name: kera-evals
description: Manage a Kera install's question sets, eval runs, judge checks, Improvement targets and rounds, Distillation jobs and Fine-tuning jobs through its admin HTTP API instead of the admin pages. Use when asked to "write an eval set", "run the evals", "score an assistant", "compare two runs", "check the judge", "kappa", "set up Improvement", "start an improvement round", "approve or reject a proposal", "keep a rolled-back version", "distill a model", "fine-tune a model", or "deploy the tuned model" for Kera.
---

# Kera evals, Improvement, Distillation and Fine-tuning over the API

Everything here goes through `scripts/kera_api.py` (Python 3, standard library only) next to this file. It calls
Kera's admin API with an admin API key. Route details and bodies are in `reference.md`; what the pages mean is in
Kera's `docs/evals.md`, `docs/improver.md`, `docs/distillation.md` and `docs/finetuning.md`. Run `kera_api.py --help` for the commands.

## Before anything

- The script reads **`KERA_URL`** (the install's address) and **`KERA_API_KEY`** (an admin key) from the environment.
  If they are not set, ask the person to set them (`kera apikey create --user <admin email> --name <name>` prints a key once).
  Never read env or credential files, never print or paste the key, never put it in a command line or a file you write.
  The script sends the key only to the host of `KERA_URL`, refuses redirects and plain `http` except on loopback.
- Read-only commands need no asking. **Commands marked below need the person's agreement first**, shown the
  plan; the script refuses them without `--yes` and prints the plan (exit 3). Pass `--yes` only after the person
  said yes to that plan, never to get past the refusal.
- Ask first for: starting a run, a round or a distillation job (answers and tokens are spent); approving a proposal or a
  recipe; keeping a rolled-back proposal anyway; deleting sets, runs, targets, jobs; changing a target's settings;
  exporting distilled data; creating, cancelling, re-evaluating, deploying or deleting a fine-tune, and making a new
  trainer token.
- Show the numbers the script gives: planned answers, the token estimate, the judge and the model. If it says "no
  token estimate", say so: there is no finished run to go by, and a round on an assistant that searches a lot can cost
  tens of thousands of tokens an answer. The default spending limit (3,000,000) may be too low.

## What the numbers mean

- **facts**: share of a question's required facts found by the patterns. Cheap and exact, as good as the patterns.
- **judge**: a model grades each answer 0, 1 or 2 against the reference, shown as 0-100. **invented**: share of answers
  the judge flagged for a made-up specific. **tokens**: per answer, grade included. **evidence**: required facts found
  in what the tools returned (separates "never retrieved" from "retrieved and missed").
- **Noise**: one run of 12 questions swings roughly 6 to 8 points on its own (one question is 8.3 points). The
  Improvement rule compares the **average of two held-out passes** with a noise and a tolerance (8 points; tokens 15 and
  30 percent). A difference inside the 95% interval (`facts_ci`, `judge_ci`) is not a finding; say "no clear
  difference", not "better".
- A judge that is not checked is an opinion: do a judge check (workflow 3) before trusting small gains.

## Held-out wall

Questions split `dev` (the improver may see them and the answers) and `test` (held out: decide, never shown to any
model). Keep that wall also in this session:

- The script hides held-out questions, references and answers on the console (`set-get`, `run-results`,
  `compare`). Do not pass `--held-out` unless the person asks to look at them, and never copy them into a rejection
  reason, a proposal comment, a new question or a distillation file. Work from scores.
- A rejection reason must be in your own words: the server refuses six repeated words of a held-out question or
  reference (422 `quotes_held_out`). Do not paraphrase closely either.
- Distillation also keeps held-out questions out of training data (the server removes them); never add them by hand.

## Workflows

All ids come from the list commands. `K=scripts/kera_api.py`.

### 1. Write a question set from source documents
1. Read the documents the assistant is meant to answer from. Draft 24 or more questions (12 or more `test`): a `dev`
   share of about two thirds, and a `test` share chosen to cover the same categories (`cat`), not the easiest ones.
   Unsplit questions are never asked by Improvement. Mix lookups, multi-step questions and questions the documents
   do not answer.
2. Every question needs `q`, `ref` (what a good answer says) and `facts`: a list of required facts, each a list of
   alternative regexes (case-insensitive, Go RE2 syntax: no lookahead, no backreferences). Prefer a number or a
   distinctive word to a sentence: `[["\\b20\\b", "twenty"], ["per year|a year|annual"]]`.
3. For `"answerable": false` ("the knowledge base does not say") require two facts: one for "not documented" (`not
   documented|not (covered|specified|mentioned)|does not say`) and one for "who would know" (`ask|contact|owner|team`).
   One fact alone passes any answer that says "not found" and nothing else, or a bare list of source paths.
4. Validate before creating: `K set-validate file.json --probe-paths` (the probe is a bare list of paths; any
   `probe_hits` on an unanswerable question mean its facts are too loose). Fix every warning that is not intended. Add
   `--probe "a plausible wrong answer"` to see whether a wrong answer scores.
5. `K set-create file.json` (and `set-get ID --out file.json` / `set-put ID file.json` to edit; `q-put`, `q-rm` change one
   question). A set that Improvement measures cannot be edited or deleted; make a new set and switch the target.

### 2. Run a set and read the results
1. `K models` for the model (an assistant shows `assistant_of`) and a judge. Prefer a judge that is not the model under
   test. With no task model set in Settings, `--judge` needs `--judge-model` (400 `no_judge`).
2. `K run-start --set S --model M --repeats 2 --judge --judge-model J`: show the plan, ask, repeat with `--yes`.
3. `K run-wait RUN` (polls every 15 s, quiet unless the progress changes; a run is answers x repeats, up to 4 at a time).
   A Kera restart fails an unfinished run.
4. `K run-get RUN` for the headline numbers; `K run-results RUN --worst 8` for the weakest answers (dev only). Read a few
   before trusting a low score: a bad pattern looks like a bad answer. Report failures by kind: facts missing and not
   retrieved (retrieval), retrieved but missed (generation), invented, tokens.
5. Cancel with `run-cancel`; delete with `run-delete --yes` (asks first). `runs --set S --model M --status done` lists.

### 3. Check the judge (kappa)
1. `K check-list --set S --judge-model J`: the pool must hold 20 answers or more.
2. `K check-start --set S --judge-model J`, then `K check-get CHECK`: it shows the question, reference and answer of up to
   40 items and nothing of the judge's. **The person grades, not you**: show items to them, and record their grades
   with `K check-grade CHECK N --score 0|1|2 [--invented] [--note ...]`. Do not suggest a grade, and do not grade
   yourself: your grade would measure you against the judge. Grading is 0 wrong, 1 partly right (or correctly
   unsure), 2 correct and complete.
3. At 20 graded: `K check-finish CHECK`. Report the weighted kappa and its interval: 0 is chance, 0.6 or more a common bar,
   with 40 answers the interval is wide. It informs the person; the Improvement rule does not use it.

### 4. Set up an Improvement target and run a round
1. `K improver-sets` shows each set's `dev`, `test` and any `problem` (`no_split`, `no_facts`).
2. `K target-new --ref ASSISTANT --set S` gives default settings, `tokens_per_answer`, `managed`, and the default judge.
   Write the settings to a file (spend limit, judge and improver models, models allowed, noise and tolerance per
   measure). A **config-managed** assistant (`managed: true`) is never written by Kera: a kept version must be pasted
   into the config file by the owner, who must also be told. A local model anywhere needs a local judge and improver.
3. `K target-create --ref ASSISTANT --set S --settings settings.json` (no round starts).
4. `K round-start TARGET`: shows the answers (from nothing about twice dev + 2 x held-out) and the token estimate; ask;
   `--yes`. One round is open at a time for the whole install.
5. A round takes many minutes. `K target-wait TARGET` polls every 60 s and returns when the round waits for a decision
   (`awaiting_version`, `awaiting_recipe`) or ends; do not loop faster. If Kera restarts the working round fails; a
   round waiting for a decision keeps waiting. `round-stop` ends it.

### 5. Decide on a proposal
1. `K version-diff TARGET VERSION` (instruction diff, model, effort, the improver's reason) and `K target-get TARGET`
   for the scores of the current version. Show both to the person.
2. Reject with `K version-reject VERSION --reason "..."`: say what is wrong in your own words (needed; the improver reads
   it). Approve with `K version-approve VERSION` after the person agrees to the diff and the reason; it is then measured
   (dev once, held-out twice), which spends tokens. You cannot edit a proposal.
3. After the measurement the rule alone keeps or rolls back; the improver's opinion changes nothing. Then a recipe
   (how to write proposals) waits: `recipe-approve ROUND` (asks) or `recipe-reject ROUND --reason ...`.

### 6. Keep or roll back
- Read `target-get`: each version has a status, the `verdict` code (`better`, `worse`, `no_gain`, `objective`, `no_grade`)
  and averaged held-out scores. A kept version is written to the assistant (not when config-managed: it is marked
  kept, "not live", and the instructions are in `target-get --full` for the owner to paste).
- **Keep anyway** (`K version-keep VERSION`) overrides the rule for a proposal it rolled back after measuring (not for
  a missing grade). Say plainly that it overrides the rule and what the rule said, and ask. It is refused while a round
  is open, if the assistant was edited since, or if the target moved on (409). An unwanted change is undone by editing
  the assistant, not by this skill.

### 7. Compare runs
`K compare RUN_A RUN_B`: both headline numbers with intervals and the biggest per-question changes on non-held-out
questions. Runs compared must be of the same set. State whether the gap exceeds the intervals and the noise above.
A run that asks only a split shows as Dev or Held-out in the list: compare like with like.

### 8. Distillation
A teacher model answers a list of questions; kept answers become a chat JSONL training file (`{"messages": [...],
"split": "train"|"val"}`). The student learns style, not tools or retrieval.

1. `K distill-new` for defaults. Make the body (`reference.md`): source `set` (the set's dev questions with references),
   `paste` (one question per line) or `import` (finished question/answer lines); `teacher_model`, optional
   `judge_model`, optional `settings`. `K distill-create body.json` stores a draft; the answer says how many questions
   the guard removed (equal to a held-out question or to a question of a set without a split).
2. **Private data stays on local models.** Sets, pasted lists and imports are private unless the person declares them
   public (`"declared": "public"`: never decide that yourself). A private job needs a local teacher and judge; the
   server refuses otherwise. An assistant as teacher still runs its read-only tools, which may use hosted services:
   say so if it matters.
3. `K distill-start JOB` (asks: teacher answers every question, tokens up to the spend limit). Poll `distill-get JOB`
   every 30 s or more until status `review` (a restart or the limit fails it; answers paid for are kept; start again
   with a higher `--spend-limit`). Statuses: draft queued running review done failed cancelled.
4. Review: `distill-examples JOB --flagged` (`near_test` flags are close to a held-out question: drop them unless
   the person says otherwise), `distill-example EX --status dropped`, `--answer` to edit. `distill-keep JOB` keeps the
   unflagged pending ones in bulk; a person should still read a sample. `distill-finish JOB` assigns train and val.
5. `distill-export JOB --out file.jsonl --yes` only after asking: it writes questions and answers, possibly private,
   to a local file (mode 600). Below about 200 examples a set is a smoke test, not enough to teach much.

### 9. Fine-tuning
A small student model is trained on the kept examples of a finished distillation job by a **trainer container the person
starts on a GPU machine**, registered hidden in Ollama, tested against the assistant as it is, and made visible only by
Deploy. Read Kera's `docs/finetuning.md` first. **Say plainly that this was tested end to end with a stand-in trainer and
not yet on a real GPU**: suggest a small student and the quick preset first.

1. Ask first: which distillation job (`distill-jobs`: status `done`, what its `locality` is), which student and preset
   (`finetune-new`), which assistant to test in (`models`: a visible assistant, local if the data is private) and which
   eval set (`sets`: it needs `test` questions, every one with required facts; `set-validate` shows the split).
2. Rules the server enforces, which `finetune-create` checks and prints first as `ok` or `PROBLEM`, so a refusal is no surprise:
   - **One open fine-tune at a time**, install-wide (waiting, training, uploading, registering, evaluating).
   - **Private data** (the distillation job's locality) goes to a machine outside the server only with the exact sentence
     from `finetune-new` (`override_phrase`), and the test assistant and the judge must be local. Show the person the
     sentence and what it means (the trainer receives every question and answer of the kept examples as plain text, and a
     rented machine's owner could read it), and let them decide. **Never type or fill in the phrase yourself**:
     pass `--override "<phrase>"` only with the words the person gave you.
   - The trainer receives the training data (not the eval sets, assistants or knowledge). Held-out questions are
     left out again when the job is made.
3. `K finetune-create --name N --distill D --student S --preset P --assistant A --eval-set E [--override "..."]` prints the
   rule checks and the plan and stops (exit 3); ask, then repeat with `--yes`.
4. **The trainer command is a secret and is never shown here.** The create and rotate answers carry a `token` and a
   `command` once; the script replaces them with `<token and command withheld: shown once>` everywhere (also in `call`).
   Tell the person to open **Admin > Fine-tuning**, open the job and press **Show a new command**, copy it and
   paste it on the GPU machine themselves (a new token each time; the old one stops at once; it lasts 24 hours). Do not
   ask them to paste it to you. `finetune-token` only revokes (the new command is withheld too).
5. `K finetune-wait JOB` polls every 30 s, quiet unless the status changes, until `ready`, `deployed`, `failed` or
   `cancelled` (it can wait for the trainer for up to a day: run it again). `finetune-get` / `finetune-events JOB --after N`
   give the step, loss and message. `failed` carries `error`; a restart fails a job that was training. `finetune-cancel` stops
   an open job.
6. Read the verdict from `finetune-get`: `verdict` (`better`, `worse`, `cant_tell`) and `scores` (base and tuned grade
   0 to 100 with 95% intervals, on the test questions only). `cant_tell` is an honest answer with few test questions; do
   not call it better. If the eval set gained test questions, or the evaluation failed, `finetune-evaluate JOB` asks again (spends tokens).
7. **Deploy only after the person's yes**, shown the scores and verdict: `finetune-deploy JOB` (asks). It un-hides the
   model; who may use it is still the model's access settings. A fine-tune that is not `ready` with a verdict cannot be deployed.
8. `finetune-delete JOB` (asks) removes a job that is not open, and a registered model that was never deployed; a deployed model stays.

## Pitfalls

- Never claim a score change from one run of 12 questions; offer a second pass first (repeats 2, or a second run).
- Changes to the assistant's knowledge or tools are not noticed by Improvement; to measure again after one, the person
  removes the target and adds it again (it deletes its scoring runs).
- Answers and tool results can hold private knowledge-base text, and a hosted judge or improver receives it. If the
  assistant uses local models, keep judge and improver local.
- `call METHOD PATH [--file body.json]` reaches any route; non-GET asks first. Fields named `token` and `command` are
  withheld from every response. The trainer's own routes (`/api/v1/trainer/...`) are for the container, not for this skill.
