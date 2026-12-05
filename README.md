<div align="center">

<img src="docs/images/banner.svg" alt="Kera: a self-hosted AI workspace for teams. Chat, knowledge, tools, Cowork tasks, scheduled tasks, pipelines and evals." width="900">

<br>

**Self-hosted AI workspace for teams.**<br>
Chat is the front door. Behind it: knowledge search, tools, tasks that run on a schedule, pipelines that keep knowledge current, evals that measure your assistants, and training sets and fine-tuning for a small model of your own. One Go binary and Postgres. Ollama or any OpenAI-compatible model. Apache-2.0.

[![ci](https://github.com/cdmx-in/kera/actions/workflows/ci.yml/badge.svg)](https://github.com/cdmx-in/kera/actions/workflows/ci.yml)
[![License: Apache-2.0](docs/images/badge-license.svg)](LICENSE)
[![Go](docs/images/badge-go.svg)](go.mod)
[![Postgres](docs/images/badge-postgres.svg)](https://github.com/pgvector/pgvector)
[![Docker image](docs/images/badge-docker.svg)](https://github.com/cdmx-in/kera/pkgs/container/kera)

[🚀 Quick start](#quick-start) · [🧭 More than a chat](#more-than-a-chat) · [💡 Why Kera](#why-kera) · [⚖️ Comparison](docs/comparison.md) · [✨ Features](#features) · [📈 Evals and Improvement](#evals-and-improvement) · [📸 Screenshots](#screenshots) · [🧩 Architecture](#architecture) · [🔎 How it answers](#how-it-answers) · [🔍 Source check](#source-check) · [📚 Docs](docs/README.md) · [💬 Discussions](https://github.com/cdmx-in/kera/discussions)

</div>

<p align="center">
  <img src="docs/images/demo.gif" alt="Animated demo: an assistant searches a knowledge collection and answers with cited sources, then the Cowork task list with a finished task and its output file, the scheduled tasks with one failed run, and the admin settings tabs" width="860">
</p>

Kera is a self-hosted AI workspace for a team or a company. It starts as a chat: one place to talk to local and hosted models, with sign-in, groups and access control. Around the chat are the parts that make it useful for work: knowledge search over your own documents, tools, Cowork tasks in which the model drives a sandboxed desktop, scheduled tasks, pipelines that keep knowledge in sync, evals and an improvement loop that change an assistant by numbers, distillation that turns a strong model's answers into a training set, and fine-tuning that trains a small model on it, on a GPU you provide. The data stays in your own Postgres. It runs CodeMax's own internal AI workspace in production every day.

It is for a team that wants its own AI workspace on its own server, with sign-in, groups, access control, an audit trail and spend per person. It is not a desktop or mobile app, and the interface is in English only (see [Status and limits](#status-and-limits)).

<a id="more-than-a-chat"></a>
## 🧭 More than a chat

Chat is where people start. This is what the rest of Kera is for. Nothing here is needed to use the chat, and each part has its own page or setting.

| You want to | Kera has |
|---|---|
| Answer from your own documents | **Knowledge**: hybrid search with optional reranking over PDF, Office, text, HTML and spreadsheet uploads (OCR for scans), with cited sources and an optional [source check](#source-check). |
| Let the model do a job, not just answer | **Cowork**, where the model drives a sandboxed Linux desktop while you watch; **scheduled tasks** that run as you; and OpenAPI and MCP **tools** with per-user sign-in ([docs/cowork.md](docs/cowork.md)). Tasks carry on after a restart ([durable runs](docs/durable-runs.md)). |
| Keep knowledge current without babysitting it | **Pipelines**: a script of yours, or one Kera runs, keeps a collection equal to a folder or system elsewhere, shown step by step ([docs/pipelines.md](docs/pipelines.md)). |
| Know whether an assistant got better | **Evals** score answers on your own questions ([docs/evals.md](docs/evals.md)); **Improvement** keeps a proposed change only if it measures better on held-out questions, after you approve it ([docs/improver.md](docs/improver.md)). |
| Make a small model of your own | **Distillation**: a teacher answers your questions, you review the answers, and the kept ones export as a chat training set; held-out questions stay out ([docs/distillation.md](docs/distillation.md)). **Fine-tuning** then trains a small model on that set with a container you start on any GPU machine; Kera registers it hidden, tests it on held-out questions inside an assistant, and only your Deploy makes it available ([docs/finetuning.md](docs/finetuning.md)). |
| Run it safely for a whole team | Groups and access grants, [guardrails](#guardrails) on model calls, an audit log and spend per person ([docs/audit.md](docs/audit.md)). |

<a id="durable-runs"></a>
## ♻️ Durable runs

Restart the server in the middle of a task and the task carries on from where it was. This needs only Postgres: no Redis, no workflow server, no Python runtime.

- **Deploys and crashes.** A reply in a saved chat or a Cowork task goes on from its last checkpoint: at once after a clean restart, within about 40 seconds after a crash once Kera is back.
- **No blind repeats.** A clean stop first gives open tool calls up to 20 seconds to finish. If a call was still in flight: one that only reads is made again; one that may have changed something is not repeated, and the assistant is told the outcome is unknown.
- **Questions survive restarts.** When the assistant asks you something in a saved chat, the question waits in the database, with nothing held in memory.

Durable runs are in v1.4.0 and later.

<p align="center">
  <img src="docs/images/durable-restart.gif" alt="Animated recording: a Cowork task is creating a release ticket when the Kera server gets a stop signal. The open call finishes, the server exits and the page says Kera is temporarily unavailable. After the server starts again the task goes on, checks the build, posts an announcement and finishes. The tool server's count stays at one ticket and one announcement." width="860">
</p>

<sub>A real recording, in real time, of a scratch install with made-up data and a scripted model. What resumes and what does not: [docs/durable-runs.md](docs/durable-runs.md).</sub>

<a id="quick-start"></a>
## 🚀 Quick start

With Docker (Compose v2):

```sh
git clone https://github.com/cdmx-in/kera.git && cd kera/deploy
KERA_ADMIN_EMAIL=you@example.com ./init.sh    # writes .env with random secrets, prints your password once
docker compose up -d
```

Open http://localhost:8080 and sign in with that email and the printed password; add the others in Admin > Users. Then delete the two `KERA_ADMIN_` lines from `.env`.

The compose file expects Ollama on the host at port 11434. No Ollama? Run `./init.sh ollama` instead (about 6 GB to download once); `./init.sh ollama litellm` also puts [LiteLLM](docs/litellm.md) in front of your models. PDF and office uploads and OCR of scans work with no further step.

Passwords and single sign-on, profiles, images, [what needs another service](docs/deploy.md#what-works-out-of-the-box), HTTPS, backups and troubleshooting: [docs/deploy.md](docs/deploy.md). Building from source: [CONTRIBUTING.md](CONTRIBUTING.md#build-and-run-from-source).

<a id="evals-and-improvement"></a>
## 📈 Evals and Improvement

Two admin pages for changing an assistant by numbers instead of impressions.

- **Evals** (since v1.8.0). Run your own questions against a model or assistant, score the answers by the facts they must contain and, if you like, by a judge model, and compare two runs. A run is not stored as a chat, and tools that may change things are not offered. Since v1.10.0 you can check the judge: grade a sample of its answers without seeing its grades, and Kera shows how far you agree (Cohen's kappa) ([docs/evals.md](docs/evals.md)).
- **Improvement** (since v1.9.0). A round measures an assistant, or the Cowork prompt, and a model proposes new instructions (and, if you allow it, another base model or reasoning effort). Since v1.10.0 a step-by-step page sets up what to improve, its questions and the rule. You approve or reject the proposal; an approved version is kept only if a fixed rule finds it better on held-out questions that the proposal was not made from ([docs/improver.md](docs/improver.md)).

What Improvement does not do: it does not start a round by itself or try a change you have not approved, change knowledge or tools, or improve scheduled tasks or pipelines. It cannot measure an assistant with a tool that may change things, and it does not write what a config file manages. With a small question set it only sees large changes. A hosted judge or improver model receives answers, so that text leaves your servers. We have not yet tried it with a real model, so we show no quality results.

<p align="center">
  <img src="docs/images/improvement.gif" alt="Animated screens of one Improvement round on a scratch install with made-up data and a scripted model. An assistant, Acme help desk, has twelve questions. After Start round the current version scores 50 on the judge grade and on facts found, for both dev and held-out questions. A proposal appears as a diff that adds two rules to the instructions, with Reject and Approve buttons. After approval the new version scores 100 on dev and 83.3 on held-out questions and is marked kept, current and live." width="860">
</p>

<sub>Real screens of a scratch install, waits cut. The data is made up and one script plays the model, the judge and the improver: the scores show how the page works, not what a model gains.</sub>

<a id="why-kera"></a>
## 💡 Why Kera

- 🪶 **Small to run.** One Go binary and Postgres with pgvector, plus two small services in the Compose stack: one reads documents, one runs pipeline scripts. There is no Redis, vector database, document store or queue to look after, and the binary has nine direct Go dependencies. Measured idle on a small stack: Kera about 20 MB of memory (more for a moment during a burst of sign-ins), its Postgres about 50 MB, the document service about 33 MB, the pipeline runner about 30 MB ([docs/deploy.md](docs/deploy.md#what-it-needs)).
- 🏠 **Local first.** Ollama models are first-class, [vLLM and llama.cpp](docs/vllm-llamacpp.md) have connection presets, and any OpenAI-compatible endpoint works too, including the Responses API.
- 👥 **Built for teams.** Email and password, Google or any OIDC sign-in, groups, per-resource access grants, personal API keys, and a directory sync from Google Workspace.
- 🛡️ **Guardrails and spend in the base install.** One guard sits on model calls (local models are exempt until you turn that off): personal-data redaction or blocking, prompt-injection and blocklist checks, optional moderation, and an audit trail that never stores the matched text. With the `litellm` profile, Admin > Spend shows one row per person.
- 🔄 **Knowledge that stays current.** Pipelines keep a knowledge collection equal to a folder that lives somewhere else, on your schedule, and show every run as a flow of steps with logs and errors. A file is replaced only after its new version is indexed.
- 🔓 **Open.** Apache-2.0 with no branding clause and no tenant limits. Plugins and tools are HTTP services (OpenAPI or MCP), not code loaded into the server.

How it differs from Open WebUI, LibreChat, AnythingLLM and Onyx, row by row and with sources, is in [docs/comparison.md](docs/comparison.md). Most of the features below exist in those projects too; the difference is the footprint, the licence, and having guardrails, spend and knowledge sync in the base install. If you want one container and no database, some of them start with less than Kera does.

<a id="features"></a>
## ✨ Features

**Chat and teams**

- 💬 **Chat.** Streaming Markdown, maths, Mermaid diagrams, token counts, thumbs up/down, Markdown export, folders, archive, temporary chats, slash-command prompts, and dictation that runs on the device.
- 👥 **Team management.** Email and password, Google or OIDC sign-in, groups, access grants, personal API keys, and an OpenAI-compatible API plus a subset of the Open WebUI one ([docs/compat](docs/compat/openwebui-api.md)).
- 🤖 **Assistants.** Model presets with their own prompt, tools, knowledge and skills, managed in a workspace or as config (`kera apply -f config.yaml`).
- 🧠 **Memory.** Automatic memory capture, which users manage in Settings.
- 🎨 **Branding.** Your own name, logos and colours.

**Knowledge and tools**

- 📚 **Knowledge.** Hybrid search (vectors plus full text) with optional reranking. PDF, DOCX, PPTX, ODT, text, HTML and spreadsheet uploads, with OCR of scanned PDFs.
- 🧰 **Tools.** OpenAPI and MCP tool servers, with per-user OAuth for services like Google Sheets, Gmail and Docs. Built-in web search (SearXNG, Brave or DuckDuckGo).
- 🧪 **Code interpreter.** With a Jupyter server, runs Python, Node.js, TypeScript, Bash, PHP, Ruby, Go, Java and R, and returns the files and images the code creates.
- 🔗 **Integrations.** Scheduled directory sync from Google Workspace ([docs/integrations.md](docs/integrations.md)).

**Work that runs on its own**

- 🖥️ **Cowork.** A task mode in which the model drives a sandboxed Linux desktop (browser and shell). You watch it live and can take over at any time.
- ⏰ **Scheduled tasks.** A wizard saves a Cowork task with a timetable, with a read-only test run first; it runs as you, with your connected apps ([docs/cowork.md](docs/cowork.md)).
- ♻️ **Durable runs.** Replies and tasks go on after a restart or a crash ([docs/durable-runs.md](docs/durable-runs.md)).
- 🔄 **Pipelines.** Keep a knowledge collection in sync with a source, from your own script ([docs/pipelines.md](docs/pipelines.md)) or one that [Kera runs](docs/kera-run-pipelines.md), with each run shown step by step. Example: [your merged pull requests as a collection](examples/pipelines/git-history/README.md).

**Measure and improve**

- 📈 **Evals.** Score a model or assistant on your own questions and compare runs ([docs/evals.md](docs/evals.md)).
- 🔁 **Improvement.** A proposed prompt change is kept only if it measures better on held-out questions, after you approve it ([docs/improver.md](docs/improver.md)).
- 🧪 **Distillation.** A teacher model answers your questions, you review the answers, and the kept ones export as a chat training set; held-out eval questions are kept out and a private job only uses local models as teacher and judge ([docs/distillation.md](docs/distillation.md)).
- 🎛️ **Fine-tuning.** Train a small model on a distillation dataset with a container you start with one pasted command on any GPU machine; Kera registers it hidden in Ollama, tests it inside an assistant on held-out questions, and offers Deploy only after the verdict. New in v1.12.0: the whole path is tested with a stand-in trainer, but real training on a GPU has not been run yet ([status](docs/finetuning.md#fine-tuning)).

**Safety and admin**

- 🛡️ **Guardrails.** Personal-data, prompt-injection, blocklist and moderation checks on model calls; local models are exempt by default ([see below](#guardrails)).
- 🔍 **Source check (off by default).** Notes cited numbers and codes that are not in the cited passage ([see below](#source-check)).
- 🧾 **Audit log.** Who did what and when, with filters, CSV export and retention ([docs/audit.md](docs/audit.md)).
- 🆕 **What's new.** After an update, each person sees once what is new for them (the account menu opens it again).

<a id="screenshots"></a>
## 📸 Screenshots

The screenshots follow your light or dark theme. They show a demo workspace for a made-up company.

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.png">
        <img src="docs/images/chat-light.png" alt="A chat in which the assistant searched the product docs, then answered with a heading, bullets, a table, numbered citations and a sources button" width="100%">
      </picture>
      <br>
      <sub><b>Chat.</b> The assistant searches the knowledge, answers in Markdown and cites its sources.</sub>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/cowork-task-dark.png">
        <img src="docs/images/cowork-task-light.png" alt="A finished Cowork task with its expanded step timeline and the Markdown file it produced in the Outputs panel" width="100%">
      </picture>
      <br>
      <sub><b>A finished task.</b> Its steps, its report and the file it produced.</sub>
    </td>
  </tr>
</table>

More: [admin settings, knowledge, assistants, Cowork tasks, scheduled tasks and pipelines](docs/screenshots.md), and [pipelines in pictures](docs/pipelines.md#pipelines-in-pictures).

<a id="architecture"></a>
## 🧩 Architecture

<p align="center">
  <img src="docs/images/architecture.svg" alt="Architecture: clients talk to one Kera binary with guardrails, a chat engine, tools and skills, knowledge search, an admin console and Cowork tasks. Kera uses Postgres with pgvector, model servers, tool servers and sidecars for code, desktop and document extraction." width="900">
</p>

Only Postgres is required. The sidecars (document extraction, reranking, code sandbox, Cowork desktop) are HTTP services: the Compose stack starts the document extraction one for you, along with a [runner](docs/kera-run-pipelines.md) for pipeline scripts, and you start the others when you need them; [this table](docs/deploy.md#what-works-out-of-the-box) says which feature needs which.

<a id="how-it-answers"></a>
## 🔎 How it answers

From your message to the saved reply, in the numbered steps of **Admin > Help**. The amber blocks are the guardrails and the violet one is the model call; what is inside the dashed frame repeats in every round of the tool loop.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/how-it-answers-flow-dark.svg">
    <img src="docs/images/how-it-answers-flow-light.svg" alt="The flow from a message to the saved reply in twelve numbered steps: the message and context are prepared, the knowledge mode chooses between retrieving passages, using whole documents or adding nothing, then a loop of guardrails, model call, tool calls and fitting the prompt to the window repeats every round until the model answers, and the cited answer is scanned by the guardrails, saved and traced" width="880">
  </picture>
</p>

[docs/how-it-answers.md](docs/how-it-answers.md) has the retrieval and tool loop diagrams, the settings behind each box, a worked example and what to try when something misbehaves. How a run outlives a restart: [durable runs](docs/durable-runs.md#how-it-works).

<a id="source-check"></a>
## 🔍 Source check

Off by default. Switched on for an assistant, it lists under a reply the statements whose numbers or codes are not in the passage they cite. It never blocks or rewrites a reply. In our test on made-up documents it found **none of the 18 mistakes the model made by itself**, so no note does not mean a reply was verified. Measurements, limits and the optional sidecar: [docs/source-check.md](docs/source-check.md).

<a id="configuration"></a>
## ⚙️ Configuration

A few [environment variables](docs/deploy.md#environment-variables) start the server; `KERA_DATABASE_URL` and `KERA_SECRET_KEY` are required. Everything else (connections, sign-in providers, branding, guardrails, tool servers) is set in the admin console, or as code with `kera apply -f config.yaml`.

<a id="guardrails"></a>
## 🛡️ Guardrails

Calls to a model server (chats, background tasks, memory, embeddings) go through one guard: personal data (log, redact or block), prompt-injection phrases, a blocklist and optional moderation. Events are recorded without the matched text. Calls to local models (Ollama, or a vLLM or llama.cpp connection marked local) skip it by default (`guardrails.local_exempt`). Settings and modes: [docs/guardrails.md](docs/guardrails.md).

<a id="status-and-limits"></a>
## 🧭 Status and limits

Kera is young: v1.0.0 was released on 2026-11-21. Schema migrations run on start and only move forward, so keep a `pg_dump` before upgrading ([docs/deploy.md](docs/deploy.md#ports-data-backup)). Things to know before you choose it:

- Sign-in is by email and password, Google or generic OIDC.
- The web interface is in English only.
- The default stack runs four services: Kera, Postgres, the document extraction service and the pipeline runner. Reranking, the code interpreter's Jupyter server and the Cowork desktop are separate services (see [what needs what](docs/deploy.md#what-works-out-of-the-box)). OCR reads English until you add languages to the extraction image.
- Scheduled Cowork tasks are off for non-admin users until you turn on `features.cowork_schedule`.
- The quick start expects a model server. Small CPU-only models are slow; add a GPU or point Kera at a hosted model.
- On Ollama, a request for a JSON answer (`response_format`) runs without tools: in JSON mode Ollama stops tool calls without saying so, and the model makes up what a tool would have told it. A request whose answer needs tools (its own `tools`, a tool server, web search or code execution) is refused with `unsupported_response_format`, unless it sends `tool_choice: "none"`.
- Running more than one Kera instance is not supported yet. Among other things, live token streaming does not cross instances.
- Durable runs have [limits](docs/durable-runs.md#limits): only saved chats resume, and a tool call that may have changed something is not repeated.

Found a gap that is not listed here? [Open an issue](https://github.com/cdmx-in/kera/issues/new/choose) or start a [discussion](https://github.com/cdmx-in/kera/discussions).

<a id="documentation"></a>
<a id="layout"></a>
## 📚 Documentation

[docs/README.md](docs/README.md) is the index. Where the code lives: [CONTRIBUTING.md](CONTRIBUTING.md#layout).

<a id="community"></a>
<a id="contributing"></a>
## 🤝 Community and contributing

Questions and ideas go to [GitHub Discussions](https://github.com/cdmx-in/kera/discussions), bugs to [issues](https://github.com/cdmx-in/kera/issues/new/choose); a star helps others find Kera. Pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md) has the rules (DCO sign-off, clean-room rule) and places to start. Report security problems privately as described in [SECURITY.md](SECURITY.md).

<a id="license"></a>
## 📄 License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Built and maintained by [CodeMax IT Solutions Pvt. Ltd.](https://cdmx.in)
