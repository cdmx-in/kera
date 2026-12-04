#!/usr/bin/env python3
"""Records docs/images/improvement.gif: one round of Admin > Improvement on a SCRATCH Kera (never a real one).

  python3 scripts/screenshots/improvement_clip.py

Needs: a Kera binary with the web app built in (make build; KERA_BIN names it), the test Postgres (make testdb),
Python with Pillow, the agent-browser CLI and the DejaVu fonts (DEJAVU_DIR). The work folder (frames, log) is made
under CLIP_WORK, or the system temp folder. Kera runs as a child of this script and it and the fake model listen on
127.0.0.1 only. The scratch database is created here and dropped at the end. Takes about a minute.

The company, the questions and the answers are made up, and one script plays the assistant's model, the judge and the
improver: the scores show what the page does, not what a real model would gain. The round, the rule and every screen
are Kera's own. The frames are screens held long enough to read; waits are cut.
"""
import http.cookiejar
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
BIN = os.environ.get("KERA_BIN", str(ROOT / "kera"))
OUT = os.environ.get("CLIP_OUT", str(ROOT / "docs/images/improvement.gif"))
FONTS = Path(os.environ.get("DEJAVU_DIR", "/usr/share/fonts"))
PG, DB = os.environ.get("DEMO_PG_CONTAINER", "kera-test-db"), "kera_improvement_clip"
PORT, FAKE_PORT = 18491, 18492
URL = f"http://127.0.0.1:{PORT}"
EMAIL = "alex@example.com"
W, TOP, PANEL = 860, 660, 62

CONFIG = f"""
tasks: {{title: false, tags: false, follow_ups: false, query: false}}
connections:
  - {{id: demo, kind: openai, url: "http://127.0.0.1:{FAKE_PORT}/v1", api_key: not-a-real-key}}
"""

INSTRUCTIONS = """You are the help desk assistant of Acme, a maker of desk lamps.
Be friendly and keep it short.

Returns: 30 days. Warranty: 2 years. Refunds: 5 working days.
Support replies: 4 working hours. Free shipping: from 50 EUR.
Spare bulbs: sold in packs of 3."""
RULES = """

Rules:
- Give the exact figure and its unit, never "soon" or "a while".
- If the answer is not above, say you do not know."""

# (split, question, reference answer, pattern, answer by the old version, answer by the new version)
QUESTIONS = [
    ("dev", "How long do I have to return a lamp?", "30 days.", r"\b30 days", "You have 30 days.", "30 days."),
    ("dev", "How long is the warranty?", "2 years.", r"\b2 years", "It is 2 years.", "2 years."),
    ("dev", "When will my refund arrive?", "Within 5 working days.", r"\b5 working days", "Very soon!", "Within 5 working days."),
    ("dev", "How fast does support reply?", "Within 4 working hours.", r"\b4 working hours", "Pretty quickly.", "Within 4 working hours."),
    ("dev", "From what order value is shipping free?", "From 50 EUR.", r"\b50 EUR", "From 50 EUR.", "From 50 EUR."),
    ("dev", "How many bulbs are in a spare pack?", "3 bulbs.", r"\b3 bulbs", "A few bulbs.", "3 bulbs."),
    ("test", "Can I send a lamp back after three weeks?", "Yes, returns are open for 30 days.", r"\b30 days", "Yes, within 30 days.", "Yes, within 30 days."),
    ("test", "My lamp broke after a year. Is it covered?", "Yes, the warranty is 2 years.", r"\b2 years", "Yes, for 2 years.", "Yes, the warranty is 2 years."),
    ("test", "How long until I get my money back?", "5 working days.", r"\b5 working days", "It takes a little while.", "5 working days."),
    ("test", "I wrote to support. When do I hear back?", "Within 4 working hours.", r"\b4 working hours", "Someone will be in touch.", "Within 4 working hours."),
    ("test", "Is a 60 EUR order shipped for free?", "Yes, shipping is free from 50 EUR.", r"\b50 EUR", "Yes, from 50 EUR.", "Yes, from 50 EUR."),
    ("test", "Do you repair lamps from other makers?", "The help desk does not know.", r"do not know", "Sure, bring it in!", "Probably not."),
]

REASON = ("Three development answers were vague (“very soon”, “pretty quickly”, “a few”) although the figure is in the "
          "instructions. One rule asks for the figure, one stops guessing.")


def reply(system, user):
    """The scripted model: the improver, the judge or the assistant, told apart by the prompt."""
    if "<recipe>" in system:
        return "<reason>Short, concrete rules were kept.</reason><recipe>Add one concrete rule per kind of mistake.</recipe>"
    if "<instructions>" in system:
        return f"<reason>{REASON}</reason><instructions>{INSTRUCTIONS}{RULES}</instructions>"
    if user.startswith("Question: "):
        q = user.split("\n", 1)[0][len("Question: "):]
        answer = re.search(r"^Candidate answer: (.*)$", user, re.M)[1]
        pattern = next(c[3] for c in QUESTIONS if c[1] == q)
        right = bool(re.search(pattern, answer))
        return json.dumps({"score": 2 if right else 0, "invented": False, "note": "matches" if right else "no figure"})
    case = next(c for c in QUESTIONS if c[1] == user)
    return case[5] if RULES.strip() in system else case[4]


