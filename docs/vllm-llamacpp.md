# vLLM and llama.cpp

Kera talks to a vLLM server or a llama.cpp `llama-server` through its OpenAI-compatible connection kind. You do not need a separate kind: add a connection, pick **vLLM** or **llama.cpp** under **Start from**, and the connection carries a `backend` option that switches on what these two servers need. Chat, tools, streaming, embeddings, Evals and Distillation work on them as on Ollama. Fine-tuning does not (see the table).

Neither server was run against Kera for this page: the request and response shapes come from the vendors' documentation, and Kera's tests use fake servers that answer in those shapes. Try it with your own server and model before you rely on it, and tell us what differs.

## The connection

In **Admin > Settings > Connections > Add connection**, choose **Start from**: **vLLM** or **llama.cpp (llama-server)**. Change the URL to where the server listens, add an API key if you started the server with one, and press **Test**: it lists the models the server reports.

The same as config as code (`kera apply`):

```yaml
connections:
  - id: vllm
    kind: openai
    url: http://gpu-box:8000/v1
    api_key: ${VLLM_API_KEY}     # only if the server runs with --api-key
    backend: vllm                # or: llamacpp
    local: true                  # the server is yours, see below
```

| Option | What it does |
|---|---|
| `backend: vllm` or `llamacpp` | Sends `top_k`, `min_p` and `repeat_penalty` (as `repetition_penalty` for vLLM), turns "thinking off" into `chat_template_kwargs.enable_thinking: false`, passes a model's own `chat_template_kwargs` through, and reads the context window from the server (vLLM: `max_model_len` in `/v1/models`; llama-server: `n_ctx` in `/props`). Leave it out for OpenAI, LiteLLM or any gateway: they can answer 400 to fields they do not know. |
| `local: true` | Treats the models like Ollama's: the local lock, memory (`chat.memory.local_only`), the local task model, local-only tool servers, the guardrails exemption for local models (`guardrails.local_exempt`) and the "local" side of Distillation apply. Turn it on only when the server is on your own hardware. |
| `embedding: true` | Every model on the connection is an embedding model: offered for knowledge search, not for chat. Use it for a server that serves only an embedding model. |

Neither server says which of its models is an embedding model. Kera guesses from names containing `embed` or `rerank` and otherwise treats a model as a chat model, so a model such as `BAAI/bge-m3` needs `embedding: true` on its own connection (run one server per embedding model; both servers serve a single model per process).

## Start vLLM

```bash
vllm serve Qwen/Qwen3-8B \
  --served-model-name local-model \
  --max-model-len 16384 \
  --enable-auto-tool-choice --tool-call-parser hermes \
  --reasoning-parser qwen3 \
  --api-key "$VLLM_API_KEY"
```

- `--enable-auto-tool-choice` and `--tool-call-parser` are required for tools. Without them vLLM answers 400 to a request that carries tools. The parser depends on the model; the list is in vLLM's Tool Calling page. Some models also need `--chat-template`.
- `--reasoning-parser` makes vLLM return the thinking in a separate `reasoning` field, which Kera shows as the model's reasoning (older versions call it `reasoning_content`; Kera reads both). Without it the thinking arrives inside the answer. The parser name depends on the model (vLLM's Reasoning Outputs page).
- `--served-model-name` sets the name Kera shows and sends. Use a fixed name such as `local-model` so assistants built on it survive a change of model. Without it the name is the model's path or Hugging Face id.
- `--max-model-len` sets the longest prompt plus answer. Kera reads it and keeps prompts inside it (compaction, clearing old tool results). A model longer than the GPU's memory allows needs a smaller value.
- `--api-key` only protects the `/v1` endpoints. Do not publish the port; put the server on a private network or behind a proxy.
- Embeddings: `vllm serve BAAI/bge-m3 --api-key ...` serves `/v1/embeddings` for models vLLM recognises as embedding models; for others add `--runner pooling` or `--convert embed` (vLLM's pooling models page). Add the server as its own connection with `embedding: true`, then choose it under Admin > Settings > Retrieval.
- Images: use a vision-language model; Kera sends images as `image_url` parts.

## Start llama-server

```bash
llama-server -hf ggml-org/gemma-3-1b-it-GGUF \
  --alias local-model \
  -c 8192 \
  --jinja \
  --host 0.0.0.0 --port 8080 \
  --api-key "$LLAMA_API_KEY"
```

- `--jinja` is needed for tool calls (newer builds have it on by default). The model's chat template decides how tool calls are written; if tools misbehave, try `--chat-template-file` with a tool-capable template (llama.cpp's Function calling page).
- `--alias` sets the model name. Without it the name is the path of the GGUF file.
- `-c` is the context size. `0` takes the model's trained size, which can need far more memory than you have. Kera reads the size the server runs with from `/props` and keeps prompts inside it. With several slots (`-np`) check that `/props` reports the size one request can use; if it does not, set `params.context_window` on the model.
- Thinking models: the default `--reasoning-format` puts the thinking in `reasoning_content`, which Kera shows as reasoning. `--reasoning off` turns thinking off for the server.
- Embeddings: `llama-server -m embedding-model.gguf --embedding --pooling mean --alias embed`. Add it as its own connection with `embedding: true`.
- `--api-key` does not protect `/health`. Do not publish the port.
- A server that is still loading answers 503 "Loading model". Kera retries a failed call twice (after 1 and 2 seconds, `chat.model_retries`), so a chat started during a long load fails. Start the model before you use it.
- Router mode (llama-server started without a model, `--models-dir`) lists several models. Kera lists them all but does not know their windows: set `params.context_window` on the ones you use.

