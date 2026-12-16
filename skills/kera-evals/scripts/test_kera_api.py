"""Run: python3 skills/kera-evals/scripts/test_kera_api.py. Needs no Kera: the Fine-tuning tests use a fake server on 127.0.0.1."""
import contextlib
import io
import json
import os
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock

import kera_api as k


class Guards(unittest.TestCase):
    def env(self, url):
        return mock.patch.dict(os.environ, {"KERA_URL": url, "KERA_API_KEY": "sk-test"})

    def test_missing_env_refused(self):
        with mock.patch.dict(os.environ, {}, clear=True), self.assertRaises(SystemExit):
            k.call("GET", "/x")

    def test_plain_http_only_on_loopback(self):
        with self.env("http://kera.example.com"), self.assertRaises(SystemExit):
            k.call("GET", "/x")

    def test_path_cannot_change_host(self):
        with self.env("https://kera.example.com"):
            for bad in ("//evil.test/x", "https://evil.test/x", "x"):
                with self.assertRaises(SystemExit):
                    k.call("GET", bad)

    def test_key_goes_to_the_configured_host_and_redirects_are_refused(self):
        seen = {}

        class Op:
            def open(self, req, timeout=0):
                seen["url"], seen["auth"] = req.full_url, req.get_header("Authorization")
                raise SystemExit(0)
        with self.env("https://kera.example.com/base"), mock.patch.object(k.urllib.request, "build_opener", return_value=Op()):
            with self.assertRaises(SystemExit):
                k.call("GET", "/api/models", query={"a": "b"})
        self.assertEqual(seen["url"], "https://kera.example.com/base/api/models?a=b")
        self.assertEqual(seen["auth"], "Bearer sk-test")
        self.assertIsNone(k._NoRedirect().redirect_request())

    def test_requests_carry_our_own_user_agent(self):
        # Cloudflare answers 403 to urllib's default "Python-urllib/3.x"
        seen = {}

        class Op:
            def open(self, req, timeout=0):
                seen["agent"] = req.get_header("User-agent")
                raise SystemExit(0)
        with self.env("https://kera.example.com"), mock.patch.object(k.urllib.request, "build_opener", return_value=Op()):
            with self.assertRaises(SystemExit):
                k.call("GET", "/api/models")
        self.assertEqual(seen["agent"], "kera-evals-skill")

    def test_spending_commands_need_yes(self):
        a = k.build().parse_args(["version-keep", "v1"])
        with self.assertRaises(SystemExit) as e:
            k.need_yes(a, "plan")
        self.assertEqual(e.exception.code, 3)


SECRET, PHRASE = "tok-SECRET-9f3a", "I understand the phrase"
CMD = "docker run -e KERA_TOKEN=" + SECRET + " trainer"
JOB = {"id": "j1", "name": "tune", "status": "ready", "student": "s1", "preset": "quick", "locality": "public", "step": 1, "total_steps": 2, "verdict": "better",
       "model_name": "kera-tune-1", "assistant_id": "a1", "scores": {"base": 50, "tuned": 70, "n": 12}, "error": "", "created_at": 1}


class Fake(BaseHTTPRequestHandler):
    seen, locality, open_jobs = [], "public", []

    def log_message(self, *a):
        pass

    def reply(self, code, v):
        out = json.dumps(v).encode()
        self.send_response(code)
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def do(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n)) if n else None
        Fake.seen.append((self.command, self.path, body))
        p, secret = self.path.split("?")[0], {"token": SECRET, "command": CMD}
        if p == "/api/v1/finetune/new":
            return self.reply(200, {"students": [{"id": "s1", "usable": True}], "presets": [{"id": "quick"}], "min_examples": 200, "override_phrase": PHRASE})
        if p == "/api/v1/finetune/jobs" and self.command == "GET":
            return self.reply(200, Fake.open_jobs)
        if p == "/api/v1/finetune/jobs":
            return self.reply(201, {**JOB, **secret})
        if p.endswith("/token"):
            return self.reply(200, secret)
        if p.endswith("/events"):
            return self.reply(200, {"items": [{"n": 1, "phase": "train", "step": 1, "total_steps": 2, "loss": 0.5}], "next": 1})
        if p.startswith("/api/v1/finetune/jobs/"):
            return self.reply(200, {**JOB, "nested": [dict(secret)]})
        if p.startswith("/api/v1/distill/jobs/"):
            return self.reply(200, {"name": "d", "status": "done", "locality": Fake.locality, "counts": {"kept": 300}})
        if p.startswith("/api/v1/evals/sets/"):
            return self.reply(200, {"name": "set", "cases": [{"id": "q1", "split": "test", "facts": [["x"]]}, {"id": "q2", "split": "dev"}]})
        if p == "/api/models":
            return self.reply(200, {"data": [{"id": "a1", "local": True, "info": {"base_model_id": "m"}}]})
        self.reply(404, {"code": "nf", "message": "no"})
    do_GET = do_POST = do_DELETE = do


