"""Protocol tests against a fake Kera (http.server). Standard library + pytest: no torch, no GPU."""
import hashlib
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

import protocol
import train
from protocol import Cancelled, Client, Events, Heartbeat, Rejected, Unauthorized, Unreachable

CANCELLED = (409, {"error": "cancelled"})

TOKEN = "tok-9f3a-SECRET"
JOB = "job1"
DATA = b'{"messages":[{"role":"user","content":"hi"}],"split":"train"}\n{"messages":[{"role":"user","content":"yo"}],"split":"val"}\n'


class Fake:
    """A scripted Kera: `plan` maps 'METHOD path' to a list of status codes served before the real answer."""

    def __init__(self):
        self.calls, self.plan, self.chunks, self.events, self.complete, self.failed = [], {}, {}, [], None, None
        self.spec = {"name": "t", "student": {"hf_id": "x/y", "name": "Y"}, "preset": {"rank": 8, "alpha": 16, "epochs": 1, "lr": 2e-4, "max_seq_len": 512},
                     "adapter_only": True, "train_examples": 1, "val_examples": 1, "chunk_bytes": 4, "max_artifact_bytes": 1 << 20}
        srv = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self.url = f"http://127.0.0.1:{srv.server_port}"
        self.srv = srv
        threading.Thread(target=srv.serve_forever, daemon=True).start()

    def _handler(self):
        fake = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def reply(self, code, body=b"", ctype="application/json"):
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def serve(self):
                n = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(n) if n else b""
                key = f"{self.command} {self.path.split('/jobs/' + JOB)[1]}"
                fake.calls.append((key, self.headers.get("Authorization"), dict(self.headers)))
                if self.headers.get("Authorization") != "Bearer " + TOKEN:
                    return self.reply(401, b'{"error":"unauthorized"}')
                queued = fake.plan.get(key)
                if queued:
                    code = queued.pop(0)
                    if code == 200 or code == 204:
                        pass
                    elif code == "drop":
                        self.connection.close()
                        return
                    elif code == "short":  # a body cut short: http.client raises IncompleteRead
                        self.send_response(200)
                        self.send_header("Content-Length", "500")
                        self.end_headers()
                        self.wfile.write(b"{")
                        self.connection.close()
                        return
                    elif isinstance(code, tuple):  # (status, json body)
                        return self.reply(code[0], json.dumps(code[1]).encode())
                    else:
                        return self.reply(code, b'{"error":"scripted"}')
                if key == "GET /spec":
                    self.reply(200, json.dumps(fake.spec).encode())
                elif key == "GET /dataset":
                    fake.chunks.clear()  # the real server wipes staged chunks when a trainer restarts in `uploading`
                    self.reply(200, DATA, "application/x-ndjson")
                elif key == "POST /events":
                    fake.events.append(json.loads(body))
                    self.reply(204)
                elif key.startswith("PUT /artifact/"):
                    sent = self.headers["X-Chunk-Sha256"]
                    assert hashlib.sha256(body).hexdigest() == sent
                    fake.chunks[int(key.rsplit("/", 1)[1])] = body
                    self.reply(204)
                elif key == "POST /artifact/complete":
                    fake.complete = json.loads(body)
                    self.reply(200, b'{"ok":true}')
                elif key == "POST /fail":
                    fake.failed = json.loads(body)
                    self.reply(204)
                else:
                    self.reply(404)

            do_GET = do_PUT = do_POST = serve

        return H

    def count(self, key):
        return sum(1 for c in self.calls if c[0] == key)


@pytest.fixture
def fake():
    f = Fake()
    yield f
    f.srv.shutdown()


def client(fake, token=TOKEN, **kw):
    sleeps = []
    c = Client(fake.url, JOB, token, delay=1.0, sleep=sleeps.append, **kw)
    c.sleeps = sleeps
    return c


