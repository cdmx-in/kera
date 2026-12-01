# Lessons from a stuck tool loop

On 2026-12-01 a local model kept making one tool call over and over, and an install spent its only model slot on runs that nobody was reading. This page keeps what we measured, what we changed, and what is still open. Measured facts and inferences are kept apart. The samples are small: read the numbers as signs, not rates.

## What happened

Everything below was seen on one install, with `qwen3.8:27b` on an Ollama server that handles one request at a time.

- The model made the same built-in tool call again and again. The repeat guard of the time refused the third identical call and every one after it, but only by replacing the result; the run went on. The install had raised `chat.max_tool_iterations` to 256, so one run made 257 model calls (256 rounds and the closing report) and sent about 3 million prompt tokens.
- An API client gave up after about 50 seconds and sent the same request again. A run without a `chat_id` went on after its caller left, so about a dozen of these runs piled up behind the one model slot.
- A server restart during the incident cut off an API run without a `chat_id`; such runs do not resume ([durable runs](durable-runs.md)). Its streaming client got the error chunk and then `finish_reason: "stop"`, which reads like a complete answer.

## What changed

| Problem | Change | Code | In |
|---|---|---|---|
| A refused call could repeat until the round cap | After the repeat guard has refused the same call three times in a row, the run makes its closing call without tools (stop reason `repeat_stop`) | `loopState.stuck`, `internal/engine/toolloop.go` | v1.3.0 |
| A closing call sent with no tools came back as a tool call and no text | It is made once more with every tool call and result written as text (`tools_as_text` in the trace). If the model still gives no answer, or the call fails, the run ends with a line that says why, and `finish_reason` is `stop` | `toolsAsText`, `internal/engine/toolloop.go` | main, after v1.3.0 |
| A run whose caller had left kept the model busy | An API run without a `chat_id` (other than `stream_format: "events"`) stops when its caller disconnects, and its remaining tool calls are not made | `stopOrphan`, `internal/engine/openai.go` | v1.3.0 |
| A failed stream looked complete | After the error chunk the stream ends: no `finish_reason`, no `[DONE]` | `finishStream`, `internal/engine/openai.go` | v1.3.0 |
| Stop counted as a failure in Admin > Traces | The step that Stop cuts is `cancelled`, which no longer marks the run failed | `internal/admin/trace.go` | v1.3.0 |
| `response_format` was dropped and `tool_choice` ignored | Both are taken on `/v1/chat/completions`. `tool_choice: "none"` without tools of the caller's own gives the model no tools at all: no built-ins, no tool servers, no native web search | `checkResponseFormat`, `toolChoice`, `internal/engine/request.go`; `offersNone`, `internal/engine/toolloop.go` | v1.3.0 |
| On Ollama, JSON mode stops tool calls without an error | A run that must answer in JSON on Ollama is offered no tools, and is refused (`unsupported_response_format`) when its answer would depend on them | `jsonTools`, `internal/engine/toolloop.go` | v1.3.0 |

