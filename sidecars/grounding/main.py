"""Kera source check: an outlet hook that checks a reply against what the model read.

POST /outlet  Kera's outlet call, with "evidence" (hook config {"evidence": true})
  -> {} or, with GROUNDING_MODE=warn, a notice block under the reply that quotes the statements to verify
GET /health   -> {"status": "ok", "mode": "...", "model_check": false}

Two checks on each statement of the reply:
  exact values  codes, identifiers and numbers of three or more digits must occur in the evidence or in what
                the user wrote. Plain code, no model.
  support       with GROUNDING_MODEL_URL set, a statement that cites [n] is put to a model with passage n:
                score = P(yes) / (P(yes) + P(no)) of the first token.

The log holds counts and scores, never text. Standard library only.
"""

import hmac
import json
import math
import os
import re
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PROMPT = """You check one statement against its sources.

SOURCES:
{doc}

STATEMENT:
{claim}

Do the sources support everything the statement says? Answer with one word: Yes or No."""

MAX_BODY = 32 << 20
MAX_STATEMENTS = 60  # ponytail: later statements count as not checked
CHUNK_CHARS = 6000  # about 2,000 tokens, so a chunk and its statement fit a 4k-token context
MAX_ITEMS = 5  # statements the notice quotes; the rest are counted
QUOTE_CHARS = 110
# tool results that carry numbered passages: [{"source": n, "text": ...}]
PASSAGE_TOOLS = {"query_knowledge_files"}


class Config:
    def __init__(self, env=os.environ):
        self.mode = env.get("GROUNDING_MODE", "log")
        if self.mode not in ("log", "warn"):
            raise ValueError("GROUNDING_MODE must be log or warn")
        self.key = env.get("GROUNDING_KEY", "")
        self.model_url = env.get("GROUNDING_MODEL_URL", "").rstrip("/")
        self.model = env.get("GROUNDING_MODEL", "")
        self.model_key = env.get("GROUNDING_MODEL_KEY", "")
        # merged into the model request, e.g. {"reasoning_effort": "none"} to stop a model from thinking first
        self.model_extra = json.loads(env.get("GROUNDING_MODEL_EXTRA") or "{}")
        self.threshold = float(env.get("GROUNDING_THRESHOLD", "0.05"))  # measured with one model (README): measure on your own answers
        self.parallel = max(int(env.get("GROUNDING_PARALLEL", "2")), 1)
        # seconds for one reply; below the hook's timeout in Kera, which is 10 s unless set
        self.budget = float(env.get("GROUNDING_BUDGET_SECONDS", "8"))
        path = env.get("GROUNDING_PROMPT_FILE", "")
        self.prompt = PROMPT
        if path:
            with open(path, encoding="utf-8") as f:
                self.prompt = f.read()
        if "{doc}" not in self.prompt or "{claim}" not in self.prompt:
            raise ValueError("the prompt needs {doc} and {claim}")


# ---- statements -------------------------------------------------------------

FENCE = re.compile(r"(?ms)^[ \t]*(```|~~~).*?(?:^[ \t]*\1[ \t]*$|\Z)")
CITE = re.compile(r"\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\]")
MARKER = re.compile(r"^\s*(?:(?:[-*+>]|\d{1,2}[.)])\s+)+")
# the end of a sentence, with the citations written after its full stop
SENTENCE_END = re.compile(
    r"[.!?](?:[*_)\"']*)(?:\s*\[\d{1,3}(?:\s*,\s*\d{1,3})*\])*(?=\s+[\"'(*`_]*[A-Z0-9]|\s*$)"
)


def statements(reply):
    """The sentences, list items and table rows of a reply. Code blocks and headings are not statements."""
    out = []
    for line in FENCE.sub("", reply).splitlines():
        line = MARKER.sub("", line).strip()
        if not line or line.startswith("#") or re.fullmatch(r"[\s|:*_=-]+", line):
            continue
        if line.startswith("|"):
            out.append(line)
            continue
        start = 0
        for m in SENTENCE_END.finditer(line):
            out.append(line[start : m.end()].strip())
            start = m.end()
        if line[start:].strip():
            out.append(line[start:].strip())
    return [s for s in out if re.search(r"[^\W_]", CITE.sub("", s))]