def test_spec_and_dataset(fake, tmp_path):
    c = client(fake)
    assert c.spec()["student"]["hf_id"] == "x/y"
    dest = tmp_path / "d.jsonl"
    assert c.dataset(str(dest)) == 2
    assert dest.read_bytes() == DATA
    train_rows, val_rows = train.read_dataset(str(dest))
    assert len(train_rows) == 1 and len(val_rows) == 1
    assert all(c_[1] == "Bearer " + TOKEN for c_ in fake.calls)


def test_every_request_names_itself(fake, tmp_path):
    # Kera is usually behind Cloudflare, which answers 403 to urllib's default "Python-urllib/3.x": a trainer on a rented
    # machine could not even fetch its spec
    c = client(fake)
    c.spec()
    c.dataset(str(tmp_path / "d.jsonl"))
    agents = [{k.lower(): v for k, v in h.items()}.get("user-agent", "") for _, _, h in fake.calls]
    assert len(agents) >= 2 and all(a.startswith("kera-trainer") for a in agents), agents


def test_retry_with_backoff_then_success(fake):
    fake.plan["GET /spec"] = [503, "drop", 500]
    c = client(fake)
    assert c.spec()["name"] == "t"
    assert fake.count("GET /spec") == 4
    assert c.sleeps == [1.0, 2.0, 4.0]


def test_gives_up_after_retries(fake):
    fake.plan["GET /spec"] = [500] * 10
    c = client(fake, retries=2)
    with pytest.raises(Unreachable):
        c.spec()
    assert fake.count("GET /spec") == 3


def test_network_down_is_retried():
    c = Client("http://127.0.0.1:1", JOB, TOKEN, retries=2, sleep=lambda s: None)
    with pytest.raises(Unreachable):
        c.spec()


@pytest.mark.parametrize("code,exc", [(CANCELLED, Cancelled), (401, Unauthorized), (400, Rejected), (404, Rejected),
                                      (409, Rejected), ((409, {"error": "wrong_state"}), Rejected), ((422, {"error": "bad_state", "message": "not uploading"}), Rejected)])
def test_no_retry_on_4xx(fake, code, exc):
    fake.plan["GET /spec"] = [code] * 5
    c = client(fake)
    with pytest.raises(exc):
        c.spec()
    assert fake.count("GET /spec") == 1 and c.sleeps == []


def test_wrong_token_is_401_without_retry(fake):
    c = client(fake, token="nope")
    with pytest.raises(Unauthorized):
        c.spec()
    assert fake.count("GET /spec") == 1


def test_event_throttle_and_phase_change(fake):
    now = [100.0]
    ev = Events(client(fake), interval=2.0, clock=lambda: now[0])
    assert ev.send("train", 1, 10, 2.0)            # first
    now[0] += 0.5
    assert not ev.send("train", 2, 10, 1.9)         # throttled
    now[0] += 1.6
    assert ev.send("train", 3, 10, 1.8)             # 2.1 s later
    assert not ev.send("train", 4, 10, 1.7)
    assert ev.send("upload", message="up")          # phase change, at once
    assert ev.send("upload", force=True)
    assert [e["step"] for e in fake.events] == [1, 3, 0, 0]
    ev.send("train", gpu={"name": "G", "vram_gb": 24.0}, force=True)
    assert fake.events[-1]["gpu"] == {"name": "G", "vram_gb": 24.0}
    assert "gpu" not in fake.events[0]


def test_event_409_raises_cancelled_and_lost_events_do_not(fake):
    ev = Events(client(fake, retries=1), interval=0)
    fake.plan["POST /events"] = [CANCELLED]
    with pytest.raises(Cancelled):
        ev.send("train")
    fake.plan["POST /events"] = [500] * 9
    ev.send("train", force=True)  # network trouble on a metric is only logged


def upload(fake, tmp_path, size=10):
    f = tmp_path / "a.tar"
    f.write_bytes(bytes(range(size)))
    return f, client(fake).upload("adapter", str(f), 4)


