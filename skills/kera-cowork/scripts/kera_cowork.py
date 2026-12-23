#!/usr/bin/env python3
"""Build and tune your own Cowork scheduled tasks in Kera with your own API key.

Python 3 standard library only. It reaches only the routes a signed-in person uses for Cowork, as that person:
nothing here can see another user's tasks, and there is no generic "call any route" command.

Connection: run `setup --url <Kera address>` yourself in a terminal (the key is typed hidden and saved with mode
600 under ~/.config/kera-cowork), or set KERA_URL and KERA_API_KEY (both) in the environment. The key is sent only to
the host of the address, never printed, and redirects are refused.

Commands that change or start something, or spend tokens on writes, do nothing without --yes: they print what they
would do and exit 3. Pass --yes only after the person agreed to exactly that.

Runs of an on-server (local) assistant may have read mail or documents of local-only apps. For those, `summary`,
`task-get` and `tasks` give structure only (tool names, counts, sizes, tokens), never a tool result, report text,
note or error message, so that nothing a local run read reaches a hosted model through this skill. There is no flag
to override that. An assistant this script cannot find in the model list counts as local.

Output is JSON on stdout; progress and errors go to stderr.
"""
import argparse
import contextlib
import difflib
import getpass
import io
import json
import os
import re
import shutil
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent.parent
CONF_DIR = Path(os.environ.get("KERA_COWORK_HOME") or Path.home() / ".config" / "kera-cowork")
PLAIN_HTTP_OK = {"localhost", "127.0.0.1", "::1"}
ZIP_PATH = "/downloads/kera-cowork-skill.zip"
WITHHELD = "<withheld: run of a local assistant>"
# What a task body may carry (the server's form). Notes are written by the runs themselves, never by this script.
EDITABLE = ("title", "prompt", "model_id", "tool_ids", "features", "files", "frequency", "at_minute", "weekday",
            "window_start", "window_end", "timezone", "enabled", "share_runs")
TERMINAL = ("done", "stopped", "error", "needs_input")


def die(msg, code=1):
    print(msg, file=sys.stderr)
    sys.exit(code)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def _check_url(url):
    u = urllib.parse.urlsplit(url)
    if u.scheme not in ("http", "https") or not u.hostname:
        die("the Kera address must be an http(s) URL")
    if u.scheme == "http" and u.hostname not in PLAIN_HTTP_OK:
        die("the Kera address must be https unless it is a loopback address")
    return u