def cited(statement):
    return sorted({int(n) for group in CITE.findall(statement) for n in group.split(",")})


# ---- exact values -----------------------------------------------------------

TOKEN = re.compile(r"\d{1,3}(?:,\d{2,3})+(?:\.\d+)?(?!\d)|[A-Za-z0-9_]+(?:(?:::|[.:/-])[A-Za-z0-9_]+)*")


def normalise(text):
    return re.sub(r"(?<=\d),(?=\d)", "", text).lower()


def exact_values(statement):
    """The parts of a statement that a model must copy and not make up."""
    out = []
    for token in TOKEN.findall(CITE.sub(" ", statement)):
        token = token.strip("_")  # markdown italics
        unit = re.fullmatch(r"(\d[\d,.]*)[A-Za-z]{1,3}", token)  # 500ms, 100GB: the number is the value
        if unit:
            token = unit.group(1)
        if (
            "_" in token
            or "::" in token
            or sum(c.isdigit() for c in token) >= 3
            or re.fullmatch(r"[A-Z]{2,}-\d+|[A-Z]{4,}", token)
        ):
            if token not in out:
                out.append(token)
    return out


def occurs(value, haystack):
    # not inside a longer word or number: 500 is not in 1500 or 500.5
    needle = normalise(value)
    if needle not in haystack:  # a plain search first: the pattern is slow over long evidence
        return False
    pattern = r"(?<![a-z0-9_])(?<!\d\.)" + re.escape(needle) + r"(?![a-z0-9_])(?!\.\d)"
    return re.search(pattern, haystack) is not None


def plain(text):
    """A JSON tool result as its strings and numbers, so escapes such as \\n do not glue words together."""
    try:
        value = json.loads(text)
    except (ValueError, RecursionError):  # RecursionError: nested deeper than the parser goes
        return text
    if not isinstance(value, (dict, list)):
        return text
    out, stack = [], [value]
    while stack:
        v = stack.pop()
        if isinstance(v, dict):
            stack.extend(v.keys())
            stack.extend(v.values())
        elif isinstance(v, list):
            stack.extend(v)
        elif v is not None:
            out.append(str(v))
    return "\n".join(out)


# ---- passages ---------------------------------------------------------------


def passages(evidence):
    """Citation number -> the texts shown under it."""
    out = {}

    def add(n, text):
        if text not in out.setdefault(n, []):
            out[n].append(text)

    for e in evidence:
        if e.get("cite"):
            add(e["cite"], e["text"])
        elif e.get("name") in PASSAGE_TOOLS:
            try:
                items = json.loads(e["text"])
            except (ValueError, RecursionError):
                continue  # such as cut to fit the window: its numbers stay unresolved
            for item in items if isinstance(items, list) else []:
                if isinstance(item, dict) and isinstance(item.get("source"), int) and isinstance(item.get("text"), str):
                    add(item["source"], item["text"])
    return out


# ---- support ----------------------------------------------------------------


def yes_probability(tops):
    """P(yes) / (P(yes) + P(no)) over the first token's top_logprobs. A missing word is at most as likely as the
    least likely token listed."""
    found = {}
    for t in tops:
        word = t["token"].strip().lower()
        if word in ("yes", "no"):
            found[word] = max(found.get(word, -math.inf), t["logprob"])
    if not found:
        raise ValueError("neither yes nor no among the first token's top_logprobs")
    floor = min(t["logprob"] for t in tops)
    return 1.0 / (1.0 + math.exp(min(found.get("no", floor) - found.get("yes", floor), 700)))