def test_chunked_upload_and_complete(fake, tmp_path):
    f, digest = upload(fake, tmp_path)
    assert digest == hashlib.sha256(f.read_bytes()).hexdigest()
    assert b"".join(fake.chunks[i] for i in sorted(fake.chunks)) == f.read_bytes()
    assert sorted(fake.chunks) == [0, 1, 2] and len(fake.chunks[2]) == 2
    assert fake.complete == {"kind": "adapter", "total_chunks": 3, "sha256": digest}
    put = [c for c in fake.calls if c[0] == "PUT /artifact/1"][0][2]
    assert put["X-Artifact-Kind"] == "adapter" and put["X-Total-Chunks"] == "3"
    assert put["X-Chunk-Sha256"] == hashlib.sha256(fake.chunks[1]).hexdigest()


def test_upload_resumes_a_chunk(fake, tmp_path):
    fake.plan["PUT /artifact/1"] = [502, "drop"]  # chunk 1 is sent three times; the index is simply re-sent
    f, digest = upload(fake, tmp_path)
    assert fake.count("PUT /artifact/1") == 3 and fake.count("PUT /artifact/0") == 1
    assert fake.complete["sha256"] == digest


def test_empty_file_is_one_chunk(fake, tmp_path):
    f = tmp_path / "e"
    f.write_bytes(b"")
    client(fake).upload("gguf", str(f), 4)
    assert fake.complete["total_chunks"] == 1


def test_cancel_during_upload_stops(fake, tmp_path):
    fake.plan["PUT /artifact/1"] = [CANCELLED]
    f = tmp_path / "a.tar"
    f.write_bytes(b"0123456789")
    with pytest.raises(Cancelled):
        client(fake).upload("adapter", str(f), 4)
    assert fake.complete is None


def env(fake, **kw):
    return {"KERA_URL": fake.url, "KERA_JOB": JOB, "KERA_TOKEN": TOKEN, **kw}


@pytest.fixture(autouse=True)
def work(tmp_path, monkeypatch):
    monkeypatch.setattr(train, "WORK", str(tmp_path / "work"))
    monkeypatch.setattr(train, "detect_gpu", lambda: {"name": "Test GPU", "vram_gb": 24.0})


def fake_run(spec, data, out, events):
    events.send("train", 1, 2, 0.5, 1e-4, 3.0, "epoch 0.5")
    path = os.path.join(out, "adapter.tar")
    with open(path, "wb") as f:
        f.write(b"adapter-bytes")
    return [("adapter", path)]


def test_main_happy_path(fake):
    assert train.main(env(fake), trainer=fake_run, sleep=lambda s: None) == 0
    assert fake.events[0]["gpu"] == {"name": "Test GPU", "vram_gb": 24.0} and fake.events[0]["phase"] == "prepare"
    assert [e["phase"] for e in fake.events][:3] == ["prepare", "train", "upload"]
    assert fake.complete["kind"] == "adapter" and fake.complete["total_chunks"] == 4
    assert fake.failed is None


def test_main_exception_posts_fail_and_exits_nonzero(fake, capsys):
    def boom(*a):
        raise RuntimeError(f"CUDA out of memory (token {TOKEN} leaked into the message)")
    assert train.main(env(fake), trainer=boom, sleep=lambda s: None) == 1
    assert fake.failed["error"].startswith("RuntimeError: CUDA out of memory")
    assert TOKEN not in json.dumps(fake.failed)
    assert TOKEN not in capsys.readouterr().err


def test_fail_message_is_truncated(fake):
    client(fake).fail("x" * 2000)
    assert len(fake.failed["error"]) == 500


def test_main_cancel_is_clean_and_does_not_fail(fake):
    def cancelled(spec, data, out, events):
        fake.plan["POST /events"] = [CANCELLED]
        events.send("train", force=True)
    assert train.main(env(fake), trainer=cancelled, sleep=lambda s: None) == 0
    assert fake.failed is None and fake.complete is None