With the default `chat.repeat_limit` of 3, a model that does nothing but repeat one call now makes six or seven model calls: two calls run, three are refused, then the closing call and, if it only copies a call, its one repeat (`TestRepeatedRefusalsEndTheRun` in `internal/engine/stop_test.go`). The settings and trace fields are in [context management](context-management.md) and [how it answers](how-it-answers.md#c-the-agent-loop).

## What we learned

### 1. A guard that only refuses does not stop a model

- **Measured.** The refusals did not change what the model did: one run went on to the round cap, 257 model calls.
- **Inference.** A limit that only talks to the model needs a hard stop behind it. A higher round cap makes a stuck run cost more; it does not make it succeed.

### 2. Work that nobody can read has to stop

- **Measured.** A client that sent again after about 50 seconds, and runs that went on after the caller left, put about a dozen runs in the queue of a server that handles one request at a time.
- **Inference.** On such a server, one stuck run and a client that retries are enough to take the model away from everyone. Stopping orphaned runs removes the pile-up, not the first stuck run.

### 3. Thinking changes whether the model stops calling tools

- **Measured.** One reproduced request, replayed 8 times right after the first tool result, with `qwen3.8:27b`. With thinking off the model called a tool again in 6 of 8 replays and answered in 2. With thinking on it answered in all 8, at 430 to 1,100 output tokens against 15 to 370 with it off. One prompt, one model, 16 replays.
- **Inference.** For this model, turning thinking off to save tokens makes tool loops more likely. We have not tried other models or prompts; measure on your own before you change a default.

### 4. No tools offered does not mean no tool call

- **Measured.** Offered no tools for its closing call, the model still copied calls it saw in the history, and Ollama parsed them as calls: 5 of 8 direct replays came back empty that way. With the calls and results rewritten as text, 3 of 3 direct replays and 1 live run answered.
- **Inference.** The history teaches the model the call format. Taking the tools away is not enough; the calls in the history have to go too. The sample is 8, 3 and 1.

### 5. On Ollama, JSON mode turns tool calls off without an error

- **Measured.** With a weather tool offered and Ollama's `format` set, the model made the numbers up instead of calling the tool.
- **Inference.** A capability that disappears without an error is worse than a refusal. Kera now refuses a JSON run on Ollama whose answer would depend on tools, and leaves the other built-in tools out instead of offering tools that cannot be called.

### 6. Usage is the sum of every round

- **From the code.** The `usage` of a reply adds up the prompt and completion tokens of every model call in the run (`Run.addUsage`, `internal/engine/runs.go`).
- **Measured.** A client read a total of about 95K tokens, summed over 31 model calls, as a single 95K prompt.
- **Inference.** A client that budgets by `usage` needs to know it is a sum; per-call sizes are in Admin > Traces.

### 7. A failed answer must not look finished

- **Measured.** The client cut off by the restart got `finish_reason: "stop"` after the error chunk.
- **Inference.** OpenAI-style clients trust `finish_reason` and `[DONE]`. A stream that ends any other way than with a real answer has to end without them.

### 8. Asking a model to fix a failed check can change correct data

- **Measured, once.** Told that a stated total did not match the items, the model changed the total on its second try.
- **Inference.** A retry prompt that names the failed check invites the model to make the check pass, not to make the data right. Keep the source values and check the retry against them, or send the case to a person.

## What to improve next

Open ideas. None of them is decided or built.

- **Built-in tools for API calls.** A call without a `chat_id` that names no tools still gets the assistant's built-in tools; the core set, with the clock tool, is on unless the assistant turns it off (`builtinAllowed`, `internal/engine/toolloop.go`). Leaving them out by default for such calls would remove one source of loops, but some scripts may rely on the clock tool.
- **JSON and tools on Ollama.** One run cannot do both (`jsonTools`). The note there suggests running the tool rounds without `format` and asking once more with it.
- **Repeats the guard does not see.** It counts identical calls in a row only (`stuck` and `repeated`, `internal/engine/toolloop.go`): calls that alternate, change their arguments, or send the same arguments in another key order still run to the round cap.
- **Thinking for the closing call.** The closing call uses the run's own parameters (`request` in `loop`, `internal/engine/toolloop.go`), so a run with thinking off makes it with thinking off too. Lesson 3 hints that thinking helps there; one prompt is not enough to decide.
- **Say that usage is a sum.** The API reference ([compat/openwebui-api.md](compat/openwebui-api.md)) lists `usage` without saying it covers every round.

## Read more

- [Context management inside a run](context-management.md): the repeat guard, the closing call and their trace fields.
- [How Kera answers](how-it-answers.md#c-the-agent-loop): the agent loop as a diagram.
- [Open WebUI API compatibility](compat/openwebui-api.md): `response_format`, `tool_choice`, and what happens when a caller disconnects.
- [Durable runs](durable-runs.md): which runs survive a restart.
- [Run trace](run-trace.md): what each model and tool step records.