class Fake(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, obj):
        raw = json.dumps(obj).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        self.send({"object": "list", "data": [{"id": m, "object": "model"} for m in ("demo-model", "demo-judge", "demo-improver")]})

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)))
        text = {"system": "", "user": ""}
        for m in req["messages"]:
            if m["role"] in text:
                text[m["role"]] = m["content"] if isinstance(m["content"], str) else "".join(p.get("text", "") for p in m["content"])
        out = reply(text["system"], text["user"])
        time.sleep(0.2)
        prompt = 380 if RULES.strip() not in text["system"] else 415
        usage = {"prompt_tokens": prompt, "completion_tokens": 20, "total_tokens": prompt + 20}
        base = {"id": "x", "model": req["model"]}
        if not req.get("stream"):
            choice = {"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": out}}
            return self.send({**base, "object": "chat.completion", "choices": [choice], "usage": usage})
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        for choice, extra in (({"delta": {"content": out}, "finish_reason": None}, {}), ({"delta": {}, "finish_reason": "stop"}, {"usage": usage})):
            o = {**base, "object": "chat.completion.chunk", "choices": [{"index": 0, **choice}], **extra}
            self.wfile.write(f"data: {json.dumps(o)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))


def api(method, path, body=None):
    req = urllib.request.Request(URL + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"content-type": "application/json"})
    with opener.open(req, timeout=20) as r:
        raw = r.read()
    return json.loads(raw) if raw else None


def ab(*args):
    r = subprocess.run(["agent-browser", "--session", "kera-improvement-clip", *args], capture_output=True, text=True, timeout=60)
    if r.returncode:
        raise SystemExit(f"agent-browser {args[0]}: {r.stderr or r.stdout}")


def psql(sql):
    subprocess.run(["docker", "exec", PG, "psql", "-U", "kera", "-d", "postgres", "-qc", sql], check=True)


def up(port, path="/"):
    try:
        urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=0.5).read()
        return True
    except OSError:
        return False


def wait_for(pred, seconds, what):
    deadline = time.time() + seconds
    while not pred():
        if time.time() > deadline:
            raise SystemExit("timed out waiting for " + what)
        time.sleep(0.2)


def record(work, password):
    """Sets up the target, runs one round in the browser and returns [(screenshot, caption, seconds)]."""
    api("POST", "/api/v1/auths/signin", {"email": EMAIL, "password": password})
    api("POST", "/api/v1/models/create", {"id": "help-desk", "name": "Acme help desk", "base_model_id": "demo-model",
                                          "params": {"system": INSTRUCTIONS}})
    cases = [{"id": f"q{i:02}", "split": s, "q": q, "ref": ref, "facts": [[p]]} for i, (s, q, ref, p, *_) in enumerate(QUESTIONS, 1)]
    eval_set = api("POST", "/api/v1/evals/sets", {"title": "Acme help desk questions", "cases": cases})
    target = api("POST", "/api/v1/improver/targets", {"kind": "assistant", "ref": "help-desk", "set_id": eval_set["id"]})["id"]
    page = f"/api/v1/improver/targets/{target}"
    settings = {**api("GET", page)["settings"], "judge_model": "demo-judge", "improver_model": "demo-improver"}
    api("PUT", page, {"set_id": eval_set["id"], "settings": settings})

    frames = []

    def shot(caption, seconds, anchor=None):
        """anchor: JavaScript for the element to put at the top of the screen; none: the top of the page."""
        element = anchor or "document.querySelector('h1')"
        ab("eval", f"({element}).scrollIntoView({{block: 'start'}})")
        time.sleep(0.5)
        path = work / f"frame-{len(frames)}.png"
        ab("screenshot", str(path))
        frames.append((path, caption, seconds))

    def status(want):
        def reached():
            p = api("GET", page)
            r = p["rounds"][0] if p["rounds"] else {}
            if r.get("status") == "failed":
                raise SystemExit("the round failed: " + r.get("error", ""))
            return r.get("status") == want
        wait_for(reached, 60, want)
        time.sleep(4)  # the page asks every 3 seconds

    card = "document.querySelector('[data-testid={}]').closest('section') || document.querySelector('[data-testid={}]').parentElement"
    decision, versions = card.format("decision", "decision"), card.format("versions", "versions")

    ab("set", "viewport", str(W), str(TOP), "1")
    ab("set", "media", "light")
    ab("open", URL + "/auth")
    time.sleep(2)
    ab("fill", "input[type=email]", EMAIL)
    ab("fill", "input[type=password]", password)
    ab("press", "Enter")
    time.sleep(2)
    ab("find", "role", "button", "click", "--name", "Close sidebar")
    time.sleep(1)
    ab("open", f"{URL}/admin/improvement/{target}")
    time.sleep(4)
    # the What's new dialog of a first sign-in, if it is up
    ab("eval", "[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Got it')?.click()")
    time.sleep(1.5)
    shot("1  An assistant and 12 made-up questions. Start a round", 3.5)
    ab("click", "[data-testid=start-round]")
    status("awaiting_version")
    shot("2  The current version is scored: dev questions, and held-out ones twice", 5.5, versions)
    shot("3  A model proposes new instructions, shown as a diff. The admin approves", 7, decision)
    ab("eval", "document.querySelector('[data-testid=approve]').scrollIntoView({block: 'center'})")
    ab("click", "[data-testid=approve]")
    status("awaiting_recipe")
    shot("4  Measured the same way and kept: better on held-out by more than the noise", 8, versions)
    got = api("GET", page)
    new = next(v for v in got["versions"] if v["origin"] == "improver")
    if new["status"] != "kept" or not new["applied"]:
        raise SystemExit(f"not the story the clip tells: {new['status']}, {new['verdict']}")
    print("verdict:", json.dumps(new["verdict"]))
    return frames