def test_main_cancel_on_spec(fake):
    fake.plan["GET /spec"] = [CANCELLED]
    assert train.main(env(fake), trainer=fake_run, sleep=lambda s: None) == 0
    assert fake.count("GET /spec") == 1 and fake.failed is None


def test_main_bad_token_exits_1(fake):
    assert train.main(env(fake, KERA_TOKEN="wrong"), trainer=fake_run, sleep=lambda s: None) == 1
    assert fake.failed is None  # /fail would be 401 as well


def test_main_no_gpu_fails_with_a_hint(fake, monkeypatch):
    monkeypatch.setattr(train, "detect_gpu", lambda: None)
    assert train.main(env(fake), trainer=fake_run, sleep=lambda s: None) == 1
    assert "--gpus all" in fake.failed["error"]


def test_main_missing_env(capsys):
    assert train.main({"KERA_URL": "http://x"}) == 2
    assert "KERA_JOB" in capsys.readouterr().err


def test_token_never_logged(fake, tmp_path, capsys):
    fake.plan["GET /spec"] = [500]
    c = client(fake)
    c.spec()
    protocol.log("oops", f"Bearer {TOKEN}")
    c.fail(f"trouble with {TOKEN}")
    train.main(env(fake), trainer=fake_run, sleep=lambda s: None)
    out = capsys.readouterr()
    assert TOKEN not in out.err and TOKEN not in out.out
    assert TOKEN not in json.dumps(fake.failed)


def test_tar_dir_roundtrip(tmp_path):
    import tarfile
    d = tmp_path / "ad"
    d.mkdir()
    (d / "adapter_config.json").write_text("{}")
    (d / "adapter_model.safetensors").write_bytes(b"x")
    t = train.tar_dir(str(d), str(tmp_path / "a.tar"))
    assert sorted(tarfile.open(t).getnames()) == ["adapter_config.json", "adapter_model.safetensors"]


def test_protocol_imports_no_gpu_packages():
    import sys
    assert not {"torch", "transformers", "trl", "peft", "bitsandbytes"} & set(sys.modules)


@pytest.mark.skipif(not os.environ.get("KERA_TRAINER_GPU_SMOKE"), reason="set KERA_TRAINER_GPU_SMOKE=1 on a machine with an NVIDIA GPU and the image's packages")
def test_gpu_smoke(fake, tmp_path):
    """A few steps of real QLoRA on a tiny model against the fake Kera (KERA_TRAINER_SMOKE_MODEL overrides the default)."""
    fake.spec["student"]["hf_id"] = os.environ.get("KERA_TRAINER_SMOKE_MODEL", "Qwen/Qwen2.5-0.5B-Instruct")
    fake.spec["chunk_bytes"] = 1 << 20
    assert train.main(env(fake), sleep=lambda s: None) == 0
    assert fake.failed is None and fake.complete["kind"] == "adapter"


def test_409_other_than_cancelled_is_a_hard_error_with_the_message(fake):
    fake.plan["GET /spec"] = [(422, {"error": "bad_state", "message": "job is not uploading"})]
    with pytest.raises(Rejected, match="job is not uploading"):
        client(fake).spec()
    fake.plan["GET /spec"] = [(409, {"error": "state"})]
    assert train.main(env(fake), trainer=fake_run, sleep=lambda s: None) == 1
    assert "HTTP 409" in fake.failed["error"]  # reported with /fail, not treated as a cancel


def test_507_waits_long_then_succeeds_and_never_fails(fake, tmp_path):
    fake.plan["PUT /artifact/0"] = [(507, {"error": "disk_full"})] * 3
    f, digest = upload(fake, tmp_path)
    assert fake.count("PUT /artifact/0") == 4 and fake.complete["sha256"] == digest
    c = client(fake)  # the wait grows 30 s, 60 s, 120 s
    fake.plan["GET /spec"] = [(507, {"error": "disk_full"})] * 3
    c.spec()
    assert sum(c.sleeps) == 210 and max(c.sleeps) == 10.0 and fake.failed is None  # 30 + 60 + 120 s, slept in 10 s slices


