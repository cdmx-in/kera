# Cowork tasks

A Cowork task is a chat in task mode: you give the assistant a goal, it plans and works with the tools, files and knowledge you pick, asks when it is blocked, and leaves a report and files behind. A task survives a restart of the server, and a question it asks waits up to 12 hours without holding anything in memory ([durable runs](durable-runs.md)). Everyone with `features.cowork` (on by default) can start tasks. A task can also be saved on a timetable (scheduled), which needs `features.cowork_schedule`: on for admins, off for other users until you grant it.

## The New task page

**Cowork > New task** is a five-step wizard. The step is in the address (`/cowork/new?step=tools`), so Back, a reload and a link all land on it, and the draft is kept for the tab: a reload, or the trip out to connect an app and back, finds the goal, files and choices again. A step opens only when the steps before it are complete. People who may not schedule see four steps, without Schedule.

| Step | What it holds |
|---|---|
| Goal | The instruction in a large box (files can be attached; `/command` inserts a saved prompt; dictation works where the browser offers it), a few example goals to start from, and an optional name. Without a name a task uses the start of the goal. |
| Assistant | One card per assistant you may pick, marked **On server** (data stays on this server) or **Hosted**. The assistant's own switches (for example web search) and the knowledge collections you can read, with a search box. |
| Apps and tools | Every tool server you can see, grouped as **Your accounts** (linked with your own sign-in) and **Shared tools**, with a search box and the number switched on. Each app says why it cannot be used: **Connect needed** (with a Connect link that returns to this step), **Unavailable**, or **Local assistants only** (an app marked local-only joins only runs of an on-server assistant). **Check connections** asks every switched-on server now and shows OK or what needs attention. |
| Schedule | **Run once, now**, or every hour (all day, or only between set hours), every day, weekdays, every week, with the time zone. The page says the timetable in words and shows the next three runs; the server works them out, so time zones and daylight saving follow the same rules as the scheduler. Opening a saved task (`?schedule=<id>`) has no "once" choice. |
| Review | Every choice with an Edit link, then **Test it first**, then **Start task** (once), **Save schedule** or **Save changes**. |

`?when=daily` (the link on the Scheduled tab) opens the wizard with that schedule chosen; `?q=` prefills the goal, and nothing ever starts without a click.

An app that is switched on but cannot join the run (not connected, failing, local-only with a hosted assistant) is left out of the task, and the page says so. Choosing another assistant brings that assistant's own switches and apps.

## Scheduled tasks

A scheduled task is one saved instruction. At the due time the server starts an ordinary task as the owner, with the owner's connected apps. Nobody watches it: a question is refused at once, a step that needs a confirmation is skipped and reported, and a run fails and says why when a requested app is not connected. Each run keeps notes for the next one (the assistant saves them itself, and they are cleared when the assistant changes). A run on a hosted model is never given notes, or the previous report, that a run on a local model wrote: what a local run read (mail, documents of local-only apps) must not reach a hosted provider through them. It is told the notes were kept back and writes fresh ones. Runs appear under **Tasks**; the **Scheduled** tab lists the timetables.

**Hours of an hourly task.** An hourly task can be limited to hours you choose, for example 22:00 to 06:00 (at night) or 09:00 to 18:00 (working hours), in the task's time zone: tick **Only between set hours** on the Schedule step. A run starts from the first time up to, but not at, the second; an end before the start crosses midnight, and an end of 00:00 means midnight. The hours limit when runs start: one that started inside them may finish later (`cowork.schedule.max_minutes` still applies). A slot that could not start inside them (the server was down, or no free seat) is skipped, not run late. **Run now** and test runs ignore the hours. Hours with no run in them (minute 45 with 09:00 to 09:30) are refused. The hours are the same every day; daily, weekdays and weekly tasks have one start time and no hours.

**Sharing runs.** Runs are private to the owner. To let others read them, tick **Share each run when it finishes** on the Schedule step. Each finished run is then shared as a read-only snapshot of the whole chat (tool results included), the same as the **Share** button on a task or in the sidebar: anyone signed in who has the link can open it, and the **Scheduled** tab shows **Copy share link** for the latest run. Ticking it also shares the latest finished run. It is off by default, needs the `chat.share` permission of the owner, and each share is recorded in the audit log with the actor kind `service`. Unsharing a run by hand sticks: it is not shared again. Runs already shared stay shared when the box is cleared, until the owner unshares them.

| Setting | Default | Controls |
|---|---|---|
| `cowork.schedule.max_per_user` | `5` | Scheduled tasks one person may keep. |
| `cowork.schedule.max_concurrent` | `2` | Scheduled runs and test runs going at once (`0` pauses them all). |
| `cowork.schedule.max_minutes` | `120` | Time limit of one unattended run. |

