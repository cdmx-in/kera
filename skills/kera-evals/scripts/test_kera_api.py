"""Run: python3 -m unittest test_kera_api (from this directory). Needs no server."""
import os
import unittest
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

    def test_spending_commands_need_yes(self):
        a = k.build().parse_args(["version-keep", "v1"])
        with self.assertRaises(SystemExit) as e:
            k.need_yes(a, "plan")
        self.assertEqual(e.exception.code, 3)


if __name__ == "__main__":
    unittest.main()
