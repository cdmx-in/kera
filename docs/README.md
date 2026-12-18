# Kera documentation

| Page | Read it to |
|---|---|
| [deploy.md](deploy.md) | Run Kera with Docker Compose: first start, signing in, models, config as code, HTTPS, backups, troubleshooting |
| [screenshots.md](screenshots.md) | See more screens: knowledge, assistants, Cowork tasks, scheduled tasks, pipelines |
| [litellm.md](litellm.md) | Put LiteLLM in front of your models and get per-user spend in Admin > Spend |
| [vllm-llamacpp.md](vllm-llamacpp.md) | Connect a vLLM server or a llama.cpp `llama-server` (start commands, connection presets, Compose profiles) and see what works there and what is Ollama only |
| [pages.md](pages.md) | Preview a web page or picture a model wrote beside the chat, with versions and download, links to a page for colleagues, and what a page cannot do (it has no network access) |
| [cowork.md](cowork.md) | Start a Cowork task with the New task wizard, schedule it, and try it first with a read-only test run |
| [evals.md](evals.md) | Score a model or assistant on your own questions (Admin > Evals), and compare two runs |
| [improver.md](improver.md) | Measure an assistant or the Cowork prompt and keep a proposed change only by a fixed rule on held-out questions (Admin > Improvement) |
| [distillation.md](distillation.md) | Have a teacher model answer questions, review the answers and export a training set, with held-out questions kept out and private questions sent only to local models (Admin > Distillation) |
| [finetuning.md](finetuning.md) | Train a small model on the kept examples of a distillation job with a trainer container you start on any GPU machine, test it in an assistant, and deploy it only after the verdict (Admin > Fine-tuning) |
| [pipelines.md](pipelines.md) | Keep a knowledge collection in sync with a folder, on a schedule, with a flow view of each run |
| [how-it-answers.md](how-it-answers.md) | See how a question is answered, from guardrails to retrieval to the tool loop, as diagrams with the settings that steer each step and where to look when one misbehaves (also in Admin > Help) |
| [guardrails.md](guardrails.md) | Set what is checked on every model call: personal data, prompt injection, blocklist, moderation |
| [source-check.md](source-check.md) | Switch on the note about cited statements to verify (off by default), and read what it measured and misses |
| [run-trace.md](run-trace.md) | See what each model round and tool call of a run cost (Admin > Traces), and choose where retrieved passages go in the prompt |
| [context-management.md](context-management.md) | Understand how a run stays inside the model's window, and how it recovers from failed calls, repeated calls and the round cap |
| [lessons-stuck-loop.md](lessons-stuck-loop.md) | Read what a local model stuck on one tool call taught us: what we measured, what changed in v1.4.0, and what is still open |
| [durable-runs.md](durable-runs.md) | See what happens to a running reply or task when Kera restarts: what resumes, which tool calls are not repeated, how questions wait, and the limits |
| [integrations.md](integrations.md) | Scheduled directory sync from Google Workspace, and how to write another integration |
| [retrieval.md](retrieval.md) | Understand how knowledge search ranks and returns passages, which settings change it, and what an upgrade needs (`kera reindex --heads`, prefixes) |
| [audit.md](audit.md) | See what the audit log records and leaves out, how long it keeps events, and how to export them |
| [comparison.md](comparison.md) | See how Kera differs from Open WebUI, LibreChat, AnythingLLM and Onyx, with sources and a date |
| [compat/openwebui-api.md](compat/openwebui-api.md) | Look up the HTTP routes Kera serves, including the Open WebUI-compatible subset |

Helper services have their own READMEs: [document extraction](../sidecars/extract/README.md) (part of the Compose stack), [reranking](../sidecars/rerank/README.md) and [Cowork desktop](../sidecars/desktop/README.md) (optional).

For contributors: [CONTRIBUTING.md](../CONTRIBUTING.md) (rules and places to start), [AGENTS.md](../AGENTS.md) (code layout and conventions, for people and coding agents), [SECURITY.md](../SECURITY.md).