def _saved():
    try:
        return json.loads((CONF_DIR / "config.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _config():
    """(address, key). The environment pair wins as a unit, so a saved key never goes to another host."""
    url, key = os.environ.get("KERA_URL", ""), os.environ.get("KERA_API_KEY", "")
    if bool(url) != bool(key):
        die("set both KERA_URL and KERA_API_KEY, or neither (then the saved setup is used)")
    if not url:
        saved = _saved()
        url, key = saved.get("url", ""), saved.get("key", "")
    if not url or not key:
        die("not connected. The person runs this in their own terminal (the key is typed hidden, never given to Claude):\n"
            f"  python3 {Path(__file__).resolve()} setup --url <Kera address>")
    return _check_url(url), key


def call(method, path, body=None, auth=True, base=None, timeout=60):
    if base is None:
        base, key = _config()
    else:
        key = None
    if not path.startswith("/") or path.startswith("//"):
        die("path must start with a single /")
    url = f"{base.scheme}://{base.netloc}{base.path.rstrip('/')}{path}"
    t = urllib.parse.urlsplit(url)
    if (t.scheme, t.netloc.lower()) != (base.scheme, base.netloc.lower()):
        die("refusing: the request host differs from the Kera address")
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method)
    # Cloudflare answers 403 to urllib's default agent ("Python-urllib/3.x"), so a Kera behind it needs a name of our own.
    req.add_header("User-Agent", f"kera-cowork-skill/{local_version()}")
    if auth and key:
        req.add_header("Authorization", "Bearer " + key)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.build_opener(_NoRedirect).open(req, timeout=timeout) as r:
            out = r.read()
            return out if path.endswith(".zip") else (json.loads(out) if out.strip() else None)
    except urllib.error.HTTPError as e:
        text = e.read().decode("utf-8", "replace")
        try:
            j = json.loads(text)
            text = f"{j.get('code', '')}: {j.get('detail') or j.get('message') or text}" + (f" (field {j['field']})" if j.get("field") else "")
        except ValueError:
            text = text[:300]
        die(f"HTTP {e.code} {method} {path.split('?')[0]}: {text}")
    except urllib.error.URLError as e:
        die(f"cannot reach the server: {e.reason}")


def show(v):
    print(json.dumps(v, indent=2, ensure_ascii=False))


def need_yes(args, plan):
    if not getattr(args, "yes", False):
        print("NOT DONE. Ask the person first, then repeat with --yes.\nPlan: " + plan, file=sys.stderr)
        sys.exit(3)


def read_body(src):
    try:
        body = json.loads(sys.stdin.read() if src == "-" else Path(src).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        die(f"cannot read JSON from {src}: {e}")
    if not isinstance(body, dict):
        die("the task file must be a JSON object")
    unknown = sorted(set(body) - set(EDITABLE))
    if unknown:
        die(f"not task fields: {', '.join(unknown)}. Allowed: {', '.join(EDITABLE)}")
    return body


def iso(epoch):
    return None if epoch is None else datetime.fromtimestamp(epoch, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---- locality ---------------------------------------------------------------------------------------------------

def models():
    """{model id: is it local}. Anything missing from this map counts as local (see is_local)."""
    return {m["id"]: bool(m.get("local")) for m in call("GET", "/api/models")["data"]}


def is_local(m, model_id):
    return m.get(model_id, True)


# ---- connection, version, update --------------------------------------------------------------------------------

def local_version():
    try:
        return (SKILL_DIR / "VERSION").read_text(encoding="utf-8").strip()
    except OSError:
        return "unknown"


def server_version(base):
    try:
        with contextlib.redirect_stderr(io.StringIO()):  # offline or a failing server is no reason to print anything
            return call("GET", "/api/version", auth=False, base=base, timeout=5)["version"]
    except (SystemExit, KeyError, TypeError):
        return None


def hint_if_stale():
    """At most once a day: one stderr line when the skill and the server differ. Never fails a command."""
    if os.environ.get("KERA_COWORK_NO_UPDATE_CHECK"):
        return
    stamp = CONF_DIR / "last_check"
    try:
        if time.time() - stamp.stat().st_mtime < 86400:
            return
    except OSError:
        pass
    try:
        url = os.environ.get("KERA_URL") or _saved().get("url", "")
        if not url:
            return
        CONF_DIR.mkdir(parents=True, exist_ok=True)
        stamp.touch()  # before the attempt: one try a day, even when the server is down
        sv, lv = server_version(_check_url(url)), local_version()
        if sv and lv != "unknown" and sv != lv and "dev" not in (sv, lv):
            print(f"skill {lv}, server {sv}: run `kera_cowork.py update` (ask the person first)", file=sys.stderr)
    except (SystemExit, OSError):
        pass


def c_version(a):
    base, _ = _config()
    show({"skill": local_version(), "server": server_version(base)})


def c_setup(a):
    if not sys.stdin.isatty():
        die("setup must be run by the person in their own terminal: the key is typed hidden and Claude must never see it.\n"
            f"  python3 {Path(__file__).resolve()} setup --url <Kera address>")
    saved = _saved()
    url = a.url or saved.get("url", "")
    if not url:
        die("give the Kera address: setup --url https://...")
    _check_url(url)
    key = saved.get("key", "")
    if a.url or not key:
        key = getpass.getpass("Kera API key (Settings > Account > API keys; typed hidden): ").strip()
        if not key.startswith("sk-"):
            die("that does not look like a Kera API key (they start with sk-)")
        CONF_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd = os.open(CONF_DIR / "config.json", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump({"url": url.rstrip("/"), "key": key}, f)
        os.chmod(CONF_DIR / "config.json", 0o600)
    os.environ["KERA_URL"], os.environ["KERA_API_KEY"] = url, key
    print("saved. Checking the connection...", file=sys.stderr)
    c_whoami(a)


def c_whoami(a):
    me = call("GET", "/api/v1/auths/")
    perms = (me.get("permissions") or {}).get("features") or {}
    show({"name": me.get("name"), "email": me.get("email"), "role": me.get("role"),
          "cowork": bool(perms.get("cowork")), "cowork_schedule": bool(perms.get("cowork_schedule")),
          "skill": local_version()})
    if not perms.get("cowork_schedule"):
        print("note: this account may not schedule tasks (features.cowork_schedule is off); ask an admin", file=sys.stderr)


def _unpack(blob, dest):
    try:
        z = zipfile.ZipFile(io.BytesIO(blob))
    except zipfile.BadZipFile:  # an older Kera answers this path with its web page (status 200); a proxy may send a challenge page
        die("refusing the update: the server did not send a zip (is this Kera new enough to offer the skill?)")
    with z:
        for n in z.namelist():
            p = Path(n)
            if p.is_absolute() or ".." in p.parts or p.parts[:1] != ("kera-cowork",):
                die(f"refusing the update: unexpected path {n!r} in the zip")
        z.extractall(dest)
    root = dest / "kera-cowork"
    if not (root / "SKILL.md").is_file() or not (root / "scripts" / "kera_cowork.py").is_file():
        die("refusing the update: the zip holds no kera-cowork skill")
    return root


def c_update(a):
    base, _ = _config()
    if SKILL_DIR.name != "kera-cowork":
        die(f"this copy lives in a folder called {SKILL_DIR.name!r}, not kera-cowork: reinstall with the install command")
    old, new = local_version(), server_version(base)
    plan = f"replace {SKILL_DIR} with the skill {new or '?'} from {base.netloc} (now {old}); your saved key is not touched"
    if sys.stdin.isatty():  # the person typed it themselves
        print(plan, file=sys.stderr)
    else:
        need_yes(a, plan)
    blob = call("GET", ZIP_PATH, auth=False, base=base, timeout=120)
    with tempfile.TemporaryDirectory(dir=SKILL_DIR.parent, prefix=".kera-cowork-new-") as tmp:
        fresh = _unpack(blob, Path(tmp))
        spare = SKILL_DIR.with_name(".kera-cowork-old")
        shutil.rmtree(spare, ignore_errors=True)
        SKILL_DIR.rename(spare)
        try:
            fresh.rename(SKILL_DIR)
        except OSError:
            spare.rename(SKILL_DIR)  # put the old one back
            raise
        shutil.rmtree(spare, ignore_errors=True)
    show({"updated": True, "from": old, "to": (SKILL_DIR / "VERSION").read_text(encoding="utf-8").strip()})


# ---- assistants, apps, tasks -------------------------------------------------------------------------------------

def c_assistants(a):
    show([{"id": m["id"], "name": m.get("name"), "local": bool(m.get("local")),
           "assistant_of": (m.get("info") or {}).get("base_model_id") or None,
           "switches": m.get("features"), "toolIds": m.get("toolIds")}
          for m in call("GET", "/api/models")["data"]])


def c_apps(a):
    """Apps for tool_ids. Built-in tools (web, files, knowledge, code) have no id to give: the assistant's switches control them."""
    show([{"id": t["id"], "name": t.get("name"), "kind": t.get("kind"), "connected": bool(t.get("authenticated")),
           "local_only": bool(t.get("local_only")), "error": t.get("error") or None, "functions": t.get("functions")}
          for t in call("GET", "/api/v1/tools/") if t.get("kind") != "builtin"])


def task_view(t, local, full=False):
    keys = ("id", "title", "model_id", "tool_ids", "frequency", "at_minute", "weekday", "window_start", "window_end",
            "timezone", "enabled", "share_runs", "last_status", "last_chat_id")
    out = {k: t.get(k) for k in keys}
    out.update(local=local, next_run=iso(t.get("next_run_at")), last_run=iso(t.get("last_run_at")),
               last_error=(WITHHELD if t.get("last_error") else "") if local else t.get("last_error", ""))
    if full:
        out.update(prompt=t.get("prompt"), features=t.get("features"), files=t.get("files"),
                   notes=(WITHHELD if t.get("notes") else "") if local else t.get("notes", ""))
    return out


def get_task(task_id):
    for t in call("GET", "/api/v1/cowork/schedules"):
        if t["id"] == task_id:
            return t
    die(f"no scheduled task {task_id} of yours (see: tasks)")


def c_tasks(a):
    m = models()
    show([task_view(t, is_local(m, t["model_id"])) for t in call("GET", "/api/v1/cowork/schedules")])


def c_task_get(a):
    t = get_task(a.id)
    if a.out:
        Path(a.out).write_text(json.dumps({k: t.get(k) for k in EDITABLE}, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"wrote {a.out}: edit it, then `preview`, `test`, and `update {a.id} {a.out}`", file=sys.stderr)
    show(task_view(t, is_local(models(), t["model_id"]), full=True))


def c_preview(a):
    body = read_body(a.file)
    tz = body.get("timezone", "")
    runs = call("POST", "/api/v1/cowork/schedules/preview",
                {k: body[k] for k in ("frequency", "at_minute", "weekday", "window_start", "window_end", "timezone")
                 if k in body})["runs"]
    try:
        from zoneinfo import ZoneInfo
        local = [datetime.fromtimestamp(r, ZoneInfo(tz)).strftime("%a %Y-%m-%d %H:%M %Z") for r in runs]
    except Exception:  # no tz database here: the UTC times are still right
        local = None
    show({"next_runs_utc": [iso(r) for r in runs], "next_runs_local": local})


def c_test(a):
    body = read_body(a.file)
    if a.writes:
        need_yes(a, "run ONE test that is allowed to make real changes in the person's connected apps")
    print("starting one test run: it reads the person's connected apps for real (writes are off unless --writes)", file=sys.stderr)
    body = {k: v for k, v in body.items() if k in ("title", "prompt", "model_id", "tool_ids", "features", "files")}
    body["allow_writes"] = bool(a.writes)
    show(call("POST", "/api/v1/cowork/test-run", body))


def c_wait(a):
    deadline, last, misses = time.time() + a.timeout, None, 0
    while True:
        it = next((i for i in call("GET", "/api/v1/cowork") if i["id"] == a.chat), None)
        if it is None:
            misses += 1
            if misses >= 3:
                die("that run is not in your Cowork list (wrong id, or archived)")
        elif it["status"] != last:
            last = it["status"]
            print(f"status: {last}", file=sys.stderr)
        if it and it["status"] in TERMINAL:
            show({"id": it["id"], "title": it["title"], "status": it["status"], "files": it.get("files")})
            return
        if time.time() > deadline:
            die(f"still running after {a.timeout} s: run wait again", 4)
        time.sleep(10)


def c_runs(a):
    t = get_task(a.id)
    prefix = t["title"] + " · "
    runs = [i for i in call("GET", "/api/v1/cowork") if i["title"].startswith(prefix) and not i.get("test")]
    runs.sort(key=lambda i: i["created_at"], reverse=True)
    show({"note": "matched by title; the one marked exact is the task's own last run (a list holds your 200 newest tasks)",
          "runs": [{"id": i["id"], "title": i["title"], "status": i["status"], "model": i.get("model"),
                    "files": i.get("files"), "created": iso(i["created_at"]), "exact": i["id"] == t.get("last_chat_id")}
                   for i in runs[:a.last]]})


# ---- summary -----------------------------------------------------------------------------------------------------

LEFT_OUT = re.compile(r"^Test run: tools that may change things are not available \([^)\n]*\)")


def analyse(chat, local):
    """Structure of one run. With local=True nothing a tool or the model wrote leaves this function."""
    msgs = [m for m in (chat.get("chat") or {}).get("messages", []) if m.get("role") == "assistant"]
    calls, tokens, compactions, texts, failed = [], {"prompt": 0, "completion": 0}, 0, [], []
    error = None
    for m in msgs:
        u = m.get("usage") or {}
        tokens["prompt"] += int(u.get("prompt_tokens") or 0)
        tokens["completion"] += int(u.get("completion_tokens") or 0)
        if m.get("error"):
            e = m["error"]
            error = e.get("message") if isinstance(e, dict) else str(e)
        for p in m.get("parts") or []:
            if p.get("type") == "compaction":
                compactions += 1
            elif p.get("type") == "text" and p.get("text"):
                texts.append(p["text"])
            elif p.get("type") == "steps":
                calls.extend(p.get("steps") or [])
    by_tool, seen = {}, {}
    for s in calls:
        name = f"{s.get('server') or '?'}/{s.get('name')}"
        row = by_tool.setdefault(name, {"calls": 0, "failed": 0, "result_chars": 0})
        row["calls"] += 1
        row["result_chars"] += len(s.get("output") or "")
        if s.get("status") == "error":
            row["failed"] += 1
            if not local:
                failed.append({"tool": name, "result_start": (s.get("output") or "")[:300]})
        key = (name, json.dumps(s.get("args"), sort_keys=True, default=str))
        seen[key] = seen.get(key, 0) + 1
    repeated = [{"tool": k[0], "times": n, **({} if local else {"args_start": k[1][:120]})} for k, n in seen.items() if n > 1]
    started, ended = chat.get("created_at"), chat.get("updated_at")
    last = msgs[-1] if msgs else {}
    out = {"chat_id": chat.get("id"), "title": chat.get("title"), "local": local,
           "model": last.get("model") or ((chat.get("chat") or {}).get("models") or [None])[-1],
           "status": last.get("status"), "seconds": (ended - started) if started and ended else None, "tokens": tokens,
           "tool_calls": {"total": len(calls), "failed": sum(r["failed"] for r in by_tool.values()), "by_tool": by_tool},
           "repeated_calls": sorted(repeated, key=lambda r: -r["times"]), "compactions": compactions,
           "left_out": (LEFT_OUT.match(texts[0]).group(0) if texts and LEFT_OUT.match(texts[0]) else None),
           "has_error": error is not None, "report_chars": len(texts[-1]) if texts else 0}
    if local:
        out["error"] = WITHHELD if error else None
        out["withheld"] = "run of a local assistant: tool results, arguments, report and error text are not shown"
    else:
        out.update(error=error, failed_calls=failed[:10], report=(texts[-1][:6000] if texts else ""))
    return out


def c_summary(a):
    chat = call("GET", f"/api/v1/chats/{urllib.parse.quote(a.chat, safe='')}")
    m = models()
    msgs = [x for x in (chat.get("chat") or {}).get("messages", []) if x.get("role") == "assistant"]
    mid = (msgs[-1].get("model") if msgs else None) or ((chat.get("chat") or {}).get("models") or [None])[-1]
    show(analyse(chat, is_local(m, mid)))


# ---- writes (all ask first) ----------------------------------------------------------------------------------------

def _short(v):
    s = json.dumps(v, ensure_ascii=False) if not isinstance(v, str) else v
    return s if len(s) <= 200 else s[:200] + f"... ({len(s)} chars)"


def plan_diff(old, new):
    lines = []
    for k, v in new.items():
        if old.get(k) == v:
            continue
        if isinstance(v, str) and (len(v) > 200 or "\n" in v):
            d = difflib.unified_diff(str(old.get(k, "")).splitlines(), v.splitlines(), "before", "after", lineterm="", n=1)
            lines.append(f"{k}:\n" + "\n".join(d))
        else:
            lines.append(f"{k}: {_short(old.get(k))} -> {_short(v)}")
    return "\n".join(lines) or "(no field changes)"


def c_create(a):
    body = read_body(a.file)
    need_yes(a, f"create the scheduled task {body.get('title')!r}: {body.get('frequency')} on {body.get('model_id')}, "
                f"{len(body.get('tool_ids') or [])} app(s); it starts running on its timetable")
    t = call("POST", "/api/v1/cowork/schedules", body)
    show(task_view(t, is_local(models(), t["model_id"]), full=True))


def patch(a, fields, why):
    t = get_task(a.id)
    need_yes(a, f"{why} {t['title']!r} ({a.id}):\n" + plan_diff(t, fields))
    show(task_view(call("PUT", f"/api/v1/cowork/schedules/{a.id}", fields), is_local(models(), fields.get("model_id", t["model_id"])), full=True))


def c_update_task(a):
    patch(a, read_body(a.file), "change the scheduled task")


def c_pause(a):
    patch(a, {"enabled": False}, "pause")


def c_resume(a):
    patch(a, {"enabled": True}, "resume")


def c_share_runs(a):
    patch(a, {"share_runs": a.state == "on"}, f"turn sharing of each finished run {a.state} for")


def c_run_now(a):
    t = get_task(a.id)
    need_yes(a, f"run {t['title']!r} now, for real (it may write to the person's apps), outside its timetable")
    show(call("POST", f"/api/v1/cowork/schedules/{a.id}/run"))


def c_delete(a):
    t = get_task(a.id)
    need_yes(a, f"delete the scheduled task {t['title']!r} ({a.id}) for good; its past runs stay under Tasks")
    show(call("DELETE", f"/api/v1/cowork/schedules/{a.id}"))


def build_parser():
    p = argparse.ArgumentParser(prog="kera_cowork.py", description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)

    def add(name, fn, help, *args, yes=False):
        s = sub.add_parser(name, help=help)
        for flag, kw in args:
            s.add_argument(flag, **kw)
        if yes:
            s.add_argument("--yes", action="store_true", help="the person agreed to the printed plan")
        s.set_defaults(fn=fn)
        return s

    ID = ("id", {"help": "scheduled task id (see: tasks)"})
    add("version", c_version, "skill version and the server's")
    add("update", c_update, "replace this skill with the server's current one", yes=True)
    add("setup", c_setup, "the person saves the address and key (run in a terminal)", ("--url", {"help": "Kera address"}))
    add("whoami", c_whoami, "who the key belongs to and what it may do")
    add("assistants", c_assistants, "assistants you may use: local or hosted, switches, attached apps")
    add("apps", c_apps, "apps (tool servers): connected, local-only, errors, functions")
    add("tasks", c_tasks, "your scheduled tasks")
    add("task-get", c_task_get, "one task in full; --out writes an editable body", ID, ("--out", {"help": "write the editable fields to this file"}))
    add("preview", c_preview, "next three runs of the timetable in a task file", ("file", {"help": "task JSON ('-' = stdin)"}))
    add("test", c_test, "one test run of a task file (read-only unless --writes)", ("file", {"help": "task JSON ('-' = stdin)"}),
        ("--writes", {"action": "store_true", "help": "let the test change things in the person's apps"}), yes=True)
    add("wait", c_wait, "wait until a run is no longer running", ("chat", {"help": "chat id from test / run-now"}),
        ("--timeout", {"type": int, "default": 1800}))
    add("summary", c_summary, "structure, tool calls, tokens (and for hosted runs the report) of one run", ("chat", {"help": "chat id"}))
    add("runs", c_runs, "recent runs of a task", ID, ("--last", {"type": int, "default": 5}))
    add("create", c_create, "create a scheduled task from a file", ("file", {"help": "task JSON ('-' = stdin)"}), yes=True)
    add("update-task", c_update_task, "change fields of a task from a file", ID, ("file", {"help": "task JSON, only the fields to change"}), yes=True)
    add("pause", c_pause, "stop a task's timetable", ID, yes=True)
    add("resume", c_resume, "start a task's timetable again", ID, yes=True)
    add("share-runs", c_share_runs, "share each finished run as a read-only snapshot, on or off", ID,
        ("state", {"choices": ["on", "off"]}), yes=True)
    add("run-now", c_run_now, "run a task now, for real", ID, yes=True)
    add("delete", c_delete, "delete a task", ID, yes=True)
    return p


def main(argv=None):
    a = build_parser().parse_args(argv)
    if a.cmd not in ("setup", "update", "version"):
        hint_if_stale()
    a.fn(a)


if __name__ == "__main__":
    main()
