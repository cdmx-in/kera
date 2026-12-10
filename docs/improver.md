# Improvement

Admin > Improvement measures an assistant, or the Cowork prompt, on your own questions, has a model propose a better version, and keeps that
version only if a fixed rule says it is better on questions the proposal was not made from. It is admin-only.

## What you need

- An **assistant**: a model with a base model. Its instructions, base model and reasoning effort are its version.
- An **eval set** ([evals.md](evals.md)) whose questions carry `"split": "dev"` or `"split": "test"` and required facts. The
  `test` questions are the held-out ones: they decide, and nothing about them but scores is used to change anything.
- A judge and an improver model. Nothing needs setting up: the task model is used (Settings > Tasks), else the assistant's
  own base model, so an install with one local model works. How far to trust the judge is [for you to check](#can-you-trust-the-judge).

## Adding a target

**Add target** opens a page in five steps; nothing is stored until the last button, and no round starts.

1. **What to improve:** an assistant (its base model, reasoning effort and whether a config file manages it are shown),
   or the Cowork prompt and what runs its tasks.
2. **Questions:** the eval sets with their dev, held-out and required-fact counts. A set a round cannot measure on
   cannot be chosen; fix it there, or write a new one (see [evals.md](evals.md#writing-a-set-in-kera)).
3. **Keep or roll back:** **Balanced** (the defaults below), **Strict** (noise 16 and tolerance 8 points; tokens noise
   15 % and tolerance 15 %) or **Custom**, which also takes objectives. Points are translated into questions of the
   chosen set.
4. **Models:** judge, improver and, for an assistant, the models a proposal may use.
5. **Spend and review:** the spending limit per round (1, 3 or 10 million tokens, or your own), then add the target.

The target's page has the same settings, on its **Settings** tab; **Runs** shows each round stage by stage (live progress, a square per graded answer, the verdict) and what waits for you,
**Versions** the scores. A local model anywhere (what is measured, or one a proposal may use) needs a local judge and
improver, "Automatic" included: other choices are refused when saved.

## A round

**Start round** measures the current version: its dev questions once and its held-out questions twice, graded. Scores are
kept and reused by later rounds while the set, the model and the judge stay the same; editing the set or picking another
judge starts them over. A change to the assistant's knowledge or tools does not: to measure again after one, remove the
target and add it again. The runs show in Evals and cannot be deleted there.

If a person changed the assistant since the last round, the round takes the change as a new version, measures it, and says
what the rule thinks of it. That is advice: nothing a person did is reverted.

Then the round goes on:

1. The improver reads the instructions, the scores, the wrong and weakest **dev** answers with the tool calls behind
   them (up to 8 an answer) and the tokens each used, the lines earlier proposals changed and how they did, the rule and
   the **recipe** (how to write proposals), and proposes new instructions and, if you allow it, another base model or
   reasoning effort. It is told that every added rule and tool call costs tokens, so it should make room as it adds.
   A reply that cannot be used is refused and asked again; the third ends the round.
2. You **approve** or **reject** the proposal. You cannot edit it. A rejection needs a reason, which the improver reads.
3. An approved version is measured the same way: dev once, held-out twice. The rule alone keeps it or rolls it back; what
   the improver says about its own proposal changes nothing. Users keep the old version until it is kept.
4. The improver proposes a better recipe from what the round showed. Approve it (the next rounds of this target use it),
   reject it with a reason, or stop the round.

**What a round costs.** From nothing it asks twice (dev + 2 x held-out) questions: 96 answers for 24 dev and 12 held-out.
An assistant that searches a lot can use tens of thousands of tokens an answer, so the default limit may be far too low.
Once a run of the set has finished, the pages estimate what the next round needs and warn when the limit is below it. A
round that stops at its limit keeps the finished runs of the current version; a run cut off part-way, and a proposed
version not yet judged, are lost.

One round is open at a time for the whole install, also while it waits for you. It stops when it reaches its **spending
limit** (tokens, 3,000,000 by default; answers, grades and proposals count), overshooting by what was already being
answered. A restart of Kera fails a round that was working; one that waits for you keeps waiting.

## Can you trust the judge?

Cohen's kappa measures how far a judge's grades agree with a person's beyond chance (0 is chance, 1 full agreement, 0.6
or more a common bar). Kera measures it from your own grades: see [Checking the judge](evals.md#checking-the-judge). The
target's page says where the judge of that set stands, and offers a check once it has graded 20 answers there. Do it
before relying on small gains. It informs you only: the rule does not use it.

## What the improver can see

It never gets a person's grades or notes from a [judge check](evals.md#checking-the-judge), and neither does any model.

Of the held-out questions it gets the four scores, and the verdicts made of them. It never gets their questions, reference
answers, answers, judge notes or tool results. A rejection reason that repeats six words in a row of a held-out question or
reference answer is refused, and earlier reasons or recipes that do are left out of the next prompt. This catches quoting,
not paraphrase and not one or two short words: say what is wrong in your own words. If you switch the target to another
set, a question that was a dev question before may now be held-out while the instructions already reflect it.

## Whose account, and what the models receive

A round's questions are asked **as an admin's account**: the one who starts it, and after a decision the one who made it.
Answers can use what that account can: its knowledge access, its connected apps (for the Cowork prompt also the task-only
tool servers) and, through the chat search tool, **its earlier chats**, also chats it had with local models.

- The **judge** receives every question, reference answer and answer, the held-out ones too.
- The **improver** receives the current instructions, and the dev questions with their reference answers, answers, judge
  notes, error messages and tool calls: each tool's name and arguments (what was searched for) and the size of what it
  returned, not the text. An argument that quotes a held-out question is left out.

Answers can quote what the tools returned, so with a hosted judge or improver that text leaves your servers. Pick local
ones, or run rounds from an account whose chats and connections hold nothing private. The answers and tool results are
also stored with the runs, which every admin can read in Evals. Scores are reused by later rounds whoever runs them: if
two admins' accounts see different things, their scores do not compare (remove the target and add it again).

## Kept versions

A kept version is written to the assistant (audit event `model.update`, under the admin whose round it is). If someone
edited the assistant while the round ran, nothing is written and the version is rolled back.

An assistant that a config file manages (`kera apply`) is never written. The version is marked kept, not live, and the page
shows its instructions, base model and reasoning effort to copy into the file. Later rounds build on it.

**Keep anyway.** A proposal the rule rolled back after measuring it (worse than a tolerance, no gain, or an objective
missed; not a missing grade) can still be kept by an admin, without another round: its scores are already there. The rule's
answer stays on the version, which is marked **kept anyway** with who decided; it is written exactly as a kept version is
(audit event `model.update` with `against_rule`). It is refused while a round is open, when the assistant was edited since,
or when the target has moved on from the version it was proposed for. Later rounds start from it.

## The rule

Compared on the held-out questions only, as the mean of two runs: the judge's grade, required facts found, answers with
invented details (all in points from 0 to 100), and tokens per answer (in percent).

1. A held-out run missing, or one in which more than one answer in ten failed or got no grade: roll back. Such a run of the
   current version does not count either: it is asked again, and a second one fails the round.
2. An objective you set (a minimum, or a maximum for invented details and tokens) not met: roll back.
3. A measure worse by more than its **tolerance**: roll back.
4. A measure better by more than its **noise**: keep. Otherwise: roll back.

Defaults: noise and tolerance 8 points (with 12 held-out questions one question is 8.3 points, and repeating an unchanged
assistant moves about that much); tokens noise 15 %, tolerance 30 %. With a small set the rule can only see large changes.

## What a measurement does and does not do

It asks the questions as Evals does: only tools declared read-only are offered, questions back get no answer, no chat or
file is stored, and the prompt is the one users get. **Hook servers are called**, as they are for chats and Evals.

An assistant with a tool that may change things (other than memory, which is left out) cannot be measured, because it
would answer differently without it. The error names the tools.

## The Cowork prompt

The second kind of target is the `cowork.prompt` setting: the instructions Kera adds to **every Cowork task of every
user**, one-off and scheduled. One such target exists per install. A kept version changes all of those tasks.

- Each question of the set is the goal of a task. You pick the assistant or model that runs them; its own instructions,
  model and effort stay as they are (improve those with an assistant target).
- Only the instructions can change.
- A question is asked as a task's **test run**: nobody is watching, only reading tools are offered, and the model is told
  so and says what it would have changed. An assistant with writing tools is therefore not refused here. Write the
  reference answers for that: what a good test run reports. No chat or file is left behind.
- When the prompt is set by a config file (`cowork.prompt` or `cowork.prompt_file`), Kera does not write it and shows the
  text to copy. Otherwise a kept version is written to the setting (audit event `settings.update`).

**Scheduled tasks and pipelines are not targets.** A scheduled task's goal is both its instructions and its whole input,
its runs read the owner's live data through the owner's connections (an admin measuring it would read other data, or see
the owner's), and a reference answer goes stale as that data moves. A pipeline's instructions and model calls live in its
script, which Kera does not hold, and there is no dry run. Improve what they use instead: the assistant, or the Cowork
prompt. A script that calls a Kera assistant is covered by that assistant's target.

## Models with a short context

The improver's prompt holds up to 25 questions with answers and their tool calls, often 10,000 to 20,000 tokens and
with long answers and many tool calls over 30,000. A local model that serves a shorter context cuts it off without an
error: set `num_ctx` (Ollama) high enough on the model you use as improver.

## Local models

A local model's answers can quote data that must not leave. So a local assistant can only use local models here (allowed,
judge, improver), and once any allowed model, or the model of the current version, is local, the judge and the improver
must be local too.

## API

All routes are under `/api/v1/improver` and need an admin session or key.

| Route | |
|---|---|
| `GET/POST /targets` | list; add `{"kind":"assistant","ref":<model id>,"set_id":<set>}` or `{"kind":"cowork","set_id":<set>,"run_model":<model id>}`, optionally with `settings` (the whole object, checked as `PUT` checks it; the defaults when absent) |
| `GET /new?kind=&ref=` | what a new target starts from: default `settings`, the live `model` and `effort`, `managed`, `min_spend_limit`, and `default_judge`, the judge used when none is picked (`&run_model=` for the Cowork prompt) |
| `GET /sets` | the eval sets with `dev`, `test`, `with_facts`, `in_use` and `problem` (`no_split`, `no_facts` or empty) |
| `GET/PUT/DELETE /targets/{id}` | page data (`judge` = the judge model a round would use now); save `{set_id, settings}`; remove |
| `POST /targets/{id}/rounds` | start a round (409 `round_open`, `not_evaluable`) |
| `POST /rounds/{id}/stop` | stop it |
| `POST /versions/{id}/approve`, `.../reject` | decide on a proposal; reject takes `{reason}` (422 `quotes_held_out`) |
| `POST /versions/{id}/keep` | keep a rolled-back proposal against the rule (409 `not_keepable`, `round_open`, `target_changed`, `superseded`) |
| `POST /rounds/{id}/recipe/approve`, `.../reject` | decide on a proposed recipe; reject takes `{reason}` |

Which route serves each admin task, and a Claude Code skill that wraps them: [api-evals.md](api-evals.md).