class Finetune(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = HTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.env = mock.patch.dict(os.environ, {"KERA_URL": f"http://127.0.0.1:{cls.srv.server_port}", "KERA_API_KEY": "sk-test"})
        cls.env.start()

    @classmethod
    def tearDownClass(cls):
        cls.env.stop()
        cls.srv.shutdown()
        cls.srv.server_close()

    def setUp(self):
        Fake.seen, Fake.locality, Fake.open_jobs = [], "public", []

    def run_cli(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        code = 0
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                k.main(list(argv))
            except SystemExit as e:
                code = e.code
        return code, out.getvalue(), err.getvalue()

    def writes(self):
        return [r for r in Fake.seen if r[0] != "GET"]

    CREATE = ["finetune-create", "--name", "n", "--distill", "d1", "--student", "s1", "--preset", "quick", "--assistant", "a1", "--eval-set", "e1"]

    def test_secrets_never_reach_output(self):
        for argv in (self.CREATE + ["--yes"], ["finetune-token", "j1", "--yes"], ["call", "POST", "/api/v1/finetune/jobs/j1/token", "--yes"],
                     ["call", "GET", "/api/v1/finetune/jobs/j1"], ["finetune-get", "j1"], ["finetune-wait", "j1"]):
            code, out, err = self.run_cli(*argv)
            self.assertEqual(code, 0, (argv, err))
            self.assertNotIn(SECRET, out + err)
            self.assertNotIn("docker run", out + err)
        self.assertIn(k.WITHHELD, self.run_cli("call", "POST", "/api/v1/finetune/jobs/j1/token", "--yes")[1])
        self.assertIn(k.WITHHELD, self.run_cli("call", "GET", "/api/v1/finetune/jobs/j1")[1])  # nested too

    def test_gated_commands_need_yes_and_change_nothing(self):
        for argv in (self.CREATE, ["finetune-token", "j1"], ["finetune-cancel", "j1"], ["finetune-evaluate", "j1"], ["finetune-deploy", "j1"],
                     ["finetune-delete", "j1"], ["call", "POST", "/api/v1/finetune/jobs/j1/deploy"]):
            code, out, err = self.run_cli(*argv)
            self.assertEqual(code, 3, argv)
            self.assertIn("NOT DONE", err)
        self.assertEqual(self.writes(), [])

    def test_private_data_needs_the_phrase_typed_by_the_person(self):
        Fake.locality = "private"
        for extra in ([], ["--override", "yes please"]):  # missing or wrong: nothing is sent, and the phrase is shown for the person to read
            code, out, err = self.run_cli(*self.CREATE, "--yes", *extra)
            self.assertEqual(code, 1)
            self.assertIn(PHRASE, err)
            self.assertEqual(self.writes(), [])
        code, out, err = self.run_cli(*self.CREATE, "--override", PHRASE)  # right phrase, still no --yes
        self.assertEqual(code, 3)
        self.assertIn("PRIVATE", err)
        self.assertEqual(self.writes(), [])
        self.assertEqual(self.run_cli(*self.CREATE, "--override", PHRASE, "--yes")[0], 0)
        self.assertEqual(self.writes()[0][2]["override"], PHRASE)

    def test_public_data_sends_no_override(self):
        self.assertEqual(self.run_cli(*self.CREATE, "--yes")[0], 0)
        self.assertNotIn("override", self.writes()[0][2])

    def test_open_job_is_reported_before_asking(self):
        Fake.open_jobs = [{"name": "other", "status": "training"}]
        code, out, err = self.run_cli(*self.CREATE, "--yes")
        self.assertEqual(code, 1)
        self.assertIn("PROBLEM: another fine-tune is open: other", err)
        self.assertEqual(self.writes(), [])


if __name__ == "__main__":
    unittest.main()
