"""The trainer's side of the Kera fine-tuning protocol. Standard library only: no torch, no GPU package."""
from __future__ import annotations

import hashlib
import http.client
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request

SECRET = ""  # the job token; log() and fail() strip it, so a stray exception text cannot leak it


def log(*parts) -> None:
    text = " ".join(str(p) for p in parts)
    if SECRET:
        text = text.replace(SECRET, "***")
    print(text, file=sys.stderr, flush=True)


BAD_CHUNK_RESENDS = 5  # a 422 bad_chunk (corrupted in transit) is re-sent this many times before the job fails
USER_AGENT = "kera-trainer"  # Kera is usually behind Cloudflare, which answers 403 to urllib's default "Python-urllib/3.x"


class Cancelled(Exception):
    """Kera answered 409 {"error":"cancelled"}: the job was cancelled or has finished. Stop at once, do not retry."""


class Unauthorized(Exception):
    """Kera answered 401: the token is wrong or expired (rotate it in the Kera admin page)."""


class Rejected(Exception):
    """Kera refused a call (4xx other than 401 and a cancelling 409, e.g. 422 wrong_state); retrying would not help.
    `code` is the error code of the answer ("wrong_state", "bad_artifact", ...)."""

    def __init__(self, message: str, code: str = ""):
        super().__init__(message)
        self.code = code


class Unreachable(Exception):
    """The retries ran out on network errors or 5xx."""