## Compose profiles

`docker compose` in `deploy/` has two opt-in profiles that start the server and connect Kera to it, in the style of the `ollama` and `litellm` profiles:

```bash
./init.sh llamacpp          # llama-server on CPU with a small model (downloaded once)
./init.sh vllm              # vLLM with one model; needs an NVIDIA GPU
docker compose up -d
```

- `llamacpp` runs `ghcr.io/ggml-org/llama.cpp:server` with `LLAMACPP_MODEL` (default `ggml-org/gemma-3-1b-it-GGUF`) on the CPU. For a GPU use the `:server-cuda` image, add `--n-gpu-layers 99` and a device reservation like the one in the vllm service.
- `vllm` runs `vllm/vllm-openai:latest` with `VLLM_MODEL` (default `Qwen/Qwen3-8B`). The service holds a reservation for one NVIDIA GPU, so it needs the NVIDIA container toolkit and a free GPU; nothing reserves a GPU unless you enable the profile. The tool and reasoning parsers in the compose file fit Qwen3: change them with the model.
- Both name the served model `local-model`, publish no port (only Kera reaches them) and apply `deploy/vllm/kera.yaml` or `deploy/llamacpp/kera.yaml` once at start.

## What works, and what is Ollama only

| | vLLM | llama-server | Notes |
|---|---|---|---|
| Chat, streaming, usage counts | works | works | Kera sends `stream_options.include_usage`. |
| Tools (function calls) | works with the flags above | works with `--jinja` | The server needs the right parser or template for the model. |
| Forced tool use (`tool_choice` required or a named tool) | documented by vLLM | not checked | Ollama refuses these; Kera does not on these servers. |
| Reasoning shown separately | `--reasoning-parser` | default format | Fields `reasoning` and `reasoning_content` are both read. |
| Thinking off for background tasks | via `enable_thinking` | via `enable_thinking` | Only for templates that read it. |
| JSON answers (`response_format`) | passed on | passed on | Unlike Ollama, JSON mode and tools can be used in the same run. Whether a given server version enforces `json_schema` was not checked. |
| Knowledge search embeddings | `/v1/embeddings` | `/v1/embeddings` | Needs a pooling/embedding model (see above). |
| Context window | read from `/v1/models` | read from `/props` | Else `params.context_window`, else the assumed window (16,000 tokens for local models, 120,000 otherwise). |
| Cached prompt tokens | only with `--enable-prompt-tokens-details` | reported | Shown in traces when the server says it. |
| Evals, Distillation, Improvement, Cowork | works | works | A `local: true` connection counts as local for Distillation's private questions. |
| Moderation (guardrails) | not served | not served | Needs a `/v1/moderations` endpoint. |
| `keep_alive`, `num_ctx`, model pull, delete, create | no | no | Ollama only; Kera does not send them to these servers. |
| Fine-tuning | no | no | The result is registered in Ollama only. Train on the dataset, register in Ollama, and run that model through an Ollama connection. |

## If something fails

| Symptom | Cause |
|---|---|
| 400 "auto tool choice requires --enable-auto-tool-choice and --tool-call-parser" (vLLM) | Start vLLM with both flags. |
| Tool calls come back as text in the answer | Wrong parser (vLLM) or template (llama-server) for the model. |
| 400 "maximum context length" / "exceeds the available context size" | The prompt is longer than the server's window. Kera shortens it and tries once more; raise `--max-model-len` or `-c`, or set `params.context_window` so Kera plans for it. |
| The model list shows a file path | Start llama-server with `--alias` (or vLLM with `--served-model-name`). |
| An embedding model appears in the chat picker | Put it on its own connection with `embedding: true`. |
| 401 from the server | The API key on the connection does not match `--api-key`. |
| 503 | llama-server is still loading the model; wait and test again. |

Sources: vLLM [OpenAI-compatible server](https://docs.vllm.ai/en/latest/serving/online_serving/openai_compatible_server/), [Tool Calling](https://docs.vllm.ai/en/latest/features/tool_calling/), [Reasoning Outputs](https://docs.vllm.ai/en/latest/features/reasoning_outputs/); llama.cpp [server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) and [Function calling](https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md).
