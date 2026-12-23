---
name: kera-cowork
description: Build, test, tune and manage the person's own Kera Cowork scheduled tasks (the saved, timetabled tasks that Kera runs for them, "Cowork pipelines") with their own API key. Use when asked to "build a Cowork task", "schedule this in Kera", "make a nightly or weekly Kera task", "why did my scheduled task fail", "optimize / improve / make cheaper my Cowork task", "look at my last runs", "pause or delete my scheduled task", or "update the kera-cowork skill".
---

# Kera Cowork tasks: build and tune with your own API key

Everything goes through `scripts/kera_cowork.py` (Python 3, standard library only) next to this file. It acts as
the person who owns the API key, on the routes the Cowork pages use: it can only see and change **that person's**
tasks. `reference.md` has the fields and routes; `kera_cowork.py --help` the commands. `K=scripts/kera_cowork.py`.

## Before anything

- **Connecting is the person's job.** If a command says it is not connected, tell them to run
  `python3 <this folder>/scripts/kera_cowork.py setup --url <their Kera address>` in their own terminal (the key is
  typed hidden). The key comes from Kera: Settings > Account > API keys. **Never ask for the key, never read
  `~/.config/kera-cowork/` or any env or credential file, never put a key in a command or a file.** `setup` refuses
  to run here on purpose.
- **Ask first** for every command that changes or starts something: `create`, `update-task`, `pause`, `resume`,
  `share-runs`, `run-now`, `delete`, `test --writes`, and `update` (replaces this skill's files). The script refuses
  without `--yes` and prints the plan (exit 3); pass `--yes` only after the person said yes to that plan. Show them
  the plan text, not a summary of it.
- A plain `test` is read-only but still **reads the person's connected apps for real** and spends tokens. Say so
  once before the first one in a session. Each test also leaves a chat titled "Test · <name>" under Tasks in Kera; tell them they can delete those.
- If a command prints `skill vX, server vY: run update`, tell the person; run `update --yes` only if they agree.

## Local assistants: structure only

An **on-server (local)** assistant may have read mail, documents or other local-only data. So that none of it
reaches you (a hosted model) through this skill, `summary`, `task-get` and `tasks` show a local run's structure only:
tool names, ok/failed, counts, sizes, tokens, time. Never a tool result, argument, report, note or error message
(`<withheld: ...>`), and no flag changes that. An assistant that is not in the model list counts as local. Do not try
to read those runs another way (no direct HTTP, no reading the chat from a browser), and do not ask the person to paste them in
unless they choose to. Diagnose from the structure and say what you could not see. Hosted runs show everything.

## What a scheduled task is

One saved instruction, run on a timetable (hourly (optionally only between set hours), daily, weekdays, weekly; time zone matters) by one assistant with
the apps the person switched on. **Nobody watches it**: a question is refused at once, a step that needs a
confirmation is skipped, a run that needs an app that is not connected fails and says which. Each run keeps notes for
the next (the assistant saves them itself; cleared when the assistant changes) and sees the previous report. Limits:
5 tasks a person, 2 scheduled runs at once on the server, 120 minutes a run, one test at a time. Sheets writes can only
add rows or fill empty cells. Gmail, Docs and Drive are local-only: they need an on-server assistant.

## Writing the instruction (what makes a task run well unattended)

- State the outcome and what "done" is, the exact sources (sheet id and range, folder, query) and the exact place to
  write; never "the usual sheet".
- Say what to do instead of asking: "if X is missing, skip it and list it in the report", "if unsure, do not write".
- Name the steps that need a person ("send for approval") as report items, not actions.
- For "since last time" work, tell it what to keep in its notes (a date, an id, a row count) and to start from them.
- End with the report format: what changed, what was skipped and why, anything a person must do.
- Switch on **only the apps the task needs**: every app adds tool definitions to every round (cost and confusion).
  Choose the assistant for the data: local if the apps are local-only or the data is private, else hosted.
- Keep it short. A longer instruction is not a better one; remove what the assistant does anyway.

## Workflows

### 1. Build a task from a goal
1. `K whoami` (can they schedule?), `K assistants` (local or hosted, switches, attached apps), `K apps` (which are
   connected; `local_only`; `error`). Ask what is missing, one question: the goal, the data, how often, who reads the report.
2. Write `task.json` (fields in `reference.md`; no `id`, no `notes`; `tool_ids` are the ids `apps` lists, built-in tools have none). `K preview task.json` and show the next runs in
   the person's time zone: confirm "9:00 on weekdays" means what they mean.
3. `K test task.json`, then `K wait CHAT`, then `K summary CHAT`. Read `left_out` (a test leaves out tools that change
   things: say which, and offer `test --writes` only if the person wants the writes tried for real), failed and
   repeated calls, tokens, and (hosted) the report. Fix the instruction or the apps, test again. Two or three rounds
   at most, then stop and report what is still wrong.
4. Show the final file and timetable; on yes `K create task.json --yes`. Offer `K run-now` only as a separate ask.

### 2. Tune a task that already runs
1. `K tasks`, then `K task-get ID --out task.json` (the editable fields; keep a copy as `task.before.json`).
2. `K runs ID --last 5`, then `K summary CHAT` for each (the one marked `exact` is the last run). Compare status,
   tokens, seconds, failed and repeated calls, compactions across runs. One run is an anecdote: say "from N runs".
3. Diagnose with the table below, change **one thing at a time**, write the candidate to `task.json`.
4. `K test task.json` + `wait` + `summary`, and compare with the last real run: fewer tokens and failures, same
   outcome. A test is read-only, so a task whose job is writing cannot be fully proven by it: say that, do not claim
   "same result".
5. `K update-task ID task.json --yes` after the person saw the diff the script prints. It changes only the fields in
   the file, and a changed assistant clears the saved notes (tell them).

| What the summary shows | Likely cause, and the change |
|---|---|
| status `error`, "not connected" | An app lapsed. Tell the person to reconnect it in Kera, or drop it from `tool_ids`. |
| `left_out` lists tools in a test | Those change things; expected in a test. Not a task fault. |
| Many failed calls on one tool | The instruction does not give exact inputs (ids, ranges, names). Add them, or remove that app. |
| `repeated_calls` | A loop. Say "read it once, then continue"; give the number to stop at. |
| Very high prompt tokens, compactions > 0 | Too many apps, or it reads too much. Cut apps, narrow ranges, ask for counts not contents. |
| Run stops asking something (status `needs_input`/`stopped`) | A question in an unattended run. Tell it what to do instead of asking. |
| Report says a write or a confirmation was refused | Sheets guard (only append or fill empty cells) or a confirmation step. Change the plan, not the guard. |
| Local-only app with a hosted assistant | Cannot join. Use an on-server assistant, or drop the app. |
| Runs near 120 minutes | Split into two tasks or narrow the scope. |

### 3. Operate
`K pause ID`, `K resume ID`, `K share-runs ID on|off` (each finished run becomes a read-only snapshot anyone signed in
with the link can open: ask, and say so), `K run-now ID` (a real run, may write), `K delete ID`. All ask first.

## Pitfalls

- Do not claim a task is cheaper or better from a single test. Report the numbers and how many runs they come from.
- Never copy a hosted run's report or tool results into a file, a message elsewhere, or a new instruction unless the
  person asked: they can contain their documents.
- `runs` matches runs by title (a renamed task loses its older runs); the run marked `exact` is certain.
- The list of runs holds the person's 200 newest tasks and test runs: an hourly task's older runs may be gone from it.
- A new Kera version may change fields; if a command fails with "not task fields" or an HTTP 4xx you did not expect,
  run `K version` and offer `update`.