def test_507_never_ends_the_process_by_itself(fake, tmp_path):
    # far more than 30 minutes of waiting (30+60+120+240 s, then 5 minutes each): the upload still goes through once space returns
    fake.plan["PUT /artifact/0"] = [(507, {"error": "disk_full"})] * 20
    c = client(fake)
    f = tmp_path / "a"
    f.write_bytes(b"12345678")
    c.upload("adapter", str(f), 4)
    assert sum(c.sleeps) == 450 + 16 * 300 and fake.complete["total_chunks"] == 2
    fake.plan["PUT /artifact/0"] = [(507, {"error": "disk_full"})] * 20
    assert train.main(env(fake), trainer=fake_run, sleep=lambda s: None) == 0
    assert fake.failed is None


def test_cancel_is_noticed_during_a_507_wait(fake, tmp_path, capsys):
    fake.plan["PUT /artifact/0"] = [(507, {"error": "disk_full"})] * 9999
    fake.plan["POST /events"] = [CANCELLED]
    # a fast clock: every 10 s slice of the 5 minute back-off takes 10 ms
    c = Client(fake.url, JOB, TOKEN, sleep=lambda s: time.sleep(s / 1000))
    f = tmp_path / "a"
    f.write_bytes(b"1234")
    t0 = time.monotonic()
    with pytest.raises(Cancelled):
        with Heartbeat(c, "upload", "x", interval=0.05):
            c.upload("adapter", str(f), 4)
    assert time.monotonic() - t0 < 5
    assert "no free disk space" in capsys.readouterr().err


def test_cancel_is_noticed_while_polling_complete(fake, tmp_path):
    fake.plan["POST /artifact/complete"] = [(202, {"verifying": True})] * 9999
    fake.plan["POST /events"] = [CANCELLED]
    c = Client(fake.url, JOB, TOKEN, sleep=lambda s: time.sleep(s / 100))
    f = tmp_path / "a"
    f.write_bytes(b"1234")
    with pytest.raises(Cancelled):
        with Heartbeat(c, "upload", "x", interval=0.05):
            c.upload("adapter", str(f), 4)


def test_incomplete_read_is_retried(fake):
    fake.plan["GET /spec"] = ["short"]
    c = client(fake)
    assert c.spec()["name"] == "t" and fake.count("GET /spec") == 2


def test_complete_polls_202_until_200(fake, tmp_path):
    fake.plan["POST /artifact/complete"] = [(202, {"verifying": True})] * 3
    f = tmp_path / "a"
    f.write_bytes(b"1234")
    c = client(fake)
    c.upload("adapter", str(f), 4)
    assert fake.count("POST /artifact/complete") == 4 and c.sleeps == [10.0] * 3
    assert fake.complete["total_chunks"] == 1


def test_complete_poll_gives_up_after_30_minutes(fake, tmp_path):
    fake.plan["POST /artifact/complete"] = [(202, {"verifying": True})] * 999
    f = tmp_path / "a"
    f.write_bytes(b"1234")
    c = client(fake)
    with pytest.raises(Unreachable, match="verifying"):
        c.upload("adapter", str(f), 4)
    assert sum(c.sleeps) == 1800


def test_complete_bad_artifact_is_a_hard_error_and_fails_the_job(fake):
    fake.plan["POST /artifact/complete"] = [(422, {"error": "bad_artifact", "message": "sha256 does not match"})]
    assert train.main(env(fake), trainer=fake_run, sleep=lambda s: None) == 1
    assert "sha256 does not match" in fake.failed["error"] and fake.complete is None