class Client:
    def __init__(self, base: str, job: str, token: str, retries: int = 6, delay: float = 1.0,
                 max_delay: float = 30.0, timeout: float = 120.0, sleep=time.sleep, disk_delay: float = 30.0,
                 net_wait: float = 1800.0, net_cap: float = 60.0, poll_every: float = 10.0, poll_wait: float = 1800.0):
        global SECRET
        SECRET = token
        self.root = f"{base.rstrip('/')}/api/v1/trainer/jobs/{job}"
        self.token, self.retries, self.delay, self.max_delay, self.timeout, self.sleep = token, retries, delay, max_delay, timeout, sleep
        self.disk_delay = disk_delay
        self.cancelled = threading.Event()  # set by the Heartbeat thread when Kera says the job is over; every wait checks it
        self.stop_error = None
        self.net_wait, self.net_cap, self.poll_every, self.poll_wait = net_wait, net_cap, poll_every, poll_wait

    def call(self, method: str, path: str, body: bytes | None = None, headers: dict | None = None, retries: int | None = None, sink=None,
             timeout: float | None = None, patient: bool = False) -> bytes:
        """One request with exponential back-off on network errors and 5xx. Never retries 401, 409 or 422, except 422 bad_chunk
        (re-sent up to BAD_CHUNK_RESENDS times); 507 disk_full waits for space with a back-off of up to 5 minutes and never gives
        up (only a cancel ends it; the job stays alive and the operator can free space). `patient` (chunk uploads) keeps retrying connection errors and 5xx for up to
        `net_wait` seconds with the back-off capped at `net_cap`, because a rented machine's network drops for minutes.
        `sink(response)` reads the body itself (a large download); otherwise the body is returned."""
        attempts = (self.retries if retries is None else retries) + 1
        n = disk_n = net_waited = bad = 0
        while True:
            req = urllib.request.Request(self.root + path, data=body, method=method)
            req.add_header("User-Agent", USER_AGENT)
            req.add_header("Authorization", "Bearer " + self.token)
            for k, v in (headers or {}).items():
                req.add_header(k, v)
            wait = None
            try:
                with urllib.request.urlopen(req, timeout=timeout or self.timeout) as r:
                    return sink(r) if sink else r.read()
            except urllib.error.HTTPError as e:
                code, text = e.code, e.read(2000).decode("utf-8", "replace")
                try:
                    info = json.loads(text)
                except ValueError:
                    info = {}
                if code == 401:
                    raise Unauthorized("Kera rejected the token (401): it is wrong or has expired") from None
                if code == 409 and info.get("error") == "cancelled":
                    raise Cancelled("cancelled by Kera") from None
                if code == 507:
                    wait = min(self.disk_delay * 2 ** min(disk_n, 4), 300.0)  # 30s, 60s ... 300s
                    disk_n += 1
                    err = "Kera has no free disk space (507 disk_full); waiting for space"
                elif code == 422 and info.get("error") == "bad_chunk":
                    if bad >= BAD_CHUNK_RESENDS:  # not a disk problem: the bytes keep arriving damaged
                        raise Rejected(f"{method} {path}: the chunk failed verification {bad + 1} times (bad_chunk); "
                                       "the network between this machine and Kera may be corrupting data, try again or from another network", "bad_chunk") from None
                    bad += 1
                    wait = self.delay
                    err = "422 bad_chunk, sending the chunk again"
                elif code < 500:  # 409 other than cancelled, any other 422, 400, 404: a real answer, retrying would not change it
                    raise Rejected(f"{method} {path}: HTTP {code} {info.get('message') or info.get('error') or text[:300]}", info.get("error") or "") from None
                else:
                    err = f"HTTP {code}"
            # connection-level trouble: refused/reset/timeout (OSError), a body cut short (IncompleteRead is an HTTPException)
            except (urllib.error.URLError, OSError, http.client.HTTPException) as e:
                err = type(e).__name__
            n += 1
            if wait is None:
                if patient:
                    if net_waited >= self.net_wait:
                        raise Unreachable(f"{method} {path}: gave up after {net_waited:.0f}s of network errors ({err})")
                    wait = min(self.delay * 2 ** min(n - 1, 10), self.net_cap, self.net_wait - net_waited)
                    net_waited += wait
                else:
                    if n >= attempts:
                        raise Unreachable(f"{method} {path}: gave up after {attempts} attempts ({err})")
                    wait = min(self.delay * 2 ** (n - 1), self.max_delay)
            log(f"{method} {path} failed ({err}); retrying in {wait:.0f}s")
            self.nap(wait)

    def nap(self, seconds: float) -> None:
        """Sleep in slices of at most 10 s so a cancel seen by the heartbeat ends a long back-off within about 10 s."""
        while seconds > 0:
            self.sleep(min(seconds, 10.0))
            seconds -= 10.0
            if self.cancelled.is_set():
                raise self.stop_error or Cancelled("cancelled by Kera")

    def json(self, method: str, path: str, obj=None, **kw) -> dict:
        data = self.call(method, path, None if obj is None else json.dumps(obj).encode(), {"Content-Type": "application/json"}, **kw)
        return json.loads(data) if data else {}

    def spec(self) -> dict:
        return self.json("GET", "/spec")

    def dataset(self, dest: str) -> int:
        """Download the NDJSON dataset to `dest` (restarted from the top on a retry); returns the line count."""
        def sink(r):
            n = 0
            with open(dest, "wb") as f:
                for line in r:
                    if line.strip():
                        f.write(line if line.endswith(b"\n") else line + b"\n")
                        n += 1
            return str(n).encode()
        return int(self.call("GET", "/dataset", sink=sink))

    def upload(self, kind: str, path: str, chunk_bytes: int, on_chunk=None, on_verified=None) -> str:
        """PUT the file in chunks, then POST /artifact/complete. Re-sending an index is allowed, so every chunk
        is retried on its own. Returns the whole-file sha256."""
        size = os.path.getsize(path)
        total = max(1, -(-size // chunk_bytes))
        whole = hashlib.sha256()
        with open(path, "rb") as f:  # first pass: the whole-file hash that /artifact/complete wants
            while block := f.read(1 << 20):
                whole.update(block)
        with open(path, "rb") as f:
            for i in range(total):
                chunk = f.read(chunk_bytes)
                self.call("PUT", f"/artifact/{i}", chunk, {
                    "Content-Type": "application/octet-stream", "X-Artifact-Kind": kind,
                    "X-Total-Chunks": str(total), "X-Chunk-Sha256": hashlib.sha256(chunk).hexdigest()}, patient=True)
                if on_chunk:
                    on_chunk(i + 1, total)
        done = {"kind": kind, "total_chunks": total, "sha256": whole.hexdigest()}
        waited = 0.0
        while not self.json("POST", "/artifact/complete", done, retries=self.retries).get("ok"):  # 202 {"verifying":true} until 200 {"ok":true}
            if waited >= self.poll_wait:
                raise Unreachable(f"Kera did not finish verifying the upload within {waited:.0f}s")
            self.nap(self.poll_every)
            waited += self.poll_every
            if on_chunk:
                on_chunk(total, total)
        if on_verified:
            on_verified()  # Kera moves on to registering; from here every other call may be answered 422 wrong_state
        return whole.hexdigest()

    def fail(self, message: str) -> None:
        """Best effort: tell Kera why the job cannot continue (a cancelled or unauthorised job needs no telling)."""
        message = message.replace(self.token, "***")[:500]
        try:
            self.json("POST", "/fail", {"error": message}, retries=3)
        except Exception as e:  # noqa: BLE001 - the exit code is what matters now
            log("could not report the failure:", e)


class Heartbeat:
    """While a long step runs with no training metrics (download, merge, convert, quantize, upload), post {phase, message}
    every `interval` seconds so Kera still hears from the trainer, and notice a cancel. No step or loss is sent."""

    def __init__(self, client: Client, phase: str, message: str, interval: float = 30.0):
        self.client, self.phase, self.message, self.interval = client, phase, message, interval
        self.cancelled = client.cancelled  # shared with the client, so its back-off waits end too; a subprocess loop polls it
        self.stop, self.error, self.thread = threading.Event(), None, None

    def set(self, phase: str, message: str) -> None:
        self.phase, self.message = phase, message

    def check(self) -> None:
        if self.error:
            raise self.error

    def _run(self) -> None:
        while not self.stop.wait(self.interval):
            try:
                self.client.json("POST", "/events", {"phase": self.phase, "message": self.message}, retries=1)
            except (Cancelled, Unauthorized) as e:
                self.error = self.client.stop_error = e
                self.cancelled.set()
                return
            except Rejected as e:
                if e.code == "wrong_state":  # the job has moved on (e.g. Kera is registering the model): stop quietly
                    log("heartbeat stopped: Kera has moved the job on")
                    return
                log("heartbeat not delivered:", e)
            except Exception as e:  # noqa: BLE001 - a missed heartbeat is only logged
                log("heartbeat not delivered:", e)

    def finish(self) -> None:
        """Stop the thread now and forget what it saw: the work it was watching is done."""
        self.stop.set()
        if self.thread:
            self.thread.join(timeout=5)
        self.error = None
        self.cancelled.clear()

    def __enter__(self):
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()
        return self

    def __exit__(self, exc_type, exc, tb):
        self.stop.set()
        self.thread.join(timeout=5)
        if exc_type is None:
            self.check()


class Events:
    """POST /events at most once per `interval` seconds, plus at once on every phase change."""

    def __init__(self, client: Client, interval: float = 2.0, clock=time.monotonic):
        self.client, self.interval, self.clock = client, interval, clock
        self.phase, self.last = None, None

    def send(self, phase: str, step: int = 0, total_steps: int = 0, loss=None, lr=None, eta_seconds=None, message: str = "", gpu=None, force: bool = False) -> bool:
        now = self.clock()
        if not (force or phase != self.phase or self.last is None or now - self.last >= self.interval):
            return False
        self.phase, self.last = phase, now
        ev = {"phase": phase, "step": step, "total_steps": total_steps, "loss": loss, "lr": lr, "eta_seconds": eta_seconds, "message": message}
        if gpu:
            ev["gpu"] = gpu
        try:
            # ponytail: two retries only, so a bad network never stalls training for long; a lost metric point is harmless
            self.client.json("POST", "/events", ev, retries=2)
        except (Unreachable, Rejected) as e:
            log("event not delivered:", e)
        return True