def compose(frames):
    bold = ImageFont.truetype(str(FONTS / "dejavu-sans-fonts/DejaVuSans-Bold.ttf"), 16)
    small = ImageFont.truetype(str(FONTS / "dejavu-sans-fonts/DejaVuSans.ttf"), 12)
    shots = []
    for path, caption, _ in frames:
        im = Image.new("RGB", (W, TOP + PANEL), "#0d1117")
        im.paste(Image.open(path).convert("RGB"), (0, 0))
        d = ImageDraw.Draw(im)
        d.text((14, TOP + 10), caption, font=bold, fill="#ffffff")
        d.text((14, TOP + 38), "Real screens of a scratch install, waits cut. Made-up data; a script plays the model, the judge and the improver.",
               font=small, fill="#9da7b3")
        shots.append(im)
    # one palette for all frames, so nothing flickers
    sheet = Image.new("RGB", (W, (TOP + PANEL) * len(shots)))
    for i, s in enumerate(shots):
        sheet.paste(s, (0, i * (TOP + PANEL)))
    palette = sheet.quantize(colors=128, method=Image.Quantize.MEDIANCUT)
    out = [s.quantize(palette=palette, dither=Image.Dither.NONE) for s in shots]
    out[0].save(OUT, save_all=True, append_images=out[1:], duration=[int(f[2] * 1000) for f in frames], loop=0, disposal=1)
    print(f"{OUT}: {os.path.getsize(OUT) // 1024} KB, {len(out)} frames, {sum(f[2] for f in frames):.1f} s")


def main():
    for port in (PORT, FAKE_PORT):
        if up(port):
            raise SystemExit(f"something already listens on port {port}")
    work = Path(tempfile.mkdtemp(prefix="kera-improvement-clip-", dir=os.environ.get("CLIP_WORK")))
    password = secrets.token_urlsafe(18)
    # a clean environment: nothing of the caller's (a real Kera's settings, say) reaches the scratch server
    env = {"PATH": os.environ["PATH"], "HOME": str(work), "TZ": "UTC", "KERA_URL": URL, "KERA_LISTEN": f"127.0.0.1:{PORT}",
           "KERA_DATA_DIR": str(work / "data"), "KERA_SECRET_KEY": secrets.token_hex(32),
           "KERA_DATABASE_URL": f"postgres://kera:kera-test@127.0.0.1:55432/{DB}?sslmode=disable"}
    (work / "config.yaml").write_text(CONFIG)
    (work / "data").mkdir()
    fake = ThreadingHTTPServer(("127.0.0.1", FAKE_PORT), Fake)
    threading.Thread(target=fake.serve_forever, daemon=True).start()
    psql(f"CREATE DATABASE {DB}")  # fails if it exists, and then nothing below drops it
    server = None
    try:
        for args, stdin in ((["db", "migrate"], ""), (["user", "add", "--admin", "--password-stdin", EMAIL], password + "\n"),
                            (["apply", "-f", "config.yaml"], "")):
            r = subprocess.run([BIN, *args], env=env, cwd=work, input=stdin, capture_output=True, text=True)
            if r.returncode:
                raise SystemExit(f"kera {args[0]}: {r.stderr or r.stdout}")
        with open(work / "kera.log", "w") as log:
            server = subprocess.Popen([BIN, "serve"], env=env, cwd=work, stdout=log, stderr=log)
        wait_for(lambda: server.poll() is not None or up(PORT), 30, "the scratch Kera")
        if server.poll() is not None:
            raise SystemExit(f"the scratch Kera did not start, see {work / 'kera.log'}")
        compose(record(work, password))
    finally:
        subprocess.run(["agent-browser", "--session", "kera-improvement-clip", "close"], capture_output=True)
        if server and server.poll() is None:
            server.send_signal(signal.SIGTERM)  # our own child, so nothing else can get it
            server.wait(timeout=40)
        fake.shutdown()
        psql(f"DROP DATABASE IF EXISTS {DB} WITH (FORCE)")
        shutil.rmtree(work / "data", ignore_errors=True)
        print("work folder (frames and log):", work)


if __name__ == "__main__":
    main()
