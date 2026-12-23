#!/usr/bin/env python3
"""Offline tests for kera_cowork.py: a fake Kera on loopback, no real server, no real key.
Run: python3 -I test_kera_cowork.py   (from this folder or anywhere)"""
import contextlib
import io
import json
import os
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import kera_cowork as kc  # noqa: E402

KEY = "sk-" + "made-up-" * 3  # built, not written out, so no secret scanner takes it for a key
SECRET = "SECRET-MARKER-9f3"  # text that must never reach the output of a local run


def zip_of(files):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, data in files.items():
            z.writestr(name, data)
    return buf.getvalue()


class Fake:
    """routes: {(METHOD, path): (status, obj | bytes)}; log: [(METHOD, path, authorization)]."""

    def __init__(self):
        self.routes, self.log, self.agents = {}, [], []
        fake = self

        class H(BaseHTTPRequestHandler):
            def _do(self):
                fake.log.append((self.command, self.path, self.headers.get("Authorization")))
                fake.agents.append(self.headers.get("User-Agent"))
                n = int(self.headers.get("Content-Length") or 0)
                if n:
                    fake.last_body = json.loads(self.rfile.read(n))
                status, body = fake.routes.get((self.command, self.path), (404, {"detail": "no route", "code": "not_found"}))
                if callable(body):
                    status, body = body()
                data = body if isinstance(body, bytes) else json.dumps(body).encode()
                self.send_response(status)
                if status == 302:
                    self.send_header("Location", "https://elsewhere.invalid/x")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = do_PUT = do_DELETE = _do

            def log_message(self, *a):
                pass

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.srv.server_address[1]}"
        threading.Thread(target=lambda: self.srv.serve_forever(poll_interval=0.01), daemon=True).start()

    def close(self):
        self.srv.shutdown()


def run(*argv):
    """(exit code, stdout, stderr) of one command, in-process."""
    out, err, code = io.StringIO(), io.StringIO(), 0
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        try:
            kc.main(list(argv))
        except SystemExit as e:
            code = e.code if isinstance(e.code, int) else 1
    return code, out.getvalue(), err.getvalue()


MODELS = {"object": "list", "data": [
    {"id": "hosted-a", "name": "Hosted", "local": False, "info": {"base_model_id": None}},
    {"id": "local-a", "name": "Local", "local": True, "info": {"base_model_id": "x"}}]}


def task(**kw):
    t = {"id": "t1", "title": "Daily sheet", "prompt": "Fill the sheet", "model_id": "hosted-a", "tool_ids": ["sheets"],
         "features": None, "files": [], "frequency": "daily", "at_minute": 540, "weekday": 0, "window_start": 0, "window_end": 0,
         "timezone": "Asia/Kolkata",
         "enabled": True, "notes": "n", "next_run_at": 1800000000, "last_run_at": 1799990000, "last_chat_id": "c1",
         "last_status": "done", "last_error": "", "share_runs": False}
    t.update(kw)
    return t


def chat(model, parts_text="Done. Sheet has 12 rows.", err=None):
    step = lambda status, out, args: {"callId": "x", "name": "read_range", "server": "sheets", "args": args,
                                      "status": status, "output": out}
    msg = {"id": "m2", "role": "assistant", "model": model, "status": "error" if err else "done", "usage": {"prompt_tokens": 1000, "completion_tokens": 200},
           "parts": [{"type": "text", "text": "Test run: tools that may change things are not available (write_range)\nplan"},
                     {"type": "steps", "steps": [step("done", "rows " + SECRET, {"q": SECRET}), step("done", "rows " + SECRET, {"q": SECRET}),
                                                 step("error", "boom " + SECRET, {"q": "other"})]},
                     {"type": "compaction"}, {"type": "text", "text": parts_text + " " + SECRET}]}
    if err:
        msg["error"] = {"message": err + " " + SECRET, "content": err}
    return {"id": "c1", "title": "Daily sheet · 2 Jan 09:00", "created_at": 1000, "updated_at": 1095,
            "chat": {"models": [model], "messages": [{"id": "m1", "role": "user", "content": "go"}, msg]}}


