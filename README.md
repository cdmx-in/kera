<div align="center">

<img src="docs/images/banner.svg" alt="Kera: a self-hosted AI chat for teams" width="900">

<br>

**Self-hosted AI chat for teams.**<br>
One Go binary and Postgres. Ollama or any OpenAI-compatible model, knowledge search, MCP tools, guardrails and per-user spend. Apache-2.0.

[![ci](https://github.com/cdmx-in/kera/actions/workflows/ci.yml/badge.svg)](https://github.com/cdmx-in/kera/actions/workflows/ci.yml)
[![License: Apache-2.0](docs/images/badge-license.svg)](LICENSE)
[![Go](docs/images/badge-go.svg)](go.mod)
[![Postgres](docs/images/badge-postgres.svg)](https://github.com/pgvector/pgvector)
[![Docker image](docs/images/badge-docker.svg)](https://github.com/cdmx-in/kera/pkgs/container/kera)

[🚀 Quick start](#quick-start) · [💡 Why Kera](#why-kera) · [⚖️ Comparison](docs/comparison.md) · [✨ Features](#features) · [📸 Screenshots](#screenshots) · [🧩 Architecture](#architecture) · [🔎 How it answers](#how-it-answers) · [🔍 Source check](#source-check) · [📚 Docs](docs/README.md) · [💬 Discussions](https://github.com/cdmx-in/kera/discussions)

</div>

<p align="center">
  <img src="docs/images/demo.gif" alt="Animated demo: an assistant searches a knowledge collection and answers with cited sources, then the Cowork task list with a finished task and its output file, the scheduled tasks with one failed run, and the admin settings tabs" width="860">
</p>

Kera is a self-hosted AI chat for a team or a company. People get one place to chat with local and hosted models, search company knowledge, run tools and scheduled tasks, and the data stays in your own Postgres. It runs CodeMax's own internal AI workspace in production every day.

It is for a team that wants its own AI chat on its own server, with sign-in, groups, access control, an audit trail and spend per person. It is not a desktop or mobile app, and the interface is in English only (see [Status and limits](#status-and-limits)).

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

Open http://localhost:8080 and sign in with that email and the printed password. That is the first admin; add the others in Admin > Users (email, name, role, initial password), and everyone can change their own password under Settings > Account. After the first start, delete the two `KERA_ADMIN_` lines from `.env`: Kera uses them only while it has no users. Lost the password? `docker compose exec kera kera user login-link you@example.com` prints a one-time sign-in link (it needs shell access to the server, so it is safe). For a team, add a Google or OIDC provider in Admin > Settings; password sign-in then switches itself off unless you keep it on. Details and the risks of a password in `.env`: [docs/deploy.md](docs/deploy.md).

The compose file expects Ollama on the host at port 11434. No Ollama? Name the profile in the first command, `KERA_ADMIN_EMAIL=you@example.com ./init.sh ollama`, and the stack gets an Ollama server with a small chat and embedding model (about 6 GB to download once). Want [LiteLLM](docs/litellm.md) in front of your models, with the spend log wired to Admin > Spend? `./init.sh ollama litellm`. `init.sh` writes `.env` once and leaves an existing one alone. HTTPS, backups and troubleshooting: [docs/deploy.md](docs/deploy.md).

The stack also runs the [extraction service](sidecars/extract/README.md) next to Kera and points Kera at it, so PDF, DOCX, PPTX and ODT uploads and OCR of scanned pages work with no further step. It costs about 33 MB of memory and an image download of about 113 MB; [docs/deploy.md](docs/deploy.md#document-extraction) says how to turn it off or add OCR languages.

Compose pulls the Kera image from `ghcr.io/cdmx-in/kera`. From v1.4.0 the same multi-arch image is also on [Docker Hub](https://hub.docker.com/r/cdmx1/kera) as `docker.io/cdmx1/kera`: to pull it from there, add `KERA_IMAGE=docker.io/cdmx1/kera:latest` to `.env`. The `extract` and `runner` images are on GHCR only.

What the quick start gives you, and what needs another service:

| Works after the quick start | Needs a service you start yourself |
|---|---|
| Chat with Ollama or any OpenAI-compatible model, Markdown, citations, folders, temporary chats | Reranking: the [rerank sidecar](sidecars/rerank/README.md) |
| Knowledge from PDF, DOCX, PPTX, ODT, text, HTML and spreadsheet files, OCR of scanned pages (English; more languages are an image rebuild), hybrid search, groups and access grants, guardrails, config as code | Code interpreter: a Jupyter server you run, set in `code_interpreter.url` |
| Web search (DuckDuckGo by default; SearXNG with `./init.sh searxng`, or Brave, in settings), OpenAPI and MCP tool servers, pipelines, directory sync | Cowork tasks that drive a desktop: the [desktop sidecar](sidecars/desktop/README.md). Scheduled Cowork tasks are on for admins and off for other users until you turn on `features.cowork_schedule` |
| Spend per user with `./init.sh litellm` | A model check of citations: the [grounding sidecar](sidecars/grounding/README.md) |

From source (Go 1.26, Node 24, pnpm):

```sh
make testdb                       # Postgres 18 + pgvector on 127.0.0.1:55432
export KERA_DATABASE_URL=postgres://kera:kera-test@127.0.0.1:55432/kera?sslmode=disable
export KERA_SECRET_KEY=$(openssl rand -hex 32)
make build && ./kera serve        # http://localhost:8080
```

Run the tests with `make test`. The database tests use the `testdb` container.

<a id="why-kera"></a>
## 💡 Why Kera

- 🪶 **Small to run.** One Go binary and Postgres with pgvector, plus two small services in the Compose stack: one reads documents, one runs pipeline scripts. There is no Redis, vector database, document store or queue to look after, and the binary has nine direct Go dependencies. Measured idle on a small stack: Kera about 20 MB of memory (more for a moment during a burst of sign-ins), its Postgres about 50 MB, the document service about 33 MB, the pipeline runner about 30 MB ([docs/deploy.md](docs/deploy.md#what-it-needs)).
- 🏠 **Local first.** Ollama models are first-class, and any OpenAI-compatible endpoint works too, including the Responses API.
- 👥 **Built for teams.** Email and password, Google or any OIDC sign-in, groups, per-resource access grants, personal API keys, and a directory sync from Google Workspace.
- 🛡️ **Guardrails and spend in the base install.** Every model call passes one guard: personal-data redaction or blocking, prompt-injection and blocklist checks, optional moderation, and an audit trail that never stores the matched text. With the `litellm` profile, Admin > Spend shows one row per person.
- 🔄 **Knowledge that stays current.** Pipelines keep a knowledge collection equal to a folder that lives somewhere else, on your schedule, and show every run as a flow of steps with logs and errors. A file is replaced only after its new version is indexed.
- 🔓 **Open.** Apache-2.0 with no branding clause and no tenant limits. Plugins and tools are HTTP services (OpenAPI or MCP), not code loaded into the server.

How it differs from Open WebUI, LibreChat, AnythingLLM and Onyx, row by row and with sources, is in [docs/comparison.md](docs/comparison.md). Most of the features below exist in those projects too; the difference is the footprint, the licence, and having guardrails, spend and knowledge sync in the base install. If you want one container and no database, some of them start with less than Kera does.

<a id="features"></a>
## ✨ Features

- 💬 **Chat.** Streaming Markdown, maths, Mermaid diagrams, token counts, thumbs up/down, Markdown export, folders, archive, temporary chats, slash-command prompts, and dictation that runs on the device.
- 👥 **Team management.** Email and password, Google or any OIDC sign-in, groups, per-resource access grants, personal API keys, and an OpenAI-compatible API that takes `response_format` for JSON answers and `tool_choice`, whose `"none"` also turns off the assistant's built-in tools and tool servers. A subset of the Open WebUI HTTP API is served as well, so existing scripts and clients keep working ([docs/compat](docs/compat/openwebui-api.md)).
- 🤖 **Assistants.** Model presets with their own prompt, tools, knowledge and skills, managed in a workspace or as config (`kera apply -f config.yaml`).
- 📚 **Knowledge.** Hybrid search (vectors plus full text) with optional reranking. Uploads (PDF, DOCX, PPTX, ODT, text, HTML, spreadsheets) are parsed by an extraction service that the Compose stack runs, and scanned PDFs are OCR'd.
- 🧰 **Tools.** OpenAPI and MCP tool servers, with per-user OAuth for services like Google Sheets, Gmail and Docs. Built-in web search (SearXNG, Brave or DuckDuckGo).
- 🧪 **Code interpreter.** With a Jupyter server, runs Python, Node.js, TypeScript, Bash, PHP, Ruby, Go, Java and R, and returns the files and images the code creates.
- 🖥️ **Cowork.** A task mode in which the model drives a sandboxed Linux desktop (browser and shell). You watch it live and can take over at any time.
- **Scheduled tasks.** A step-by-step wizard (goal, assistant, apps, schedule, review) starts a Cowork task or saves it with a timetable (hourly, daily, weekdays, weekly); the server runs it by itself as you, with your connected apps. A read-only test run on the last step shows what it would do before anything is scheduled. Each run is a normal task, and the task keeps notes from run to run (see [docs/cowork.md](docs/cowork.md)).
- ♻️ **Durable runs.** A reply in a saved chat or a Cowork task goes on after a restart or a crash, and a question the assistant asked stays open. On by default (`runs.resume`); see [docs/durable-runs.md](docs/durable-runs.md).
- 🧠 **Memory.** Automatic memory capture, which users manage in Settings.
- 🛡️ **Guardrails.** Personal-data redaction or blocking, prompt-injection and blocklist checks, and optional moderation on every model call, with an audit trail (see below).
- 🔍 **Source check (off by default).** Lists under a reply the statements whose numbers or codes are not in the passage they cite, with nothing to install. An optional sidecar asks a model whether the source supports a statement. Measured results and limits are in [Source check](#source-check).
- 🧾 **Audit log.** Who did what and when: sign-ins, admin changes, stored secrets, pipelines and sharing, one plain sentence per event under Admin > Audit, with filters, a CSV export and a retention setting. Names of what changed are kept, values never are (see [docs/audit.md](docs/audit.md)).
- 🔗 **Integrations.** Scheduled directory sync from Google Workspace: users come in, departments become groups, and suspended or deleted users are disabled (see [docs/integrations.md](docs/integrations.md)).
- 🔄 **Pipelines.** Keep a knowledge collection in sync with a source on a schedule, from your own script or with one command. A flow view shows each run step by step, with its logs and errors (see [docs/pipelines.md](docs/pipelines.md)). Or let Kera run the script too: the Compose stack includes a runner, so a timetable, a notebook editor and checks work with no setup ([docs/kera-run-pipelines.md](docs/kera-run-pipelines.md)).
- 🎨 **Branding.** Your own name, logos and colours, set from the admin console.
- 🆕 **What's new.** After an update, each person sees once what is new in the running version, only the parts they can use; the account menu opens it again.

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
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/admin-dark.png">
        <img src="docs/images/admin-light.png" alt="Admin settings on the Guardrails tab with personal data, prompt injection and blocklist options" width="100%">
      </picture>
      <br>
      <sub><b>Admin.</b> Settings, here the guardrails every model call goes through.</sub>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/pipeline-run-dark.png">
        <img src="docs/images/pipeline-run-light.png" alt="A failed pipeline run with the error in plain words and the last log lines, above the flow of steps with the build step in red" width="100%">
      </picture>
      <br>
      <sub><b>A failed run.</b> The flow of steps, the step that broke and why.</sub>
    </td>
  </tr>
</table>

<details>
<summary>More screenshots: knowledge, assistants, Cowork tasks, scheduled tasks, pipelines</summary>
<br>

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/knowledge-dark.png">
        <img src="docs/images/knowledge-light.png" alt="A knowledge collection called Product docs with five indexed Markdown files" width="100%">
      </picture>
      <br>
      <sub><b>Knowledge.</b> A collection of files, indexed for hybrid search.</sub>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/assistants-dark.png">
        <img src="docs/images/assistants-light.png" alt="The Workspace models page listing six assistant presets as cards with their knowledge and tool counts" width="100%">
      </picture>
      <br>
      <sub><b>Assistants.</b> Presets with their own prompt, tools and knowledge.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/cowork-dark.png">
        <img src="docs/images/cowork-light.png" alt="The Cowork task list with tasks that are running, waiting for input, done and failed" width="100%">
      </picture>
      <br>
      <sub><b>Cowork.</b> Tasks that run on their own, finish, or wait for an answer.</sub>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/scheduled-dark.png">
        <img src="docs/images/scheduled-light.png" alt="The Scheduled tab with five scheduled tasks, their next and last runs, and one failed run with its reason" width="100%">
      </picture>
      <br>
      <sub><b>Scheduled tasks.</b> A timetable per task, and the reason when a run fails.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/pipelines-dark.png">
        <img src="docs/images/pipelines-light.png" alt="The Pipelines page with five pipelines in different states: failed, late, warning, never run and OK, each with its last run" width="100%">
      </picture>
      <br>
      <sub><b>Pipelines.</b> Collections kept in sync with their sources, and which runs failed or are late.</sub>
    </td>
    <td width="50%"></td>
  </tr>
</table>

</details>

Run times, a run in progress, a run waiting for a runner and the step that failed are in [Pipelines in pictures](docs/pipelines.md#pipelines-in-pictures).

<a id="architecture"></a>
## 🧩 Architecture

<p align="center">
  <img src="docs/images/architecture.svg" alt="Architecture: clients talk to one Kera binary with guardrails, a chat engine, tools and skills, knowledge search, an admin console and Cowork tasks. Kera uses Postgres with pgvector, model servers, tool servers and sidecars for code, desktop and document extraction." width="900">
</p>

Only Postgres is required. The sidecars (document extraction, reranking, code sandbox, Cowork desktop) are HTTP services: the Compose stack starts the document extraction one for you, along with a [runner](docs/kera-run-pipelines.md) for pipeline scripts, and you start the others when you need them; the table in [Quick start](#quick-start) says which feature needs which.

<a id="how-it-answers"></a>
## 🔎 How it answers

From your message to the saved reply. Each colour is a stage and the numbers are the steps of **Admin > Help**. The amber blocks are the guardrails and the violet one is the model call; everything inside the dashed frame repeats in every round of the tool loop, so the guard runs again each time the model is called.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/how-it-answers-flow-dark.svg">
    <img src="docs/images/how-it-answers-flow-light.svg" alt="The flow from a message to the saved reply in twelve numbered steps: the message and context are prepared, the knowledge mode chooses between retrieving passages, using whole documents or adding nothing, then a loop of guardrails, model call, tool calls and fitting the prompt to the window repeats every round until the model answers, and the cited answer is scanned by the guardrails, saved and traced" width="880">
  </picture>
</p>

The loop ends when a round has no tool calls. At the round cap, or after the repeat guard has refused the same tool call three times in a row, the model gets one closing call without tools and is asked to answer, so a stuck run ends after a few calls instead of running to the cap. A call that failed before any output is tried again first.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/how-it-answers-loop-dark.svg">
    <img src="docs/images/how-it-answers-loop-light.svg" alt="The agent loop: a round runs the model call, the tool calls it asked for, their results and a fit of the prompt to the window, then repeats. A call that fails before any output is retried. The loop ends with a final answer, with a closing call without tools at the round cap or when a refused call keeps repeating, or with an error. Stop ends a run as stopped, not failed." width="880">
  </picture>
</p>

When the assistant has knowledge, the search runs three rankings (by meaning, by words, and by file name and heading), fuses them, optionally reranks, adds the neighbouring chunks of each hit, and numbers the passages so that a citation like [2] means the same passage everywhere in the run.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/how-it-answers-retrieval-dark.svg">
    <img src="docs/images/how-it-answers-retrieval-light.svg" alt="The retrieval pipeline in eight numbered steps: the queries feed vector, keyword and heading search side by side, their rankings are fused into one list, an optional reranker re-reads the best candidates, neighbouring chunks are added, and the passages are numbered for citation" width="880">
  </picture>
</p>

Every box has settings, defaults and a place to look when it misbehaves. Admins find them in **Admin > Help**; [docs/how-it-answers.md](docs/how-it-answers.md) has the same diagrams, a worked example with numbers, the agent loop and a table of symptoms and the settings to try.

A run in a saved chat also outlives the server process. It saves checkpoints in Postgres as it goes, and a question to you waits there too ([durable runs](docs/durable-runs.md#how-it-works) has a text version of this diagram).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/durable-run-dark.svg">
    <img src="docs/images/durable-run-light.svg" alt="The life of a run: it saves checkpoints in Postgres while it works. If the server stops, the next Kera process claims the run, checks access again and goes on from the last checkpoint. A question parks the run until it is answered or times out, 30 minutes in a chat and 12 hours in a task. After the final answer the reply is saved and the checkpoint deleted." width="880">
  </picture>
</p>

<a id="source-check"></a>
## 🔍 Source check

A citation shows where a model says a statement comes from, not that the source says it. The source check compares a finished reply with **the passages it cites** and lists under it the statements to verify. It never blocks or rewrites a reply, and no note does not mean a reply was verified.

| | Built into Kera | [Grounding sidecar](sidecars/grounding/README.md) |
|---|---|---|
| **Checks** | numbers, and codes such as `RATE_LIMITED` or `INV-204`, in statements that cite `[n]` should be in the cited passage (or in the conversation, the instructions or a tool result) | the same idea for codes and long numbers in every statement, and, with a model, whether the cited passage **supports** the statement |
| **Needs** | nothing to install, no model: switch it on for an assistant | a container and a hook server in Kera; the model is optional, and needed only for the support check |
| **Cost per reply** | plain code in the server: usually milliseconds; a reply waits at most half a second for it (what has not finished by then is dropped, and a caller that does not stream waits with it) | one short model request per cited statement |
| **Sends data to** | nothing: it runs in Kera | the sidecar and its model, with the text before guardrail redaction ([privacy](sidecars/grounding/README.md#privacy)) |

**Switch it on.** Workspace > Models > your assistant > Capabilities > Source check, for assistants that answer from knowledge. With a config file: `features: {source_check: true}` on the model, for `kera apply`. Settings > Chat > Source check (`chat.source_check`) forbids it for every assistant, whatever their editor says.

**Why it is off by default.** Because of what we measured, on made-up documents and replies written by a 27B local model, with the rules fixed before the second test set was looked at:

| On replies the check had never seen | Result |
|---|---|
| Correct replies that got a note | 5 of 117 (4%; 95% interval 2 to 10%) |
| Mistakes the model **made by itself** that it found | **0 of 18**, in 12 replies; 11 of the 18 carry no citation, so there is nothing to compare; most are wrong reasoning, or something added that the source does not say |
| Numbers changed on purpose that it found | 14 of 17 |
| A right value attached to the wrong thing | 0 of 21 |
| A statement turned around, or a detail added | 4 of 38 |

So a note is a useful hint to look at a number, and the missing note means nothing. Most notes on correct replies were about values the model had worked out, such as a total or a time. Three independent reviews changed the check after this run (fewer ordinary wordings are flagged): the same set, no longer unseen, now gives 3 of 117 notes, finds the same 14 of the 17 changed numbers and still none of the 18 mistakes. The numbers in the table are from before, when the set was new. Your documents and models will differ, and the same author wrote the documents and the check.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/source-check-dark.svg">
    <img src="docs/images/source-check-light.svg" alt="Animation of the sidecar with a model in four steps. A reply with four statements citing one source streams in. Kera sends the reply and the passages to a sidecar, which checks each statement: the ones about 14 days and 1,500 EUR pass, and the ones about a 250 EUR fee and a status code that is not in the source fail. A note under the reply then quotes those two statements and says why; the reply text is not changed" width="880">
  </picture>
</p>

The animation above and the picture below show the **sidecar with a model**. The built-in note looks the same, and gives the value that is not in the passage as its reason.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/source-check-ui-dark.png">
    <img src="docs/images/source-check-ui-light.png" alt="A Kera chat: a reply with four cited statements about refunds, and under it an amber note: Source check, 2 statements to verify. It quotes the statement about a 250 EUR fee and the one about the status REFUND_BLOCKED, each with the value that is not in the sources and the words the cited source may not support it" width="880">
  </picture>
</p>

**Good to know**

- It reads only statements that cite `[n]`, and compares numbers and codes with the passage. An assistant that answers without citations gets no notes. Numbers and codes written in another way (`1.5 million`, `03/05/2027`, section `4.2` for `4.2.1`, number words in other languages than English, or a value worked out by the model) may be flagged. A dotted date counts as its three numbers, so a swapped day and month passes, and shown arithmetic is left out.
- Not compared: link targets, code blocks and headings, statements after the first 60, and anything the model read that Kera does not collect: images and a model provider's own web search.
- Not checked at all: runs with more than 512 KB of text to compare with (a very long conversation or document), replies with guardrails that redact personal data (`pii: redact`) when the sources, the instructions or the conversation hold some, and replies that take more than half a second to check.
- **Already using the sidecar?** It keeps working. Rebuilding it from this release changes its default threshold to `0.05`; set `GROUNDING_THRESHOLD=0.5` to keep the old one. For the assistants its hook applies to, the built-in check stays out of the way, also while the sidecar is down, so there is one note at most.
- **The sidecar** finds far more planted errors, but almost as few of the model's own mistakes. With its new default threshold of `0.05` (it was `0.5`), its model check found 48 of 57 errors added on purpose (52 at `0.5`), but **1 of 21 mistakes the model made by itself**. Its exact-values check is the noisy part: on the 117 correct replies of the second test set it put a note on **21 (18%)**. The model check alone put one on none of the 51 that were tried, and on 1 of 27 in the first set. See [its README](sidecars/grounding/README.md#how-it-measured).
- It can be **wrong both ways**: [what gets the sidecar wrong](sidecars/grounding/README.md#what-gets-it-wrong).

<a id="configuration"></a>
## ⚙️ Configuration

| Variable | Purpose |
|---|---|
| `KERA_DATABASE_URL` | Postgres connection string (required). `KERA_DATABASE_URL_FILE` names a file that holds it instead (Docker or Kubernetes secrets; the file wins) |
| `KERA_SECRET_KEY` | 32-byte hex key that signs sessions and encrypts stored secrets (required; changing it signs everyone out, and `kera secrets rotate` re-encrypts what is stored, see [docs/deploy.md](docs/deploy.md#the-secret-key)). `KERA_SECRET_KEY_FILE` names a file that holds it instead |
| `KERA_URL` | Public URL of the server, used for sign-in redirects |
| `KERA_CALLBACK_URL` | Callback base URL for tools and sidecars, if different from `KERA_URL` |
| `KERA_LISTEN` | Listen address, default `:8080` |
| `KERA_DATA_DIR` | Where uploaded files live, default `/data` |
| `OLLAMA_BASE_URL` | Ollama server, default `http://host.docker.internal:11434` in the compose file |
| `KERA_ADMIN_EMAIL`, `KERA_ADMIN_PASSWORD` | Create the first admin when Kera starts with no users (ignored once any user exists); `deploy/init.sh` writes them |
| `KERA_EXTRACTOR_URL` | Default address of the document extraction service, used until one is saved in Admin > Settings > Retrieval; the compose file sets `http://extract:8000`, empty means none |
| `KERA_TRUSTED_PROXIES` | CDNs (addresses or CIDRs) whose `X-Forwarded-For` is believed for sign-in rate limits; proxies on private addresses are always trusted for it too |

Everything else (connections, sign-in providers, branding, guardrails, tool servers) is set in the admin console, or as code with `kera apply -f config.yaml`.

<a id="guardrails"></a>
## 🛡️ Guardrails

Every call to a model server (chats, background tasks, memory, embeddings) goes through one guard. Its settings live under `guardrails.*`, set in Admin > Settings > Guardrails or in the `guardrails:` section of a config file:

| Key | Modes | What it checks |
|---|---|---|
| `guardrails.pii` | off, log, redact, block | Email, phone, card (Luhn), PAN, Aadhaar (Verhoeff check digit), IBAN (mod 97), SSN and UK National Insurance number (NINO) in messages, tool results and embedding texts. Redacted values become `[card]`, `[email]`, ... |
| `guardrails.output_pii` | off, log, redact | The same detectors on the model's reply. A short hold-back catches values split across stream chunks. |
| `guardrails.injection` | off, log, block | Phrases that try to override the system prompt. |
| `guardrails.blocklist` | list of regexes | Case-insensitive; a match in a user message always blocks. |
| `guardrails.moderation` / `.model` | off, log, block | Classifies the latest user message with a moderation model on the same connection (`/v1/moderations`). |
| `guardrails.local_exempt` | bool | Skips every check for local (Ollama) models. |

With `rag.placement` set to `data`, retrieved passages travel as a reference message that the guard scans like tool output (injection phrases in it are logged as `injection.data`, never blocking), see [docs/run-trace.md](docs/run-trace.md). A blocked call fails with HTTP 400 and the code `guardrail_blocked`. Each event records the rule, action, count, user and model, never the matched text. Events are listed in the admin console and in the `guardrail_event` table. A model preset can override any key with `features: {guardrails: {pii: off}}`. For custom checks, use a hook server.

<a id="status-and-limits"></a>
## 🧭 Status and limits

Kera is young: v1.0.0 was released on 2026-11-21. Schema migrations run on start and only move forward, so keep a `pg_dump` before upgrading ([docs/deploy.md](docs/deploy.md#ports-data-backup)). Things to know before you choose it:

- Sign-in is by email and password, Google or generic OIDC.
- The web interface is in English only.
- The default stack runs four services: Kera, Postgres, the document extraction service and the pipeline runner. Reranking, the code interpreter's Jupyter server and the Cowork desktop are separate services (see [Quick start](#quick-start)). OCR reads English until you add languages to the extraction image.
- Scheduled Cowork tasks are off for non-admin users until you turn on `features.cowork_schedule`.
- The quick start expects a model server. Small CPU-only models are slow; add a GPU or point Kera at a hosted model.
- On Ollama, a request for a JSON answer (`response_format`) runs without tools: in JSON mode Ollama stops tool calls without saying so, and the model makes up what a tool would have told it. A request whose answer needs tools (its own `tools`, a tool server, web search or code execution) is refused with `unsupported_response_format`, unless it sends `tool_choice: "none"`.
- Running more than one Kera instance is not supported yet. Among other things, live token streaming does not cross instances.
- [Durable runs](docs/durable-runs.md#limits) have limits:
  - Only runs of saved chats resume, Cowork tasks and scheduled runs among them. Temporary chats, API calls without a `chat_id` and requests that bring their own `tools` end with the process. An API call without a `chat_id` (other than `stream_format: "events"`) also stops when its caller disconnects, since nothing could read the answer.
  - A tool call that was in flight and may have changed something is not repeated; the assistant is told the outcome is unknown and to check first. Kera does not know whether it took effect, and does not stop the assistant from calling the tool again. Calls a tool server declares read-only are trusted to be safe to make again.
  - A question waits 30 minutes in a chat and 12 hours in a task, then the assistant is told you did not answer. It does not wait for days, and there is no setting for it. A question in a temporary chat, or a confirmation a tool server asks for in the middle of a call, does not survive a restart.
  - A model call that a restart interrupts is paid for twice, and after a crash usage and spend can undercount.
  - An upgrade that changes the checkpoint format ends the runs that were live, as interrupted.

Found a gap that is not listed here? [Open an issue](https://github.com/cdmx-in/kera/issues/new/choose) or start a [discussion](https://github.com/cdmx-in/kera/discussions).

<a id="documentation"></a>
## 📚 Documentation

[docs/README.md](docs/README.md) is the index. The main pages: [deploy](docs/deploy.md) (Compose, HTTPS, backups, troubleshooting), [how it answers](docs/how-it-answers.md) (the flow, retrieval and the tool loop as diagrams), [LiteLLM and spend](docs/litellm.md), [pipelines](docs/pipelines.md), [integrations](docs/integrations.md), [comparison with other projects](docs/comparison.md), and the [Open WebUI API compatibility notes](docs/compat/openwebui-api.md).

<a id="layout"></a>
## 🗂️ Layout

| Path | What |
|---|---|
| `cmd/kera` | the binary: `serve`, `db`, `apply`, `export`, `user`, `pipeline`, `health`, ... |
| `internal/` | server packages, one per feature |
| `web/` | React + Vite app, embedded into the binary |
| `sidecars/` | helper services: document extraction and the pipeline runner (both in the Compose stack), reranking, Cowork desktop, source check |
| `deploy/` | Docker Compose example, with opt-in Ollama and LiteLLM profiles |
| `docs/` | documentation |

<a id="community"></a>
## 🤝 Community

- Questions and ideas: [GitHub Discussions](https://github.com/cdmx-in/kera/discussions)
- Bugs: [open an issue](https://github.com/cdmx-in/kera/issues/new/choose)
- If Kera is useful to you, a star helps others find it.

<a id="contributing"></a>
## 🛠️ Contributing

Issues and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the rules (DCO sign-off, clean-room rule) and a list of places to start. Report security problems privately as described in [SECURITY.md](SECURITY.md).

<a id="license"></a>
## 📄 License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Built and maintained by [CodeMax IT Solutions Pvt. Ltd.](https://cdmx.in)