def chunks(text, size=CHUNK_CHARS):
    while len(text) > size:
        cut = text.rfind(" ", size // 2, size)
        cut = size if cut < 0 else cut
        yield text[:cut]
        text = text[cut:].lstrip()
    yield text


_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # source text never goes through a proxy


def ask_model(cfg, prompt, timeout):
    body = {"model": cfg.model, "messages": [{"role": "user", "content": prompt}], "max_tokens": 1,
            "temperature": 0, "logprobs": True, "top_logprobs": 10}
    body.update(cfg.model_extra)
    headers = {"Content-Type": "application/json"}
    if cfg.model_key:
        headers["Authorization"] = "Bearer " + cfg.model_key
    req = urllib.request.Request(cfg.model_url + "/chat/completions", json.dumps(body).encode(), headers)
    with _opener.open(req, timeout=timeout) as resp:
        out = json.load(resp)
    return yes_probability(out["choices"][0]["logprobs"]["content"][0]["top_logprobs"])


def support(cfg, claim, source, deadline):
    """(score, None), or (None, why it has none). The score is the best over the chunks of the source."""
    best = 0.0
    for chunk in chunks(source):
        left = deadline - time.monotonic()
        if left <= 0:
            return None, "out_of_time"
        values = {"doc": chunk, "claim": claim}
        prompt = re.sub(r"\{(doc|claim)\}", lambda m: values[m.group(1)], cfg.prompt)  # one pass over the template
        try:
            best = max(best, ask_model(cfg, prompt, left))
        except (OSError, HTTPException, ValueError, KeyError, IndexError, TypeError) as e:
            return None, type(e).__name__  # never the message: it can repeat the request
        if best >= cfg.threshold:
            break
    return best, None


# ---- the check --------------------------------------------------------------


def check(cfg, envelope):
    """The result for one reply: counts, scores, and the flagged statements with why. None = nothing to check."""
    deadline = time.monotonic() + cfg.budget  # the whole check counts, not only the model's part
    if "evidence" not in envelope:
        return {"status": "no_evidence_sent"}
    evidence = envelope["evidence"] or []
    if not envelope.get("evidence_complete"):
        return {"status": "evidence_incomplete"}  # what is missing could be what supports the reply
    if not evidence:
        return None

    said = [m.get("content") or "" for m in (envelope.get("request") or {}).get("messages") or []
            if m.get("role") == "user"]
    haystack = normalise("\n".join([plain(e["text"]) + "\n" + e.get("name", "") for e in evidence] + said))
    by_number = passages(evidence)
    every = statements((envelope.get("message") or {}).get("content") or "")
    if not every:
        return None

    result = {"status": "checked", "statements": len(every), "cited": 0, "flagged": 0, "missing": [],
              "low": 0, "scores": [], "unresolved_citations": 0, "unchecked": max(len(every) - MAX_STATEMENTS, 0),
              "errors": []}
    flags, jobs = {}, []  # statement index -> why it is flagged

    def flag(i):
        return flags.setdefault(i, {"statement": every[i], "missing": [], "low": False})

    for i, s in enumerate(every[:MAX_STATEMENTS]):
        missing = [v for v in exact_values(s) if not occurs(v, haystack)]
        if missing:
            flag(i)["missing"] = missing
            result["missing"] += [v for v in missing if v not in result["missing"]]
        numbers = cited(s)
        if not numbers:
            continue
        result["cited"] += 1
        if not all(n in by_number for n in numbers):
            result["unresolved_citations"] += 1
            result["unchecked"] += 1
        elif cfg.model_url:
            source = "\n\n".join(text for n in numbers for text in by_number[n])
            jobs.append((i, CITE.sub("", s).strip(), source))

    with ThreadPoolExecutor(cfg.parallel) as pool:
        answers = pool.map(lambda j: support(cfg, j[1], j[2], deadline), jobs)
        for (i, _, _), (score, why) in zip(jobs, answers):
            if score is None:
                result["unchecked"] += 1
                if why not in result["errors"]:
                    result["errors"].append(why)
                continue
            result["scores"].append(round(score, 3))
            if score < cfg.threshold:
                result["low"] += 1
                flag(i)["low"] = True
    result["flagged"] = len(flags)
    result["flags"] = [flags[i] for i in sorted(flags)]  # in the order of the reply
    return result


def counted(n, one, many):
    return f"{n} {one if n == 1 else many}"


def quote(statement):
    """A statement as the notice quotes it: without citations and markdown marks, cut short."""
    s = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", statement)  # a link is quoted by its text
    s = re.sub(r"\*+|`", "", CITE.sub("", s)).strip().strip("|")
    s = re.sub(r"\s+([.,;:!?])", r"\1", " ".join(s.split()))
    return s if len(s) <= QUOTE_CHARS else s[:QUOTE_CHARS].rsplit(" ", 1)[0] + "…"


def why(flag):
    reasons = []
    if flag["missing"]:
        more = len(flag["missing"]) - 5
        reasons.append("not in the sources: " + ", ".join(v[:40] for v in flag["missing"][:5])
                       + (f" and {more} more" if more > 0 else ""))
    if flag["low"]:
        reasons.append("the cited source may not support it")
    return "; ".join(reasons)


def notice(result):
    """The notice block shown under a reply, or None. It never says a reply was verified: passing proves nothing."""
    block = {"type": "notice", "kind": "grounding"}
    if result["status"] == "evidence_incomplete":
        return {**block, "text": "Source check not run: the sources of this reply are incomplete."}
    if result["status"] != "checked":
        return None
    flags, unchecked = result["flags"], result["unchecked"]
    if not flags:
        if not unchecked:
            return None
        return {**block, "text": f"Source check: {counted(unchecked, 'statement', 'statements')} not checked."}
    head = f"Source check: {counted(len(flags), 'statement', 'statements')} to verify"
    items = [f"“{quote(f['statement'])}” — {why(f)}" for f in flags[:MAX_ITEMS]]
    if len(flags) > MAX_ITEMS:
        items.append(f"and {len(flags) - MAX_ITEMS} more")
    return {**block, "text": head + (f"; {unchecked} not checked" if unchecked else "") + ".", "items": items}


def outlet(cfg, envelope):
    started = time.monotonic()
    result = check(cfg, envelope)
    if result is None:
        return {}
    entry = {k: v for k, v in result.items() if k not in ("missing", "flags")}  # text of the reply: never logged
    if "missing" in result:
        entry["missing_values"] = len(result["missing"])
    entry.update(event="source_check", run_id=(envelope.get("run") or {}).get("id"),
                 model=(envelope.get("model") or {}).get("id"), ms=int((time.monotonic() - started) * 1000))
    print(json.dumps(entry), flush=True)
    block = notice(result) if cfg.mode == "warn" else None
    return {"events": [{"type": "block", "data": {"block": block}}]} if block else {}


# ---- server -----------------------------------------------------------------


def handler(cfg):
    class Handler(BaseHTTPRequestHandler):
        timeout = 30

        def reply(self, status, body):
            raw = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            if self.path != "/health":
                return self.reply(404, {"detail": "not found"})
            self.reply(200, {"status": "ok", "mode": cfg.mode, "model_check": bool(cfg.model_url)})

        def do_POST(self):
            if self.path != "/outlet":
                return self.reply(404, {"detail": "not found"})
            got = self.headers.get("Authorization", "").encode()
            if cfg.key and not hmac.compare_digest(got, ("Bearer " + cfg.key).encode()):
                return self.reply(401, {"detail": "wrong key"})
            try:
                length = int(self.headers.get("Content-Length", ""))
                if not 0 <= length <= MAX_BODY:
                    return self.reply(413, {"detail": "too large"})
                out = outlet(cfg, json.loads(self.rfile.read(length)))
            except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
                return self.reply(400, {"detail": "not an outlet call"})
            self.reply(200, out)

        def log_message(self, *args):  # the one log line per reply is printed by outlet
            pass

    return Handler


if __name__ == "__main__":
    config = Config()
    if not config.key:
        print("warning: GROUNDING_KEY is not set, so anyone who can reach this port can call it", file=sys.stderr, flush=True)
    ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8000"))), handler(config)).serve_forever()