class T(unittest.TestCase):
    def setUp(self):
        self.fake = Fake()
        self.home = tempfile.TemporaryDirectory()
        self.saved = (kc.CONF_DIR, dict(os.environ))
        kc.CONF_DIR = Path(self.home.name) / "conf"
        os.environ.pop("KERA_COWORK_NO_UPDATE_CHECK", None)
        os.environ.update(KERA_URL=self.fake.url, KERA_API_KEY=KEY, KERA_COWORK_NO_UPDATE_CHECK="1")
        self.fake.routes[("GET", "/api/models")] = (200, MODELS)

    def tearDown(self):
        self.fake.close()
        self.home.cleanup()
        kc.CONF_DIR = self.saved[0]
        os.environ.clear()
        os.environ.update(self.saved[1])

    # -- the gate and the host guard
    def test_writes_ask_first(self):
        self.fake.routes[("GET", "/api/v1/cowork/schedules")] = (200, [task()])
        self.fake.routes[("DELETE", "/api/v1/cowork/schedules/t1")] = (200, True)
        code, out, err = run("delete", "t1")
        self.assertEqual(code, 3)
        self.assertIn("NOT DONE", err)
        self.assertFalse([m for m, *_ in self.fake.log if m == "DELETE"])
        self.assertEqual(run("delete", "t1", "--yes")[0], 0)
        self.assertEqual([m for m, *_ in self.fake.log if m == "DELETE"], ["DELETE"])

    def test_update_shows_the_field_diff_and_pause_is_a_one_field_change(self):
        self.fake.routes[("GET", "/api/v1/cowork/schedules")] = (200, [task()])
        self.fake.routes[("PUT", "/api/v1/cowork/schedules/t1")] = (200, lambda: (200, task(enabled=False)))
        code, _, err = run("pause", "t1")
        self.assertEqual(code, 3)
        self.assertIn("enabled: true -> false", err)
        self.assertEqual(run("pause", "t1", "--yes")[0], 0)
        self.assertEqual(self.fake.last_body, {"enabled": False})

    def test_unknown_fields_are_refused(self):
        f = Path(self.home.name) / "t.json"
        f.write_text(json.dumps({"title": "x", "notes": "sneaky"}))
        code, _, err = run("create", str(f), "--yes")
        self.assertNotEqual(code, 0)
        self.assertIn("notes", err)
        self.assertFalse([m for m, *_ in self.fake.log if m == "POST"])

    def test_key_goes_only_to_the_configured_host_and_is_never_printed(self):
        self.fake.routes[("GET", "/api/v1/cowork/schedules")] = (200, [task()])
        _, out, err = run("tasks")
        self.assertNotIn(KEY, out + err)
        self.assertTrue(all(a == "Bearer " + KEY for m, p, a in self.fake.log if p != "/api/version"))
        self.fake.routes[("GET", "/api/v1/cowork")] = (302, {})
        code, out, err = run("runs", "t1")  # a redirect to another host is not followed
        self.assertNotEqual(code, 0)
        self.assertNotIn("elsewhere", out)
        self.assertNotIn(KEY, out + err)

    def test_every_request_names_itself_so_cloudflare_does_not_refuse_it(self):
        # a Kera behind Cloudflare answers 403 to urllib's default "Python-urllib/3.x"
        self.fake.routes[("GET", "/api/v1/cowork/schedules")] = (200, [])
        self.fake.routes[("GET", "/api/version")] = (200, {"version": "v1"})
        self.fake.routes[("GET", "/downloads/kera-cowork-skill.zip")] = (200, zip_of(
            {"kera-cowork/SKILL.md": "new", "kera-cowork/VERSION": "v2.0.0", "kera-cowork/scripts/kera_cowork.py": "# new"}))
        self._installed("v1.0.0")
        run("tasks")
        run("version")
        run("update", "--yes")  # public routes too: the zip and the version
        self.assertGreaterEqual(len(self.fake.agents), 4)
        self.assertTrue(all(a and a.startswith("kera-cowork-skill/") for a in self.fake.agents), self.fake.agents)

    def test_only_one_of_the_two_env_vars_is_refused(self):
        del os.environ["KERA_API_KEY"]
        code, _, err = run("tasks")
        self.assertNotEqual(code, 0)
        self.assertIn("both KERA_URL and KERA_API_KEY", err)

    def test_setup_refuses_without_a_terminal(self):
        code, _, err = run("setup", "--url", self.fake.url)
        self.assertNotEqual(code, 0)
        self.assertIn("in their own terminal", err)

    # -- locality
    def test_summary_hosted_shows_text_local_shows_structure_only(self):
        self.fake.routes[("GET", "/api/v1/chats/c1")] = (200, chat("hosted-a", err="app not connected"))
        _, out, _ = run("summary", "c1")
        h = json.loads(out)
        self.assertFalse(h["local"])
        self.assertIn(SECRET, out)
        self.assertEqual(h["tool_calls"], {"total": 3, "failed": 1, "by_tool": {"sheets/read_range": {"calls": 3, "failed": 1, "result_chars": h["tool_calls"]["by_tool"]["sheets/read_range"]["result_chars"]}}})
        self.assertEqual(h["repeated_calls"][0]["times"], 2)
        self.assertEqual(h["tokens"], {"prompt": 1000, "completion": 200})
        self.assertEqual(h["seconds"], 95)
        self.assertEqual(h["compactions"], 1)
        self.assertEqual(h["left_out"], "Test run: tools that may change things are not available (write_range)")
        for model in ("local-a", "not-in-the-list"):  # unknown counts as local
            self.fake.routes[("GET", "/api/v1/chats/c1")] = (200, chat(model, err="app not connected"))
            _, out, _ = run("summary", "c1")
            l = json.loads(out)
            self.assertTrue(l["local"], model)
            self.assertNotIn(SECRET, out)
            self.assertNotIn("Sheet has", out)
            self.assertNotIn("not connected", out)
            self.assertEqual((l["tool_calls"]["total"], l["tool_calls"]["failed"], l["repeated_calls"][0]["times"]), (3, 1, 2))
            self.assertNotIn("args_start", json.dumps(l))
            self.assertEqual(l["error"], kc.WITHHELD)

    def test_tasks_withhold_what_a_local_run_wrote(self):
        self.fake.routes[("GET", "/api/v1/cowork/schedules")] = (200, [task(model_id="local-a", last_error="read SECRET-MARKER-9f3", notes=SECRET)])
        _, out, _ = run("tasks")
        self.assertNotIn(SECRET, out)
        _, out, _ = run("task-get", "t1")
        self.assertNotIn(SECRET, out)
        self.assertIn("Fill the sheet", out)  # the person's own instruction stays
        self.fake.routes[("GET", "/api/v1/cowork/schedules")] = (200, [task(last_error="e", notes="kept notes")])
        self.assertIn("kept notes", run("task-get", "t1")[1])

    def test_task_get_out_is_editable_and_has_no_notes(self):
        self.fake.routes[("GET", "/api/v1/cowork/schedules")] = (200, [task()])
        f = Path(self.home.name) / "out.json"
        run("task-get", "t1", "--out", str(f))
        body = json.loads(f.read_text())
        self.assertEqual(set(body), set(kc.EDITABLE))
        self.assertEqual(kc.read_body(str(f))["title"], "Daily sheet")

    # -- runs and waiting
    def test_runs_match_by_title_and_mark_the_exact_one(self):
        self.fake.routes[("GET", "/api/v1/cowork/schedules")] = (200, [task()])
        mk = lambda i, t, ts, **k: {"id": i, "title": t, "status": "done", "model": "hosted-a", "files": 0, "created_at": ts, **k}
        self.fake.routes[("GET", "/api/v1/cowork")] = (200, [mk("c1", "Daily sheet · 2 Jan 09:00", 5), mk("c0", "Daily sheet · 1 Jan 09:00", 4),
                                                             mk("tt", "Test · Daily sheet", 6, test=True), mk("o", "Other · 2 Jan", 7)])
        runs = json.loads(run("runs", "t1")[1])["runs"]
        self.assertEqual([r["id"] for r in runs], ["c1", "c0"])
        self.assertEqual([r["exact"] for r in runs], [True, False])

    def test_wait_returns_when_the_run_is_no_longer_running(self):
        seq = iter(["running", "running", "done"])
        self.fake.routes[("GET", "/api/v1/cowork")] = (200, lambda: (200, [{"id": "c9", "title": "t", "status": next(seq), "files": 2}]))
        real, kc.time.sleep = kc.time.sleep, lambda s: None
        try:
            code, out, err = run("wait", "c9")
        finally:
            kc.time.sleep = real
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["status"], "done")
        self.assertEqual(err.count("status:"), 2)  # running (once), done: quiet unless it changes

    def test_test_run_is_read_only_unless_asked(self):
        self.fake.routes[("POST", "/api/v1/cowork/test-run")] = (200, {"chat_id": "c5"})
        f = Path(self.home.name) / "t.json"
        body = {k: task()[k] for k in kc.EDITABLE}
        f.write_text(json.dumps(body))
        self.assertEqual(run("test", str(f))[0], 0)
        self.assertIs(self.fake.last_body["allow_writes"], False)
        self.assertNotIn("frequency", self.fake.last_body)
        self.assertEqual(run("test", str(f), "--writes")[0], 3)

    def test_preview_sends_the_hours(self):
        self.fake.routes[("POST", "/api/v1/cowork/schedules/preview")] = (200, {"runs": [1800000000]})
        f = Path(self.home.name) / "t.json"
        f.write_text(json.dumps({"frequency": "hourly", "at_minute": 5, "window_start": 1320, "window_end": 360,
                                 "timezone": "UTC"}))
        self.assertEqual(run("preview", str(f))[0], 0)
        self.assertEqual((self.fake.last_body["window_start"], self.fake.last_body["window_end"]), (1320, 360))

    # -- version and update
    def _installed(self, version):
        d = Path(self.home.name) / "skills" / "kera-cowork"
        (d / "scripts").mkdir(parents=True)
        (d / "SKILL.md").write_text("old")
        (d / "stale.txt").write_text("removed upstream")
        (d / "VERSION").write_text(version)
        kc.SKILL_DIR = d
        return d

    def test_update_replaces_the_folder_and_removes_stale_files(self):
        d = self._installed("v1.0.0")
        good = zip_of({"kera-cowork/SKILL.md": "new", "kera-cowork/VERSION": "v2.0.0", "kera-cowork/scripts/kera_cowork.py": "# new"})
        self.fake.routes[("GET", "/downloads/kera-cowork-skill.zip")] = (200, good)
        self.fake.routes[("GET", "/api/version")] = (200, {"version": "v2.0.0"})
        code = run("update")[0]
        self.assertEqual(code, 3)  # no terminal here, as when Claude runs it: asks first
        self.assertTrue((d / "stale.txt").exists())
        self.assertEqual(run("update", "--yes")[0], 0)
        self.assertEqual((d / "VERSION").read_text(), "v2.0.0")
        self.assertFalse((d / "stale.txt").exists())
        self.assertFalse((d.parent / ".kera-cowork-old").exists())
        self.assertEqual([p.name for p in d.parent.iterdir()], ["kera-cowork"])
        self.assertTrue(all(a is None for m, p, a in self.fake.log if p.endswith(".zip")))

    def test_update_refuses_a_zip_that_escapes_or_is_not_the_skill(self):
        d = self._installed("v1.0.0")
        self.fake.routes[("GET", "/api/version")] = (200, {"version": "v2.0.0"})
        ok = {"kera-cowork/SKILL.md": "x", "kera-cowork/VERSION": "v2.0.0", "kera-cowork/scripts/kera_cowork.py": "# x"}
        # each is a complete skill plus one stray entry, so only the path rule can be what refuses it
        for bad in (zip_of({**ok, "kera-cowork/../evil.txt": "x"}), zip_of({**ok, "/abs.txt": "x"}), zip_of({**ok, "other/x.txt": "x"}),
                    zip_of({"kera-cowork/README": "no skill file"})):
            self.fake.routes[("GET", "/downloads/kera-cowork-skill.zip")] = (200, bad)
            code, _, err = run("update", "--yes")
            self.assertNotEqual(code, 0)
            self.assertIn("refusing the update", err)
            self.assertEqual((d / "VERSION").read_text(), "v1.0.0")
            self.assertFalse((d.parent.parent / "evil.txt").exists())

    def test_update_says_so_when_the_server_sends_a_page_and_not_a_zip(self):
        d = self._installed("v1.0.0")
        self.fake.routes[("GET", "/api/version")] = (200, {"version": "v2.0.0"})
        self.fake.routes[("GET", "/downloads/kera-cowork-skill.zip")] = (200, b"<!doctype html><title>Kera</title>")
        code, _, err = run("update", "--yes")
        self.assertNotEqual(code, 0)
        self.assertIn("did not send a zip", err)
        self.assertNotIn("Traceback", err)
        self.assertEqual((d / "VERSION").read_text(), "v1.0.0")

    def test_version_hint_is_printed_once_a_day(self):
        self._installed("v1.0.0")
        self.fake.routes[("GET", "/api/version")] = (200, {"version": "v2.0.0"})
        self.fake.routes[("GET", "/api/v1/cowork/schedules")] = (200, [])
        del os.environ["KERA_COWORK_NO_UPDATE_CHECK"]
        _, _, err = run("tasks")
        self.assertIn("skill v1.0.0, server v2.0.0", err)
        _, _, err = run("tasks")
        self.assertNotIn("server v2.0.0", err)
        # a dev build or an equal version says nothing
        (kc.CONF_DIR / "last_check").unlink()
        self.fake.routes[("GET", "/api/version")] = (200, {"version": "v1.0.0"})
        self.assertNotIn("run `kera_cowork.py update`", run("tasks")[2])


if __name__ == "__main__":
    unittest.main(verbosity=1)
