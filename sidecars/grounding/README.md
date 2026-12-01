# kera-grounding: source check

Optional sidecar that checks a reply against what the model read to write it: the knowledge passages and the tool
results of that run. It is a Kera [outlet hook](../../docs/how-it-answers.md), plain Python with no dependencies.

Kera has a smaller built-in source check that needs nothing (switched on per assistant, numbers and codes only; see
[Source check](../../README.md#source-check)). This sidecar adds the **support check** with a model, which is what it is
for now. An assistant this sidecar's hook applies to is checked by the sidecar only, so a reply has one note at most, and
no note when the sidecar is down.

```
POST /outlet  Kera's outlet call with "evidence"
  -> {}                                                           log mode, or nothing to report
  -> {"events": [{"type": "block", "data": {"block": {...}}}]}    warn mode: a notice under the reply
GET  /health  -> {"status": "ok", "mode": "log", "model_check": false}
```

## What it checks

| Check | Applies to | How | Needs |
|---|---|---|---|
| Exact values | every statement | numbers of three or more digits, codes with `_` or `::`, ids such as `ABC-12`, and words of four or more capitals such as `DRAFT` (so also `NOTE` or `JSON`) must occur in the evidence or in what the user wrote | nothing |
| Support | statements that cite `[n]` | a model reads passage `n` and the statement; the score is P(Yes) / (P(Yes) + P(No)) of its first token | a model server |

A statement is a sentence, a list item or a table row. Code blocks and headings are skipped. An earlier reply is
not evidence.

## Run it

```
docker build -t kera-grounding sidecars/grounding
docker run -d --name kera-grounding --network <the network Kera is on> -e GROUNDING_KEY=<a long random string> kera-grounding
```

That runs the exact-values check only, in `log` mode. Add the support check by pointing it at any
OpenAI-compatible server that returns `logprobs`. For Ollama on the Docker host:

```
  --add-host host.docker.internal:host-gateway \
  -e GROUNDING_MODEL_URL=http://host.docker.internal:11434/v1 \
  -e GROUNDING_MODEL=<model name> \
  -e GROUNDING_MODEL_EXTRA='{"reasoning_effort":"none"}'
```

A model that shares a GPU with your chat model waits its turn behind the chats. When the checks of one reply do not
finish within `GROUNDING_BUDGET_SECONDS`, the rest are reported as not checked (`errors` in the log lists `out_of_time`, `TimeoutError` or `URLError`).
A small model of its own avoids this.

`GROUNDING_MODEL_EXTRA` is for models that think before they answer: the first token has to be `Yes` or `No`.
A model trained for this job may expect its own prompt: put it in a file with `{doc}` and `{claim}` and name it in
`GROUNDING_PROMPT_FILE`. Check the licence of any model you use.

## Connect Kera

In Admin > Settings > Hook servers add the URL and key, the event `outlet`, and the config `{"evidence": true}`.
Without that config Kera sends no evidence and nothing is checked. Kera gives a hook 10,000 ms unless you set its
timeout: keep `GROUNDING_BUDGET_SECONDS` below it, and raise both to give a slow model longer.

Or as config (`kera apply -f config.yaml`):

```yaml
hook_servers:
  - id: source-check
    url: http://kera-grounding:8000
    key: ${GROUNDING_KEY}
    events: [outlet]
    scope: models              # or global
    model_ids: [my-assistant]  # start with one assistant that answers from knowledge
    config: {evidence: true}
    timeout_ms: 20000
    on_error: skip             # a failed check never fails the reply
```

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `GROUNDING_MODE` | `log` | `log`: one log line per reply, nothing changes. `warn`: also a notice under the reply |
| `GROUNDING_KEY` | (empty) | the hook's key; when set, calls without it are refused. Set it: without one, anyone who can reach the port can call the sidecar, and it warns at start |
| `GROUNDING_MODEL_URL` | (empty) | OpenAI-compatible base URL ending in `/v1`; empty = exact values only |
| `GROUNDING_MODEL` | (empty) | model name sent to it |
| `GROUNDING_MODEL_KEY` | (empty) | its API key |
| `GROUNDING_MODEL_EXTRA` | `{}` | JSON merged into each model request |
| `GROUNDING_PROMPT_FILE` | built in | your own prompt with `{doc}` and `{claim}` |
| `GROUNDING_THRESHOLD` | `0.05` | a lower score flags the statement. It was `0.5` before 1.5.0, which flagged too much (see [How it measured](#how-it-measured)). Measured with one model: set it from your own replies |
| `GROUNDING_PARALLEL` | `2` | model requests at once, per reply |
| `GROUNDING_BUDGET_SECONDS` | `8` | time for one reply; keep it below the hook's `timeout_ms` (10,000 unless set). What is left is "not checked" |
| `PORT` | `8000` | listen port |

## The log

One JSON line per reply, with counts and scores and never any text:

```json
{"status": "checked", "statements": 5, "cited": 4, "flagged": 2, "low": 2, "scores": [0.989, 0.989, 0.0, 0.001],
 "unresolved_citations": 0, "unchecked": 0, "errors": [], "missing_values": 2, "event": "source_check",
 "run_id": "...", "model": "my-assistant", "ms": 1014}
```

The log tells you how often replies are flagged, not whether the flags are right: it has no text. To judge that,
run a second sidecar in `warn` mode for a test copy of the assistant, ask it your own questions and compare each
note with the sources. Keep the real assistant in `log` mode until the notes hold up. A note quotes up to five
statements, each with its reason, and counts the rest.

## How it measured

A 27B support model on made-up documents, with questions and replies written by a model. The threshold of `0.05` was
chosen on one part of the data and used unchanged on the rest. Another model gives other scores.

| | at `0.05` | at `0.5`, the old default |
|---|---|---|
| Errors added on purpose, found by the model check | 48 of 57 | 52 of 57 |
| Correct replies with a note, first set (both checks) | 2 of 27 | 6 of 27 |
| Mistakes the model made by itself, found by the model check | 0 of 3 (first set), 1 of 18 (second set) | 1 of 3 (first set) |

On the second set the **exact-values check alone put a note on 21 of 117 correct replies (18%, 95% interval 12 to 26%)**,
so a sidecar in `warn` mode is noisier than the first set suggests. The model check alone put one on none of the 51 of
them that were tried. Eleven of the 18 mistakes carried no citation, and most of the others are wrong reasoning over
facts that are in the source. Do not expect the check to catch a wrong answer.

## What gets it wrong

- A follow-up answered from an earlier turn's sources: that turn's evidence is not sent again.
- Every tool result that is not an error counts as evidence, whoever made its text. A value printed by code the
  model wrote, or echoed back by a tool from its arguments, is "found". Use the check on assistants that read, not
  ones that run code.
- Values the model took from the system prompt, such as today's date: the system prompt is not evidence.
- A value written another way (`1.5 million` for `1,500,000`).
- A statement that needs several passages together, or reasoning over them. A long passage is scored in chunks and
  the best chunk counts, so support split between two chunks is missed.
- Statements without a citation get the exact-values check only, and short values such as `14` are not looked up.
- A citation of a number that is not in the evidence is counted as not checked, for example when a search result
  was cut to fit the context window.
- What the model read that Kera does not collect: a model provider's own web search, images and screenshots, and the
  results of tools your own API client runs. Values taken from these are flagged.

Passing does not make a statement true: the source can be wrong, and the check says nothing about what a reply
leaves out. So the notice never says a reply was verified.

## Privacy

- The evidence is the text **before** Kera's guardrails redact it, and the sidecar's model calls do not pass
  through them. Run the sidecar and its model somewhere you would trust with the raw documents.
- Kera sends evidence only to hooks whose config asks for it, and only for the assistants the hook applies to.
- That includes the results of tool servers marked `local_only`, such as mail or documents that must not reach a
  hosted model. Any hook with evidence on receives them, so connect only one that runs where that data may go. This
  sidecar's own model is sent only cited knowledge passages and statements, never other tool results.
- At most 1 MB of evidence is kept per run. Over that the list is marked incomplete and the reply is not checked.
- The notice is a block of the reply, not part of its text: the model does not read it in later turns, and a
  client that reads only the text does not show it.

Tests: `pip install -r requirements-dev.txt && python -m pytest -q`