def test_bad_chunk_is_resent_then_succeeds(fake, tmp_path):
    fake.plan["PUT /artifact/1"] = [(422, {"error": "bad_chunk"})] * 5
    f, digest = upload(fake, tmp_path)
    assert fake.count("PUT /artifact/1") == 6 and fake.complete["sha256"] == digest


def test_sixth_bad_chunk_fails_the_job(fake):
    fake.plan["PUT /artifact/1"] = [(422, {"error": "bad_chunk"})] * 99
    assert train.main(env(fake), trainer=fake_run, sleep=lambda s: None) == 1
    assert fake.count("PUT /artifact/1") == 6
    assert "bad_chunk" in fake.failed["error"] and fake.complete is None


def test_other_422_is_hard_error_with_fail(fake):
    fake.plan["PUT /artifact/0"] = [(422, {"error": "too_big", "message": "artifact over the cap"})]
    assert train.main(env(fake), trainer=fake_run, sleep=lambda s: None) == 1
    assert fake.count("PUT /artifact/0") == 1 and "artifact over the cap" in fake.failed["error"]


def test_chunk_put_survives_a_long_network_outage(fake, tmp_path):
    fake.plan["PUT /artifact/1"] = ["drop", "short", 502] + ["drop"] * 20  # many minutes of trouble, then it heals
    f = tmp_path / "a.tar"
    f.write_bytes(bytes(range(10)))
    c = client(fake)
    c.upload("adapter", str(f), 4)
    assert fake.complete["total_chunks"] == 3
    assert sum(c.sleeps) > 600  # back-off capped at 60 s per wait, patient for far longer than one minute


def test_chunk_put_gives_up_after_30_minutes_of_network_errors(fake, tmp_path):
    fake.plan["PUT /artifact/0"] = ["drop"] * 999
    f = tmp_path / "a"
    f.write_bytes(b"1234")
    c = client(fake)
    with pytest.raises(Unreachable):
        c.upload("adapter", str(f), 4)
    assert sum(c.sleeps) == 1800


def test_restart_trains_and_uploads_again_from_chunk_zero(fake):
    fake.plan["PUT /artifact/2"] = [(422, {"error": "bad_state", "message": "stopped half way"})]
    assert train.main(env(fake), trainer=fake_run, sleep=lambda s: None) == 1
    assert sorted(fake.chunks) == [0, 1] and fake.complete is None
    runs = []

    def run_again(spec, data, out, events):
        runs.append(1)
        return fake_run(spec, data, out, events)
    fake.failed = None
    assert train.main(env(fake), trainer=run_again, sleep=lambda s: None) == 0  # GET /dataset wiped the staged chunks (see the fake)
    assert runs == [1] and sorted(fake.chunks) == [0, 1, 2, 3] and fake.complete["total_chunks"] == 4
    assert fake.count("PUT /artifact/0") == 2


def test_heartbeat_is_sent_and_stops(fake):
    with Heartbeat(client(fake), "export", "converting", interval=0.05) as hb:
        time.sleep(0.4)
        hb.set("export", "quantizing")
        time.sleep(0.2)
    n = len(fake.events)
    assert n >= 3
    assert all(set(e) == {"phase", "message"} for e in fake.events)  # no step, loss or eta
    assert fake.events[0]["message"] == "converting" and fake.events[-1]["message"] == "quantizing"
    time.sleep(0.3)
    assert len(fake.events) == n and not hb.thread.is_alive()


def test_heartbeat_notices_cancel(fake):
    fake.plan["POST /events"] = [CANCELLED]
    with pytest.raises(Cancelled):
        with Heartbeat(client(fake), "upload", "x", interval=0.05) as hb:
            assert hb.cancelled.wait(3)
    assert not hb.thread.is_alive()


def test_sh_stops_a_command_on_cancel(fake):
    fake.plan["POST /events"] = [CANCELLED]
    t0 = time.monotonic()
    with pytest.raises(Cancelled):
        with Heartbeat(client(fake), "export", "x", interval=0.05) as hb:
            train.sh(["sleep", "30"], hb)
    assert time.monotonic() - t0 < 10


