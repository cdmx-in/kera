# Pipelines

A pipeline keeps knowledge collections equal to a folder that lives somewhere else (a docs repository, a nightly export, a fetcher's output folder) and shows every run as a flow of steps with logs and errors.

Kera never starts, stops or retries your script. Your cron, CI or scheduler starts it (or, if you would rather not run a scheduler, see [Kera-run pipelines](kera-run-pipelines.md), where Kera stores the script and timetable and a runner container executes it); the script (or the `kera pipeline` command) reports to Kera with the pipeline's token. Kera records the run, uploads and indexes the files, and shows the result in **Admin > Pipelines**.

- [Pipelines in pictures](#pipelines-in-pictures)
- [Concepts](#concepts)
- [Quick start: push a folder](#quick-start-push-a-folder)
- [Wrap a script](#wrap-a-script)
- [The marker protocol](#the-marker-protocol)
- [The HTTP API for scripts](#the-http-api-for-scripts)
- [The admin API](#the-admin-api)
- [How the sync works](#how-the-sync-works)
- [Schedules, lateness and the health URL](#schedules-lateness-and-the-health-url)
- [Recipes](#recipes)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)

## Pipelines in pictures

The screens below come from a scratch Kera with five invented pipelines (`docs-sync`, `nightly-report`, `ticket-digest`, `invoice-check`, `kb-refresh`) whose scripts really ran, on two runners called `runner-1` and `runner-2`. Their run times, waits and logs are what Kera recorded. Two weeks of earlier runs were written straight into the scratch database so the history and the health strip have something to show. Everything on screen is made up, and no screen shows a secret value: Kera never displays one. [How to retake them](#retaking-the-screenshots).

### The list

![The Pipelines page with five pipelines: Invoice check failed, Nightly report with a warning, Knowledge base refresh running, Docs sync and Ticket digest OK, each with its timetable, next run and last run](images/pipelines-overview-light.png)

One row per pipeline: its state, timetable, **Next run** and **Last run**. A failed row carries the error; a Kera-run pipeline wears the **Run by Kera** badge.

### A finished run

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/pipeline-run-ok-dark.png">
  <img src="images/pipeline-run-ok-light.png" alt="A finished Docs sync run: Finished OK in 1 min 35 s, a progress bar with four green segments, and a step waterfall with four steps and their durations on a shared time axis" width="100%">
</picture>

Where the time shows up on this screen:

- **Run header.** The sentence ("Finished OK in 1 min 35 s"), the large **Total time** clock, when the run started, and **Typically 1 min 2 s**, the median of the recent good runs. A run well over that gets **slower than usual**.
- **Waterfall.** One row per step on a shared time axis, with each step's duration (10 s, 20 s, 10 s, 8 s). Titles and descriptions come from the stages you set for the pipeline; the step name the script reports is the key. This run waited for a free runner, so the first bar starts well to the right of zero: the gap is the wait before the script began, and it counts in the total.
- **Run history and health strip.** Each history row shows how long the run took and how long ago it started. In the strip every tick is a run, newest on the right, and a taller tick is a longer run. The red tick is a failure; the summary line gives how many ran well and the median length.
- **Pipeline header.** **Next run**, **Last good run** and how many runners are online.

### A run in progress

![A Knowledge base refresh run in progress: Running, step 2 of 4, an elapsed clock at 2 min 23 s, Typically 3 min 48 s, an open Embed in batches step with a striped bar and a log that grows as batches finish](images/pipeline-run-live-light.png)

While a run is open the clock is **Elapsed** and counts up, the open step has a striped bar and a running duration, and the progress rail shows how many steps are done. The log under the step follows the script as it prints.

### A failed run

![A failed Invoice check run: Failed at Validate invoices, three of 41 invoices have no purchase order number, the error in a red block, the failing step open with its duration and the last log lines, and two steps skipped](images/pipeline-run-failed-light.png)

The header says which step failed and why. The open step shows when it started, **Took**, and **Usually** (what the step took in the last good run), then its error and the last log lines. Steps that never started are marked skipped.

### A run waiting for a runner

![A queued Ticket digest run: Queued, waiting for a runner, a Waiting clock at 25 s, and a note that a runner picks it up within a few seconds](images/pipeline-run-queued-light.png)

A queued run has no steps yet. The clock reads **Waiting** and counts from the moment the run was queued; if no runner is online the note says so and links to the Runners page. A runner takes one run at a time, so a queued run waits behind the one in progress; it fails only if no free runner takes it within 10 minutes. Once a runner has taken it, the header shows a quiet fact such as "Waited 42 s to start" when the wait was 5 s or more. It is the time between `started_at` (the run was queued) and `claimed_at` (a runner took it, `null` until then and for a run started from outside); it is part of the total time, which counts from `started_at`.

### The notebook

![The Script tab of Ticket digest in a live session: three cells named collect, summarise and post, each with an OK chip and its output under it](images/pipeline-notebook-light.png)

The script is one file split into cells by `#%%` header lines. Each cell becomes a step when the script runs for real. **Run all** runs the cells in order in a live session on a runner, with the output under each cell; nothing the cells do changes collections or the workspace unless you say so. See [Notebook and checks](kera-run-pipelines.md#notebook-and-checks).

### Environment and stored secrets

![The Environment tab of Docs sync: a plain variable DOCS_BRANCH with its value, and PUBLISH_TOKEN as a secret that points at the stored secret docs-publish-token](images/pipeline-env-light.png)

A plain variable shows its value. A secret never does; one that points at a stored secret shows `stored: <name>`.

![The Secrets page with three stored secrets, their descriptions, the pipeline variables that use them, when they were updated and last used, and no values](images/pipeline-secrets-light.png)

The Secrets page lists each stored secret, who uses it, and when it was last handed to a run. Values are write-only.

### Timetable and runners

![The edit page of Docs sync: Run by Kera, repeats every day at 06:00 in UTC, scheduled, with the next run in 19 hours, and a Where it runs box with the runner machine, folder and command](images/pipeline-schedule-light.png)

![The Runners page with two online runners, their last seen time, version and the start of their token](images/pipeline-runners-light.png)

The timetable shows its **Next run** in the time zone you chose. **Where it runs** is what the last run reported: the runner, the folder and the command. The Runners page shows each runner's state and when it last called Kera; a runner counts as online for two minutes after its last call.

### On a phone

![The Docs sync run page on a 390 pixel wide screen: the header, the health strip, a collapsed run history and the run summary with its total time](images/pipeline-run-mobile-light.png)

On a narrow screen the run history folds into a list that opens on tap, and each step's bar moves under its name.

### Retaking the screenshots

`scripts/screenshots/` rebuilds the demo and retakes every image above after a change to the UI:

```sh
make build                       # the Kera binary with the web app inside
make testdb                      # the test Postgres (once)
docker build -f sidecars/runner/Dockerfile -t kera-runner:local sidecars/runner   # the runner image (once)
scripts/screenshots/regenerate.sh
```

It starts a scratch Kera on `127.0.0.1:18097` with its own database and two runner containers, seeds the demo from `scripts/screenshots/demo.py`, drives the pages with the [agent-browser](https://www.npmjs.com/package/agent-browser) CLI, writes the PNGs to `docs/images/` (reduced to 256 colours with ImageMagick) and removes everything again. It takes about twelve minutes because the demo scripts really run. `seed.py` writes to the database it is given, so never point it at a real one.

## Concepts

| Term | Meaning |
|---|---|
| Pipeline | A name (`docs-sync`), the collections it may write (its **targets**), an owner, an optional expected interval, and one **token**. |
| Token | `kp-` plus 40 characters. It is the only credential the token routes accept. It is shown once, when the pipeline is created or the token is rotated; Kera stores only its hash. |
| Run | One execution. A pipeline has at most one open run. A run is `running`, then `ok`, `warning` or `failed`. |
| Script step | A named stage the script reports: `fetch`, `convert`, `upload`. Steps are shown in the order they first appear. |
| Collection step | One per target collection, created by Kera when the run starts (pending) and filled by Kera while it syncs. It is keyed by the collection id and shown by the collection name. A script cannot write one. |
| Owner | The user the uploaded files belong to. It is the admin who created the pipeline until an admin changes it. A user who owns a pipeline cannot be deleted until its owner is changed. |

A pipeline owns the files it uploaded (`knowledge_file.origin = pipeline:<id>`). Files that people added by hand, or another pipeline's files, are never replaced or removed by it. See [How the sync works](#how-the-sync-works).

## Quick start: push a folder

1. **Admin > Pipelines > New**: name it (`docs-sync`), choose or create the collection, copy the token.
2. Put the connection in an env file (`kera.env`):

   ```
   KERA_URL=https://kera.example.com
   KERA_PIPELINE=docs-sync
   KERA_PIPELINE_TOKEN=kp-...
   ```

3. Run it, from cron, CI or by hand:

   ```sh
   docker run --rm --env-file kera.env -v "$PWD/docs:/docs:ro" \
     ghcr.io/cdmx-in/kera pipeline push --collection "Product docs" --dir /docs
   ```

   or, with a `kera` binary: `kera pipeline push --collection "Product docs" --dir ./docs`.

   When you opened Kera on `localhost`, a container cannot reach it there: the command the token dialog prints adds `--add-host host.docker.internal:host-gateway -e KERA_URL=http://host.docker.internal:PORT` to reach the host. Use the same if you write the command yourself.

`kera pipeline push --collection NAME --dir DIR [--wait 15m] [--dry-run]`:

- walks the folder; skips names that start with a dot, symbolic links and files whose type Kera cannot read (it lists what it skipped); folders are flattened: `guides/setup.md` becomes `guides--setup.md`. Two files that flatten to the same name are an error;
- computes each file's SHA-256 and lists the folder to Kera; Kera answers which files are new or changed; the command uploads those, lists again, then waits for indexing (`--wait`, default 15 minutes);
- outside a wrapped run it opens its own run and closes it, and exits `0` when the run is `ok` and `1` when it is `warning` or `failed` (a file could not be indexed, or the removal of files was refused);
- `--dry-run` shows what would be uploaded, adopted and removed, and changes nothing. The run is recorded with a "Dry run" badge;
- exit `75` when the pipeline already has an open run (the message says which one and since when), so a cron job can skip and try again later.

Retries: a transport error or a 5xx answer is tried three times with a growing pause.

## Wrap a script

If a script fetches and converts files before they are pushed, run it under the wrapper, so each stage shows up as a step with its log. The wrapper runs your script, so it needs a `kera` binary on the machine where the script lives; the Docker image has no shell to run it in. Copy the static binary out of the image:

```sh
id=$(docker create ghcr.io/cdmx-in/kera) && docker cp "$id:/usr/local/bin/kera" ./kera && docker rm "$id"
```

Then:

```sh
KERA_URL=https://kera.example.com KERA_PIPELINE=docs-sync KERA_PIPELINE_TOKEN=kp-... \
  kera pipeline run -- ./refresh.sh
```

`kera pipeline run [--name NAME] -- COMMAND [ARGS...]`:

- opens a run (reporting the machine, user, folder and command line, so the admin pages can say where the script lives), prints its link, runs the command with `KERA_RUN` and `KERA_MARK` set, prints the link again at the end;
- reads the command's stdout and stderr on **one** pipe, so lines keep the order they were written, and copies them to its own stdout;
- turns [marker lines](#the-marker-protocol) into steps and sends everything else to the current step's log (output before the first marker goes to a step called `start`);
- sends a report every 5 seconds or 16 KiB, a heartbeat every 60 seconds, and everything that is left before it closes the run;
- exits with the command's exit code.

If the command exits non-zero, the step it was in fails with "exit code N", and the run's error names every failed step ("Failed at step fetch: kept the previous files. Failed at step upload: exit code 1."). A script that keeps its failures for the end (`fail` markers, then a deferred `exit 1`) prints `${KERA_MARK}end` just before that exit: the current step then ends `ok`, and only the steps that failed are blamed ("Failed at step fetch: kept the previous files."). Without `end`, Kera cannot tell a deferred exit from a crash after the soft failure, so it blames the step that was running as well.

If Kera cannot be reached when the run starts (or the token is wrong), the wrapper warns on stderr and **runs the command unreported**: a Kera outage never stops the real work. Only a `409 run_active` skips the run, with exit `75`.

Inside a wrapped run, `kera pipeline push` does not open a run of its own. It exits `0` on file-level failures and refused removals (they are on the collection step and in the run's status) and non-zero only on a transport or authentication error, so one unreadable file never stops the other collections under `set -e`. A listing that Kera refuses (a collection the pipeline does not write to, a collection that is changing embedding model) is reported as a failed step through a `fail` marker and the command still exits `0`.

A script that is itself wrapped by the same file can guard against loops:

```sh
if [ -z "${KERA_MARK:-}" ] && [ -n "${KERA_PIPELINE:-}" ] && command -v kera >/dev/null; then
  exec kera pipeline run -- bash "$0" "$@"
fi
M="${KERA_MARK:-::}"        # without the wrapper the markers are plain log lines
step() { echo "${M}step $1"; }
```

`bash "$0"` (not just `"$0"`) keeps the script starting when it was run as `bash refresh.sh`, whose name has no slash and so is not searched in the current folder, or when it has no execute bit.

## The marker protocol

A marker is a line that starts with `$KERA_MARK`, a random value the wrapper generates for each run (`::kera-` and 32 hex digits, `::`). Text your script fetched cannot forge a marker because it does not know the value. A line that starts with another `::kera-...::` prefix, or that carries the mark in the middle, is an ordinary log line.

| Line | Effect |
|---|---|
| `${KERA_MARK}steps a b c` | Declares steps, shown as pending until they start. Steps that never start are shown as skipped when the run closes. |
| `${KERA_MARK}edges a>b b>c c>a` | Declares which step may follow which, drawn as a [step graph](#loops-and-step-graphs) on the run page. Lines add up. A pair without `>` or with a name over 100 characters makes the line an ordinary log line. |
| `${KERA_MARK}step NAME` | Starts `NAME` (one word, up to 100 characters). The step before it ends `ok` unless a marker already ended it. `NAME` again for a step that has closed (ended or marked) starts its next pass, a row of its own; `NAME` again for the step that is running changes nothing. |
| `${KERA_MARK}warn TEXT` | The current step gets a warning with that text; the script goes on. |
| `${KERA_MARK}fail TEXT` | The current step fails with that text; the script goes on. The run will be `failed`, and files are not removed from collections in this run. |
| `${KERA_MARK}skip TEXT` | The current step is skipped, with the text as the reason. |
| `${KERA_MARK}count key=N` | Sets a number on the current step (`key` starts with a letter, up to 40 characters; at most 20 keys per step). |
| `${KERA_MARK}end` | The script is done and only keeps its verdict for its exit code (`exit 1` after `fail` markers). The current step ends `ok`; a non-zero exit then blames only the steps that failed. |
| anything else | A log line of the current step. |

The wrapper shows markers on its own stdout as `[step] NAME` (`[step] NAME (pass 2)` for a later pass), `[warn] TEXT`, `[fail] TEXT` and `[skip] TEXT`; `steps`, `edges`, `count` and `end` lines are not shown.

Statuses never go down: a step marked `fail` stays failed, a warning can become a failure, a failed step cannot become `ok`.

## The HTTP API for scripts

Any language can report a run. Every route needs `Authorization: Bearer kp-...` and the pipeline's name in the path; the token must belong to that pipeline (otherwise `401`). A pipeline that is switched off answers `403 pipeline_disabled`. No user session or API key works on these routes, and a `kp-` token works on no other route.

Errors are `{"detail": "...", "code": "..."}`. Times are RFC 3339 in UTC. The server stamps the times; the script never sends one.

| Route | Purpose |
|---|---|
| `POST /api/v1/pipelines/{name}/runs` | Open a run |
| `POST /api/v1/pipelines/{name}/runs/{run}/steps` | Report steps and logs; an empty list is a heartbeat |
| `POST /api/v1/pipelines/{name}/runs/{run}/sync` | List a collection's files; get what to upload |
| `PUT /api/v1/pipelines/{name}/runs/{run}/files` | Upload one file |
| `POST /api/v1/pipelines/{name}/runs/{run}/finish` | The script is done |
| `GET /api/v1/pipelines/{name}/runs/{run}` | The run and its steps |
| `GET /api/v1/pipelines/{name}/health` | `200` or `503`, for monitoring |
| `GET /api/v1/pipelines/{name}/env` | The pipeline's variables, if an admin [shared them](#read-the-variables) with the token |

### Open a run

```sh
curl -sS -X POST "$KERA_URL/api/v1/pipelines/docs-sync/runs" \
  -H "Authorization: Bearer $KERA_PIPELINE_TOKEN" -H 'Content-Type: application/json' \
  -d '{"steps": ["fetch", "convert", "upload"]}'
```

Body (all optional): `{"trigger": "script" | "push", "steps": ["fetch", ...], "edges": [["fetch", "convert"], ...], "dry_run": false, "source": {...}}`. `edges` is the [step graph](#loops-and-step-graphs). `source` says where the script runs, so **Admin > Pipelines** can show it (Kera never starts scripts): `host`, `user`, `dir`, `command` and `client`, strings of at most 300 characters. Other keys are dropped, secrets are masked, and it shows on the run page and in the pipeline's edit form under "Where it runs". `kera pipeline run` and `push` fill it in themselves; a script that calls the API directly sends it if it wants to be found. A dry run lists, plans and writes nothing: uploads are refused (`400 dry_run`), nothing is adopted or removed, and the one-shot flags stay on.

`201`:

```json
{"run": 12, "url": "https://kera.example.com/admin/pipelines/docs-sync/12", "version": "v1.4.0",
 "dry_run": false, "collections": [{"id": "0192...", "name": "Product docs"}]}
```

`409` when the pipeline already has an open run:

```json
{"detail": "this pipeline already has a run in progress (run 11, started 2026-03-10 06:00, last report 06:02 UTC)",
 "code": "run_active", "run": 11, "trigger": "script", "started_at": "...", "active_at": "..."}
```

Starting a run trims the pipeline to its newest 50 runs.

### Report steps

`POST .../runs/{run}/steps`, body at most 1 MiB:

```json
{"steps": [
  {"name": "fetch", "status": "running", "code_at": "sync.py:42 main()"},
  {"name": "fetch", "log": "downloaded 25 files\n", "counts": {"files": 25}},
  {"name": "fetch", "status": "ok"}
]}
```

Each item is `{name, status?, error?, counts?, log?, code_at?, pass?}`, applied in order. `pass` (a whole number from 1, default 1) is which run of the step a [loop](#loops-and-step-graphs) is in. The body may also carry `"edges"`, which replaces the run's step graph. `code_at` is where your code starts the step (free text up to 200 characters; the first one sent for a step stays). Take it from the call site so it cannot go stale: in Python, `f = sys._getframe(1)` inside your report helper gives `f.f_code.co_filename`, `f.f_lineno` and `f.f_code.co_name`. It is shown on the [Stages](#stages) screen. `status` is `pending`, `running`, `ok`, `warning`, `failed` or `skipped`. A new step without a status starts running; a pending step that gets a log starts running. A closed step (`ok`, `warning`, `failed`, `skipped`) only moves up to a worse verdict. `error` is the text shown for a warning or failure. `log` is text; each line is stored with the server's time (`06:14:09 downloaded 25 files`). Reply: `{"ok": true, "ignored": 0}`; `ignored` counts items the server dropped (a name that is empty or over 100 bytes, an unknown status, a pass below 1, a 101st step). `409 run_closed` once the run is finished or closed.

The script cannot write a collection step: a step is a script step, keyed by the name you send, even when the name is a collection's.

An empty body, `{"steps": []}`, is a heartbeat: it tells Kera the script is alive.

### List a collection and upload

```sh
curl -sS -X POST "$KERA_URL/api/v1/pipelines/docs-sync/runs/12/sync" \
  -H "Authorization: Bearer $KERA_PIPELINE_TOKEN" -H 'Content-Type: application/json' \
  -d '{"collection": "Product docs", "complete": true,
       "files": [{"name": "setup.md", "sha256": "9f86d0...", "size": 1832}]}'
```

- `collection` is a target's id or its name (when exactly one target has that name). Any other collection is `403 not_a_target`; the API never creates a collection.
- `files` is the whole folder, at most 20,000 files, each `{name, sha256, size}`. A name is a single file name of at most 200 bytes, with no directories (`a--b.md`, not `a/b.md`) and no control characters (`400 bad_name`); `sha256` is 64 hex digits.
- `complete: true` says the list is the whole folder; only then can files that are no longer listed be removed when the run closes. List a collection once per run; a second call with the same files is fine (that is how `push` checks what is left after the uploads).
- Reply: `{"upload": [...], "unchanged": [...], "received": [...], "adopted": [...], "ambiguous": [...], "stale": [...], "refused": "..."}`. Upload the names in `upload`. `received` are already staged for indexing. `stale` are files of this pipeline that were not listed. `refused` (when present) says the removal of the stale files would be refused. `409 reindexing` while the collection moves to another embedding model.

Upload:

```sh
curl -sS -X PUT "$KERA_URL/api/v1/pipelines/docs-sync/runs/12/files?collection=Product%20docs&name=setup.md&sha256=9f86d0..." \
  -H "Authorization: Bearer $KERA_PIPELINE_TOKEN" --data-binary @docs/setup.md
```

The body is the file's bytes. The server checks the SHA-256 (`400 checksum_mismatch`), the size against the upload limit (`413`) and the name. Reply: `{"name": "setup.md", "changed": true, "replaced": false}`.

### Finish

`POST .../runs/{run}/finish` with `{"error": "..."}` (optional). The script is done: steps still running end `ok`, or `failed` when an error is given. Kera then waits for the uploaded files to be indexed and closes the run. An `error` makes the run `failed` and skips removing files. Finishing twice is fine. The reply is the run, as below.

### Read a run

`GET .../runs/{run}` (also the reply of `finish`):

```json
{"id": 12, "pipeline": "docs-sync", "trigger": "script", "dry_run": false,
 "status": "running", "client_done": true, "error": "",
 "source": {"host": "rad", "user": "root", "dir": "/srv/docs", "command": "kera pipeline push ...", "client": "kera v1.4.0"},
 "started_at": "...", "claimed_at": null, "active_at": "...", "finished_at": null,
 "counts": {"listed": 25, "unchanged": 22, "uploaded": 3, "indexed": 25, "failed": 0, "removed": 0},
 "edges": [],
 "steps": [
   {"seq": 1, "kera": false, "key": "fetch", "name": "fetch", "status": "ok", "pass": 1, "start_order": 1,
    "started_at": "...", "finished_at": "...", "error": "", "counts": {"files": 25}, "log_dropped": false},
   {"seq": 1000, "kera": true, "key": "0192...", "name": "Product docs", "status": "running", "pass": 1, "start_order": null,
    "started_at": "...", "finished_at": null, "error": "", "counts": {"listed": 25, "waiting": 3}, "log_dropped": false}
 ]}
```

Reading a run also moves it on: counts are refreshed, and a run whose script is done closes once its files are indexed. `status` is `running` until the run closes. Logs are not included; admins read a step's log from the admin API. `seq` identifies a step row in its run (the step log route takes it); `start_order` numbers the script steps in the order they started (`null` before a step starts, and in older runs).

### Loops and step graphs

The script stays in charge of what runs next; Kera only records it and draws it.

- **Passes.** A step that runs again is a new row: send `"pass": 2` (3, ...) with its items, or print `step NAME` again with the wrapper, which numbers the passes itself. Sending an item for a pass again changes nothing a closed step would not allow (a closed pass only gets worse), so a retried report is safe. Without `pass` an item goes to pass 1, as before. When the run already holds 100 steps, an item for a new pass goes to the step's latest pass, so its log is kept.
- **Edges.** `edges` lists the moves the script may make, `[from, to]` pairs of step names (at most 200; a self edge and a cycle are fine; a name need not be a declared step). It comes with the run start or with any steps report, and a later list replaces the earlier one. A malformed list is `400 bad_edge`, a longer one `400 too_many_edges`.
- **The run page** draws a run that has edges as a row of steps in the order they were declared, with each step's status, `×N` when it ran more than once, and the moves the run made (one step starting after the other) in bold. A move that was not declared is drawn dashed. Runs without edges look as before; a later pass shows as its own row in the timeline, labelled `pass 2`.

A script that may go from `filter` straight to `deliver`, and back from `analyze` to `context`:

```sh
M="$KERA_MARK"
echo "${M}steps filter context analyze deliver record"
echo "${M}edges filter>context context>analyze analyze>deliver deliver>record filter>deliver analyze>context"
echo "${M}step filter"
# ...
```

Over the API, the second check is `{"steps": [{"name": "context", "pass": 2, "status": "running"}]}`.

### Health

`GET /api/v1/pipelines/{name}/health` needs the pipeline's token. `200` or `503` with:

```json
{"status": "ok", "detail": "", "last_ok_at": "2026-03-10T06:14:09Z"}
```

`status` is `ok`, `warning` (the last run finished with a warning), `never_run`, or, with `503`, `failed` (the last closed run failed; `detail` has its error) or `late`. Dry runs are ignored. See [Schedules](#schedules-lateness-and-the-health-url).

### Read the variables

A script that runs outside Kera can keep its credentials in Kera: set them as the pipeline's variables (or point them at [stored secrets](#stored-secrets)), then switch on **This pipeline's token may read these variables** on the pipeline's Environment tab (`PUT /api/v1/admin/pipelines/{name}` with `{"env_by_token": true}`). It is off by default.

```sh
curl -sS "$KERA_URL/api/v1/pipelines/docs-sync/env" -H "Authorization: Bearer $KERA_PIPELINE_TOKEN"
# {"env": {"API_KEY": "..."}}
```

With the switch off the route answers `403 env_not_shared`. While it is on, whoever holds the pipeline token can read every value, secrets included, so treat the token as you treat those values; rotating the token cuts off the old one at once. Each read is in the audit log with the variable names, never the values. A secret changed in Kera reaches the script the next time it asks. A script that must keep working while Kera is down has to hold what it already read in memory, or keep that credential somewhere else.

## The admin API

All routes need an admin. Times are RFC 3339 in UTC.

| Route | Purpose |
|---|---|
| `GET /api/v1/admin/pipelines` | List pipelines |
| `POST /api/v1/admin/pipelines` | Create one; the token is in the reply, once |
| `GET /api/v1/admin/pipelines/{name}` | One pipeline |
| `PUT /api/v1/admin/pipelines/{name}` | Change it (only the fields sent) |
| `DELETE /api/v1/admin/pipelines/{name}` | Delete it; its collections and files stay |
| `POST /api/v1/admin/pipelines/{name}/token` | Rotate the token: `{"token": "kp-...", "token_prefix": "kp-abcdefg"}` |
| `POST /api/v1/admin/pipelines/{name}/once` | Set the one-shot flags |
| `GET /api/v1/admin/pipelines/{name}/runs?before=&limit=` | Runs, newest first |
| `GET /api/v1/admin/pipelines/{name}/runs/{run}` | One run with its steps (no logs) |
| `GET /api/v1/admin/pipelines/{name}/runs/{run}/steps/{seq}` | One step with its log |
| `POST /api/v1/admin/pipelines/{name}/runs/{run}/close` | Close a stuck run as failed |
| `PUT /api/v1/admin/pipelines/{name}/stages` | Replace the step titles and descriptions: `{"stages": [{"name", "title", "about"}]}` |
| `GET /api/v1/admin/pipelines/{name}/reported-steps` | The script steps the saved runs reported, in run order, each with its newest run, status, counts and `code_at` |

### Stages

A script decides which steps a run has. **Stages**, on the pipeline's edit page, only gives them a title and a description that the run page shows instead of the raw step name. The page lists the steps the saved runs (the newest 50) really reported, in the order they ran, with where each starts in the code (`code_at`, when the script sends it), how it last went and a link to that run's log. A step is added from that list; a label whose step no saved run reports is flagged, because nothing shows it. Test runs from the script notebook are not counted. Kera shows the location the script reported; it does not read an outside script's code.

Stored secrets (names `a-z0-9._-`, 1 to 100 characters, at most 200; values up to 16 KiB, never returned by any route):

| Route | Purpose |
|---|---|
| `GET /api/v1/admin/secrets` | List: name, description, `used_by` (`[{pipeline, variable}]`), `updated_by`, `updated_at`, `last_used_at` |
| `POST /api/v1/admin/secrets` | Create: `{"name", "description", "value"}` |
| `PUT /api/v1/admin/secrets/{name}` | Write-only change: a new `value` (rotation) and/or `description`; an empty value is refused |
| `DELETE /api/v1/admin/secrets/{name}` | Delete; `409` with the `used_by` list while a pipeline variable references it |

A pipeline:

```json
{"id": "0192...", "name": "docs-sync", "title": "Product docs",
 "owner": {"id": "...", "name": "Ada", "email": "ada@example.com"},
 "targets": [{"id": "0192...", "name": "Product docs", "missing": false}],
 "every_minutes": 1440, "token_prefix": "kp-abcdefg",
 "adopt": false, "allow_mass_delete": false, "enabled": true, "managed": false, "env_by_token": false,
 "created_at": "...", "updated_at": "...",
 "late": false, "running": false, "last_ok_at": "...",
 "last_run": {"id": 12, "pipeline": "docs-sync", "trigger": "script", "dry_run": false, "status": "ok",
              "client_done": true, "error": "", "started_at": "...", "active_at": "...", "finished_at": "...",
              "counts": {"listed": 25, "unchanged": 25}}}
```

- `last_run` is `null` until the first run. A target whose collection was deleted has `missing: true` and an empty name.
- State for a list: off when `enabled` is false; running when `running`; otherwise late when `late`, else the `last_run.status`; never run when `last_run` is `null`.
- `late` is true when `every_minutes > 0` and the newest ok or warning run that synced every target (dry runs and runs that touched no collection do not count) finished more than `every_minutes + max(15 minutes, 10 percent)` ago; a pipeline that never had one counts from its creation.

**Create**: `POST` body

```json
{"name": "docs-sync", "title": "Product docs", "targets": ["<collection id or exact name>"],
 "new_collections": ["Product docs"], "every_minutes": 1440, "enabled": true}
```

`name` is 1 to 40 lowercase letters, digits and dashes. `targets` are existing collections (id, or an exact name when only one collection has it); `new_collections` are created, owned by the admin who sent the request. Two targets may not share a name (`400 duplicate_target_name`) because a script names its collection. The owner is the admin who sent the request. Reply `201 {"pipeline": {...}, "token": "kp-..."}`. Form errors are `400` with `field`.

**Update**: `PUT` takes any of `title`, `owner_id`, `targets`, `new_collections`, `every_minutes`, `enabled`, `env_by_token` ([Read the variables](#read-the-variables)). The name never changes. Changing `owner_id` moves the files the pipeline uploaded and the target collections the old owner held to the new owner, in one transaction. A collection removed from `targets` keeps its files as they are (still marked as this pipeline's); a run that is already open keeps the targets it started with.

**Once**: `POST` body `{"adopt": true, "mass_delete": true}` (either may be left out, `false` clears). `adopt` lets the next run take over same-named files that no pipeline owns. `mass_delete` lets the next run remove files that would otherwise be [refused](#how-the-sync-works). Both are cleared by the next run that ends `ok` or `warning`; failed runs and dry runs leave them.

**Runs**: `GET .../runs?before=<run id>&limit=30` returns `{"runs": [<run without steps>], "more": true}`; `limit` is at most 100. `counts` in a run is the collection steps' counts added up.

**A step with its log**: the step as in a run, plus `"log": "06:14:09 downloaded 25 files\n..."`. The log is the last 256 KiB; `log_dropped` says it was cut.

**Close**: for a run whose script died. The run fails with "Closed by an admin at HH:MM UTC.", a step that was still running fails with that reason, steps that never started are skipped, and nothing is removed from the collections.

Collection step counts: `listed`, `unchanged`, `adopted`, `uploaded`, `waiting`, `indexed`, `failed`, `removed` (and `refused` when a removal was refused). Its log has `+ name` for a new file, `~ name` for a replaced one, `- name` for a removed one and `FAILED name: reason`.

### Stored secrets

A variable of a Kera-run pipeline can point at a named secret kept in one central, encrypted store (Admin > Pipelines > Secrets) instead of holding its own copy: `PUT /api/v1/admin/pipelines/{name}/env` with `{"name": "API_KEY", "secret_ref": "shared-token"}`. The variable then lists as `{"name": "API_KEY", "secret": true, "secret_ref": "shared-token", "value": null}`. Updating the secret updates every pipeline that references it from its next run. See [Kera-run pipelines](kera-run-pipelines.md#stored-secrets).

## How the sync works

1. **Plan.** The script lists the folder. Kera compares each file's SHA-256 with the file it holds under that name and answers `upload`, `unchanged`, `received` (the same content is already waiting for indexing). With a pending `adopt`, a same-named file that no pipeline owns is taken over instead of duplicated; two such files make the name `ambiguous` and it is not adopted.
2. **Upload.** Each upload is staged beside the old version, hidden from search, the file list and the chat tools. When the new version is indexed, the old file and its chunks are swapped out in one database transaction: a search sees the old document or the new one, never both and never neither. A file that cannot be read or indexed keeps its old version, fails its collection step and is offered again by the next run. A new file that yields no text also fails.
3. **Wait.** When the script finishes, the run waits for the files of this run to be indexed. The run is closed by whoever looks next (the script's own `finish`, the web page, the minute ticker).
4. **Remove.** Only if the listing was `complete`, the script reported no error and **no script step failed**, files this pipeline owns that this run did not list are removed. The removal is refused (the collection step gets a warning; nothing is removed) when the listing was empty, or when more than `max(5, half)` of the pipeline's files would go, unless an admin allowed it once.
5. **Close.** Steps that never started are skipped, the worst step decides the run's status, and the one-shot flags clear.

Consequences worth knowing:

- Replace is atomic per document, not per run. A crashed run can leave some documents new and some old; none is ever missing.
- A replaced document gets a new file id, so a chat citation of the old version stops opening.
- Names are flat. A rename is a delete and an add.
- One indexing worker serves the whole server, so a large first sync delays other uploads.
- Deleting a pipeline keeps the collections and the files; the files go back to "added by Kera".

## Schedules, lateness and the health URL

Kera does not run anything on a timer. **Expected every** (`every_minutes`) only tells Kera how often a good run should happen, so it can say **Late** and answer `503` on the health URL. `0` means no expectation.

A minute ticker keeps runs from hanging:

- a run whose script has not reported for 30 minutes, or has been running for 3 hours, is failed ("The script stopped reporting at 06:14 UTC."); the step that was running fails with the same text and steps that never started are skipped;
- a run whose script is done but whose files make no indexing progress for 30 minutes is failed, and the collection step names the files that were still waiting;
- other finished runs are closed as soon as their files are indexed.

Kera sends no alerts. Probe the health URL from something you already run:

```sh
curl -fsS -H "Authorization: Bearer $KERA_PIPELINE_TOKEN" "$KERA_URL/api/v1/pipelines/docs-sync/health" >/dev/null \
  || echo "docs-sync is late or failed" # post to your alerting here
```

## Recipes

**Cron** (every night at 02:30):

```
30 2 * * *  docker run --rm --env-file /etc/kera/docs-sync.env -v /srv/docs:/docs:ro ghcr.io/cdmx-in/kera pipeline push --collection "Product docs" --dir /docs
```

Set **Expected every** to `1440`. Exit code `75` means the previous run was still going; cron may ignore it.

**CI** (a GitHub Actions job after a docs change):

```yaml
publish-docs:
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v4
    - run: |
        docker run --rm \
          -e KERA_URL -e KERA_PIPELINE -e KERA_PIPELINE_TOKEN \
          -v "$PWD/docs:/docs:ro" \
          ghcr.io/cdmx-in/kera pipeline push --collection "Product docs" --dir /docs
      env:
        KERA_URL: https://kera.example.com
        KERA_PIPELINE: docs-sync
        KERA_PIPELINE_TOKEN: ${{ secrets.KERA_PIPELINE_TOKEN }}
```

**A script with its own fetching**: wrap it with `kera pipeline run`, print step markers, call `kera pipeline push` once per collection. The `kera` binary must be where the script runs; it may be older than the server (the command warns).

**Merged pull requests as a collection**: [`examples/pipelines/git-history`](../examples/pipelines/git-history/README.md) is such a script, ready to run by Kera or from cron. It publishes one file per month with titles, branch names and changed file names, which everyone who can read the collection then sees.

**First migration of a folder that was uploaded by hand**: tick **Adopt once** for the pipeline, run `kera pipeline push ... --dry-run` and read the plan ("adopt N, upload 0, remove 0"), run it for real, then look for files nobody owns:

```sql
SELECT f.filename FROM knowledge_file kf JOIN file f ON f.id = kf.file_id
WHERE kf.knowledge_id = ANY(<target ids>) AND kf.origin NOT LIKE 'pipeline:%';
```

## Limits

| What | Limit |
|---|---|
| One steps report | 1 MiB |
| Script steps per run | 100 (more are ignored) |
| Step name | 100 bytes |
| Error text | 2,000 characters |
| Log per step | last 256 KiB (`log_dropped`) |
| Log per run | 4 MiB (more is dropped) |
| Runs kept per pipeline | 50, trimmed when a run starts |
| Files in one listing | 20,000 |
| File name | one name, 200 bytes, no directories |
| File size | the server's upload limit (`files.max_mb`) |
| Idle script | 30 minutes without a report |
| Script phase | 3 hours |
| Indexing without progress | 30 minutes |

Logs and error texts are passed through a secret filter (keys, tokens, passwords in `key=value` pairs, private keys, URLs with credentials) and lose control characters before they are stored. The filter is a set of regular expressions: it catches common shapes, not every secret. Run views are admin-only.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `401` on every call | The token does not belong to the pipeline named in the URL, was rotated, or is not a `kp-` token. User sessions and API keys never work on these routes. |
| `403 pipeline_disabled` | The pipeline is switched off in the admin page. |
| `403 not_a_target` | The collection is not one of the pipeline's targets. Add it in the pipeline's form, or fix the name. |
| `409 run_active`, exit code 75 | A run is open. Wait for it, or close it in the admin page if its script died (it is closed by itself after 30 minutes without a report). |
| `409 reindexing` | The collection is moving to another embedding model. Sync again when that has finished. |
| A run is "failed" and the script exited 0 | A file could not be indexed (the collection step says which and why; the old version stays live), or a step was marked `fail`. |
| The run is "warning": removal refused | More than half of the files (or all of them) are missing from the listing. If that is right, tick **Allow removing once** and run again; if not, check the folder. |
| Files were not removed | The run failed, a script step failed, or the listing was not `complete`. Removal waits for a clean run. |
| "no text could be extracted" | The file has no text (a scan, an empty file). Add a text layer or remove it. |
| The same file is uploaded every run | Its content changes every run (a build date, a random id). Kera compares the SHA-256 of the bytes. |
| A same-named file added by hand appears twice | The pipeline does not own it. Use **Adopt once** to take it over, or delete the extra by hand. |
| Everything shows "late" | The expected interval is shorter than the schedule, or no run synced every target recently; a run that touches no collection does not count. |
| `kera pipeline run` prints "not reporting this run" | It could not reach Kera or the token is wrong; the command ran anyway. The message says why. |
| "the server is version X, this command is Y" | Update the `kera` binary or image; old commands keep working against newer servers for the calls above. |
