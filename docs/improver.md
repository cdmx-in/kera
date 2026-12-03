# Improvement

Admin > Improvement measures an assistant on your own questions and judges a changed version by a fixed rule on questions
the change was not made from. It is admin-only.

## What you need

- An **assistant**: a model with a base model. Its instructions, base model and reasoning effort are its version.
- An **eval set** ([evals.md](evals.md)) whose questions carry `"split": "dev"` or `"split": "test"` and required facts. The
  `test` questions are the held-out ones: they decide, and nothing about them but scores is used to change anything.
- A judge. Nothing needs setting up: the task model is used (Settings > Tasks), else the assistant's own base model, so an
  install with one local model works.

## A round

**Start round** measures the current version: its dev questions once and its held-out questions twice, graded. Scores are
kept and reused by later rounds while the set, the model and the judge stay the same; editing the set or picking another
judge starts them over. A change to the assistant's knowledge or tools does not: to measure again after one, remove the
target and add it again. The runs show in Evals and cannot be deleted there.

If a person changed the assistant since the last round, the round takes the change as a new version, measures it, and says
what the rule thinks of it. That is advice: nothing a person did is reverted.

One round is open at a time for the whole install. It stops when it reaches its **spending limit** (tokens, 3,000,000 by
default; answers and grades count), overshooting by what was already being answered. A restart of Kera fails a round that
was working.

## The rule

Compared on the held-out questions only, as the mean of two runs: the judge's grade, required facts found, answers with
invented details (all in points from 0 to 100), and tokens per answer (in percent).

1. A held-out run missing or without a single grade: roll back.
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

## Local models

A local model's answers can quote data that must not leave. So a local assistant can only use local models here (allowed,
judge, improver), and once any allowed model is local, the judge and the improver must be local too.

## API

All routes are under `/api/v1/improver` and need an admin session or key.

| Route | |
|---|---|
| `GET/POST /targets` | list; add `{"kind":"assistant","ref":<model id>,"set_id":<set>}` |
| `GET/PUT/DELETE /targets/{id}` | page data; save `{set_id, settings}`; remove |
| `POST /targets/{id}/rounds` | start a round (409 `round_open`, `not_evaluable`) |
| `POST /rounds/{id}/stop` | stop it |