def test_sh_failure_raises(fake):
    with Heartbeat(client(fake), "export", "x", interval=60) as hb:
        with pytest.raises(Exception, match="returned non-zero"):
            train.sh(["false"], hb)


def test_main_sends_heartbeats_during_upload(fake, monkeypatch):
    monkeypatch.setattr(train, "Heartbeat", lambda c, p, m: Heartbeat(c, p, m, interval=0.05))
    orig = Client.upload

    def slow_upload(self, *a, **k):
        time.sleep(0.4)
        return orig(self, *a, **k)
    monkeypatch.setattr(Client, "upload", slow_upload)
    assert train.main(env(fake), trainer=fake_run, sleep=lambda s: None) == 0
    beats = [e for e in fake.events if set(e) == {"phase", "message"}]
    assert len(beats) >= 2 and all(b["phase"] == "upload" for b in beats)


WRONG_STATE = (422, {"error": "wrong_state", "message": "the job is not training"})


def test_heartbeat_stops_quietly_on_wrong_state(fake):
    fake.plan["POST /events"] = [WRONG_STATE]
    with Heartbeat(client(fake), "upload", "x", interval=0.05) as hb:
        time.sleep(0.4)
        assert not hb.thread.is_alive() and hb.error is None and not hb.cancelled.is_set()
    assert fake.count("POST /events") == 1


def test_wrong_state_from_another_call_is_a_hard_error(fake):
    fake.plan["GET /spec"] = [WRONG_STATE]
    with pytest.raises(Rejected) as e:
        client(fake).spec()
    assert e.value.code == "wrong_state"
    fake.plan["GET /spec"] = [WRONG_STATE]
    assert train.main(env(fake), trainer=fake_run, sleep=lambda s: None) == 1
    assert "not training" in fake.failed["error"]


def test_success_after_the_job_moved_on_is_not_reported_as_cancelled(fake, monkeypatch, capsys):
    monkeypatch.setattr(train, "Heartbeat", lambda c, p, m: Heartbeat(c, p, m, interval=0.05))
    fake.plan["POST /artifact/complete"] = [(202, {"verifying": True})] * 3
    fake.plan["POST /events"] = [WRONG_STATE]  # Kera is registering: the heartbeat gets 422 wrong_state
    assert train.main(env(fake), trainer=fake_run, sleep=lambda s: time.sleep(s / 50)) == 0
    err = capsys.readouterr().err
    assert "uploaded, Kera is registering the model" in err and "cancelled" not in err
    assert fake.failed is None and fake.complete is not None


def test_cancel_seen_just_before_verification_does_not_hide_the_upload(fake, tmp_path):
    f = tmp_path / "a"
    f.write_bytes(b"1234")
    c = client(fake)
    with Heartbeat(c, "upload", "x", interval=60) as hb:
        hb.error = Cancelled("late")  # as if a heartbeat got 409 right after Kera verified the artifact
        hb.cancelled.set()
        c.upload("adapter", str(f), 4, on_verified=hb.finish)
    assert fake.complete is not None


def test_real_cancel_is_still_reported_as_cancelled(fake, capsys):
    def cancelled(spec, data, out, events):
        fake.plan["POST /events"] = [CANCELLED]
        events.send("train", force=True)
    assert train.main(env(fake), trainer=cancelled, sleep=lambda s: None) == 0
    assert "cancelled in Kera" in capsys.readouterr().err


def test_bad_chunk_hint_is_about_the_network_not_the_disk(fake):
    fake.plan["PUT /artifact/0"] = [(422, {"error": "bad_chunk"})] * 99
    assert train.main(env(fake), trainer=fake_run, sleep=lambda s: None) == 1
    msg = fake.failed["error"]
    assert "network" in msg and "disk" not in msg