## Test runs

On the Review step, **Run a test** runs the task once, now, with exactly the settings in the wizard, and shows the result in place. It does not create a schedule, and it does not read or change any saved task's notes. A test is **read-only**:

- to try the writes too, tick **Let this test make changes**: the test then gets what a scheduled run gets, and what it creates or edits in your apps is real. The box is off every time you open the step;
- it runs the way a scheduled run goes (unattended: no questions), and the model is told it is a test and to say what it would have changed;
- only tools their server declares read-only are offered: an MCP tool with the `readOnlyHint` annotation, an OpenAPI operation that is a `GET`, and the built-in web, knowledge, file, code-sandbox and skill tools. Anything else, including a tool that declares nothing, is left out, and the answer starts with a line naming what was left out. If your tool server does not annotate its read tools, a test cannot use them;
- reading still happens for real: the test reads your connected apps, and a hosted assistant sees what it reads, exactly as in a normal run;
- the guardrails and hooks apply as in any run, and a test counts against `cowork.schedule.max_concurrent`. One test per person runs at a time;
- the run is kept as a normal task titled "Test · ...", marked **Test** in the list, and can be discarded from the wizard.

## HTTP routes

| Route | Permission | Does |
|---|---|---|
| `GET/POST /api/v1/cowork/schedules`, `PUT/DELETE /api/v1/cowork/schedules/{id}`, `POST /api/v1/cowork/schedules/{id}/run` | `features.cowork_schedule` | List, create, change, delete and run now. |
| `POST /api/v1/cowork/schedules/preview` | `features.cowork_schedule` | Body `{frequency, at_minute, weekday, window_start, window_end, timezone}`; answers `{runs: [epoch seconds, ...]}`, the next three runs. |
| `POST /api/v1/cowork/test-run` | `features.cowork` | Body as for a schedule (`prompt`, `model_id`, `tool_ids`, `features`, `files`, optional `title`); starts a test and answers `{chat_id}`. Read-only unless `allow_writes: true`. |
| `GET /api/v1/cowork` | `features.cowork` | The task list; a test run has `"test": true`. |

## Build and tune tasks with Claude Code

A person can give Claude Code the **kera-cowork** skill, which drafts a scheduled task from a goal, tests it, reads how the last runs went (tool calls, failures, repeated calls, tokens) and proposes a better instruction. It works with the person's own API key, so it can only see and change that person's tasks, and it needs `features.api_keys`, `features.cowork` and, to save tasks, `features.cowork_schedule`.

Every install serves the skill that matches the version it runs, as a zip built into the server: `GET /downloads/kera-cowork-skill.zip` (public, no key; it holds nothing of this install). **Settings > Account** shows the commands with this server's address filled in. By hand:

```sh
# install or update (macOS, Linux); for one project only, use -d .claude/skills/
curl -fsSL https://kera.example.com/downloads/kera-cowork-skill.zip -o /tmp/kera-cowork-skill.zip && unzip -qo /tmp/kera-cowork-skill.zip -d ~/.claude/skills/
# connect: the person types the key (hidden); it is saved with mode 600 under ~/.config/kera-cowork
python3 ~/.claude/skills/kera-cowork/scripts/kera_cowork.py setup --url https://kera.example.com
# later: update from inside the skill (also removes dropped files), or check versions
python3 ~/.claude/skills/kera-cowork/scripts/kera_cowork.py update
python3 ~/.claude/skills/kera-cowork/scripts/kera_cowork.py version
```

- It calls only the Cowork routes in the table above, `GET /api/models`, `GET /api/v1/tools/`, `GET /api/v1/auths/` and `GET /api/v1/chats/{id}`, as the key's owner. An API key has no scopes: it can do what its owner can, so treat it like a password and revoke it under Settings > Account.
- Anything that saves, runs, pauses, shares or deletes a task needs the person's yes, which the script enforces (`--yes`). A plain test run is read-only but reads the person's connected apps for real.
- **Local assistants.** Runs of an on-server assistant may have read data of local-only apps, so the skill shows Claude only their structure (tool names, counts, sizes, tokens, time), never a tool result, report, note or error text. An assistant it cannot find in the model list counts as local. Runs of a hosted assistant are shown in full.
- The skill checks once a day whether the server's version differs from its own and prints one line saying so; `update` replaces the skill's files from the server it is connected to (it asks first when Claude runs it).
- The skill's source is `skills/kera-cowork/` in the repository; its tests run with `python3 -I skills/kera-cowork/scripts/test_kera_cowork.py`.
