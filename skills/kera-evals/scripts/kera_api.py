#!/usr/bin/env python3
"""Small client for Kera's admin API: question sets, eval runs, judge checks, Improvement, Distillation, Fine-tuning.

Reads KERA_URL and KERA_API_KEY from the environment (an admin API key). The key is only ever sent to the host of
KERA_URL, never printed, and redirects are refused. Python 3 standard library only.

Commands that spend tokens, change settings, delete things or export data do nothing without --yes: they print what
they would do and exit 3. Pass --yes only after the person has agreed to exactly that.

The trainer token and command that Fine-tuning shows once are secrets: every response is stripped of them before
anything can print or store it (see scrub), so the person gets the command from the job page, never from here.

Run `kera_api.py --help` for the commands. Output is JSON on stdout; progress and errors go to stderr.
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

PLAIN_HTTP_OK = {"localhost", "127.0.0.1", "::1"}
USER_AGENT = "kera-evals-skill"


def die(msg, code=1):
    print(msg, file=sys.stderr)
    sys.exit(code)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def _config():
    url, key = os.environ.get("KERA_URL", ""), os.environ.get("KERA_API_KEY", "")
    if not url or not key:
        die("set KERA_URL and KERA_API_KEY (an admin API key) in the environment")
    u = urllib.parse.urlsplit(url)
    if u.scheme not in ("http", "https") or not u.hostname:
        die("KERA_URL must be an http(s) URL")
    if u.scheme == "http" and u.hostname not in PLAIN_HTTP_OK:
        die("KERA_URL must be https unless it is a loopback address")
    return u, key


SECRET_KEYS = ("token", "command")  # a fine-tune's trainer token and the docker command that carries it: shown once, to a person only
WITHHELD = "<token and command withheld: shown once>"


def scrub(v):
    """v without the secret fields at any depth. Applied to every parsed response inside call(), so no command can print or write them."""
    if isinstance(v, dict):
        return {k: WITHHELD if k.lower() in SECRET_KEYS else scrub(x) for k, x in v.items()}
    return [scrub(x) for x in v] if isinstance(v, list) else v


def call(method, path, body=None, query=None, raw=False):
    base, key = _config()
    if not path.startswith("/") or path.startswith("//"):
        die("path must start with a single /")
    if query:
        path += "?" + urllib.parse.urlencode({k: v for k, v in query.items() if v not in (None, "")})
    url = f"{base.scheme}://{base.netloc}{base.path.rstrip('/')}{path}"
    t = urllib.parse.urlsplit(url)
    if (t.scheme, t.netloc.lower()) != (base.scheme, base.netloc.lower()):  # the key goes to KERA_URL's host only
        die("refusing: the request host differs from KERA_URL")
    data = None if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode())
    req = urllib.request.Request(url, data=data, method=method)
    # A Kera behind Cloudflare answers 403 to urllib's default agent ("Python-urllib/3.x"), so name ourselves.
    req.add_header("User-Agent", USER_AGENT)
    req.add_header("Authorization", "Bearer " + key)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.build_opener(_NoRedirect).open(req, timeout=120) as r:
            out = r.read()
            return out if raw else (scrub(json.loads(out)) if out.strip() else None)
    except urllib.error.HTTPError as e:
        text = e.read().decode("utf-8", "replace")
        try:
            j = json.loads(text)
            text = f"{j.get('code', '')}: {j.get('message') or j.get('detail') or text}" + (f" (field {j['field']})" if j.get("field") else "")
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


def read_json(src):
    try:
        text = sys.stdin.read() if src == "-" else open(src, encoding="utf-8").read()
        return json.loads(text)
    except (OSError, ValueError) as e:
        die(f"cannot read JSON from {src}: {e}")


def read_text(src):
    try:
        return (sys.stdin.read() if src == "-" else open(src, encoding="utf-8").read())
    except OSError as e:
        die(f"cannot read {src}: {e}")


def pct(x):
    return None if x is None else round(100 * x, 1)


def pci(ci):
    return None if not ci else [pct(ci[0]), pct(ci[1])]


# ---- models and sets ------------------------------------------------------------------------------------------

def c_models(a):
    m = call("GET", "/api/models")["data"]
    show([{"id": x["id"], "name": x.get("name"), "local": x.get("local"), "kind": x.get("kind"),
           "assistant_of": (x.get("info") or {}).get("base_model_id") or None} for x in m])


def c_sets(a):
    show([{k: s[k] for k in ("id", "name", "case_count", "run_count")} for s in call("GET", "/api/v1/evals/sets")])


def c_set_get(a):
    s = call("GET", f"/api/v1/evals/sets/{a.id}")
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            json.dump({"title": s["name"], "description": s["description"], "system": s["system"], "cases": s["cases"]}, f, indent=1, ensure_ascii=False)
        print(f"wrote {a.out} ({len(s['cases'])} questions, including held-out ones)", file=sys.stderr)
    # held-out questions and references stay out of the console unless asked for
    show({"id": s["id"], "name": s["name"], "questions": [
        {"id": c["id"], "split": c.get("split", ""), "cat": c.get("cat", ""), "answerable": c.get("answerable", True), "facts": len(c.get("facts") or []),
         **({"q": c["q"], "ref": c["ref"]} if c.get("split") != "test" or a.held_out else {})} for c in s["cases"]]})


def _probes(a):
    probes = list(a.probe or [])
    if a.probe_paths:
        probes.append("sources/handbook/leave-policy.md\nsources/handbook/security.md\nsources/faq/onboarding.md\ndocs/index.md")
    return probes


def c_set_validate(a):
    body = read_json(a.file)
    if isinstance(body, list):
        body = {"cases": body}
    body["probes"] = _probes(a)
    res = call("POST", "/api/v1/evals/sets/validate", body, {"name": a.name})
    show(res)
    if res["probe_hits"]:
        print("a probe text scored on some questions (probe_hits): check that those facts do not match a bare list of paths", file=sys.stderr)


def c_set_create(a):
    s = call("POST", "/api/v1/evals/sets", read_json(a.file), {"name": a.name})
    show({"id": s["id"], "name": s["name"], "case_count": s["case_count"]})


def c_set_put(a):
    s = call("PUT", f"/api/v1/evals/sets/{a.id}", read_json(a.file), {"name": a.name})
    show({"id": s["id"], "name": s["name"], "case_count": s["case_count"]})


def _edit_set(a, change):
    s = call("GET", f"/api/v1/evals/sets/{a.id}")
    cases = change(s["cases"])
    body = {"name": s["name"], "description": s["description"], "system": s["system"], "cases": cases}
    call("POST", "/api/v1/evals/sets/validate", body)  # a refusal stops here, before anything is replaced
    s = call("PUT", f"/api/v1/evals/sets/{a.id}", body)
    show({"id": s["id"], "case_count": s["case_count"]})


def c_q_put(a):
    q = json.loads(a.json) if a.json else read_json(a.file)
    if not q.get("id"):
        die("the question needs an id")

    def change(cases):
        return [q if c["id"] == q["id"] else c for c in cases] if any(c["id"] == q["id"] for c in cases) else cases + [q]
    _edit_set(a, change)


def c_q_rm(a):
    _edit_set(a, lambda cases: [c for c in cases if c["id"] != a.qid])


def c_set_delete(a):
    need_yes(a, f"delete question set {a.id} (refused while it has runs or an Improvement target)")
    show(call("DELETE", f"/api/v1/evals/sets/{a.id}"))


# ---- runs -----------------------------------------------------------------------------------------------------

def _run_line(r):
    return {k: r[k] for k in ("id", "set_name", "model_id", "judge_model", "repeats", "source", "status", "done", "total", "split", "created_at")}


def c_runs(a):
    show([_run_line(r) for r in call("GET", "/api/v1/evals/runs", query={"set_id": a.set, "model_id": a.model, "status": a.status, "source": a.source, "limit": a.limit})])


def _estimate(set_id, model):
    try:
        return call("GET", "/api/v1/improver/new", query={"kind": "assistant", "ref": model, "set_id": set_id}).get("tokens_per_answer") or 0
    except SystemExit:
        return 0


def c_run_start(a):
    s = call("GET", f"/api/v1/evals/sets/{a.set}")
    n = len(s["cases"]) * a.repeats
    per = _estimate(a.set, a.model)
    est = f"about {per * n:,} tokens ({per:,} per answer, from the last finished run)" if per else "no token estimate (no finished run of this set on this model yet)"
    need_yes(a, f"run set '{s['name']}' ({len(s['cases'])} questions x {a.repeats} repeats = {n} answers" +
             (f", plus {n} judge grades with {a.judge_model or 'the task model'}" if a.judge else ", no judge") + f") on {a.model}; {est}")
    r = call("POST", "/api/v1/evals/runs", {"set_id": a.set, "model_id": a.model, "repeats": a.repeats, "judge": a.judge, "judge_model": a.judge_model})
    show(_run_line(r))


def _wait(fetch, done, what, interval, limit):
    end, last = time.time() + limit, None
    while True:
        v = fetch()
        line = done(v)
        if line[1]:
            return v
        if line[0] != last:
            print(f"{what}: {line[0]}", file=sys.stderr)
            last = line[0]
        if time.time() > end:
            die(f"still going after {limit} s; look again later with the same command")
        time.sleep(interval)


def c_run_wait(a):
    v = _wait(lambda: call("GET", f"/api/v1/evals/runs/{a.id}"),
              lambda v: (f"{v['run']['status']} {v['run']['done']}/{v['run']['total']}", v["run"]["status"] in ("done", "failed", "cancelled")),
              "run", a.interval, a.max_wait)
    c_run_get(argparse.Namespace(id=a.id))


def c_run_get(a):
    v = call("GET", f"/api/v1/evals/runs/{a.id}")
    r, sm = v["run"], v["summary"]
    g = (sm.get("groups") or [{}])[0]
    show({"run": _run_line(r), "error": r["error"], "questions": sm["questions"], "answers": sm["answers"], "errors": sm["errors"],
          "facts_pct": pct((g.get("facts") or {}).get("mean")), "facts_ci": pci(g.get("facts", {}).get("ci")),
          "judge_pct": pct((g.get("judge") or {}).get("mean")), "judge_ci": pci(g.get("judge", {}).get("ci")),
          "invented_pct": pct((g.get("invented") or {}).get("mean")), "rep_spread": sm.get("rep_spread"),
          "tokens_per_answer": (sm.get("cost") or {}).get("tokens_mean"), "abstention": sm.get("abstention")})


def c_run_results(a):
    rows = call("GET", f"/api/v1/evals/runs/{a.id}/results")["kb"]
    out = []
    for r in rows:
        j = r.get("judge") or {}
        held = r.get("split") == "test"
        item = {"id": r["id"], "rep": r["rep"], "split": r.get("split"), "facts": r["facts"], "evidence": r.get("evidence"),
                "judge": j.get("score"), "invented": j.get("invented")}
        if not held or a.held_out:  # held-out text stays out of the console unless asked for
            item.update(q=r["q"], ans=(r.get("ans") or "")[:a.chars], judge_note=j.get("note"), tools=[t.get("name") for t in r.get("tools") or []])
        out.append(item)
    out.sort(key=lambda x: (x["facts"] + (x["judge"] or 0) / 2))
    show(out[:a.worst] if a.worst else out)


def c_run_cancel(a):
    show(call("POST", f"/api/v1/evals/runs/{a.id}/cancel"))


def c_run_delete(a):
    need_yes(a, f"delete run {a.id} and its answers")
    show(call("DELETE", f"/api/v1/evals/runs/{a.id}"))


def c_run_export(a):
    data = call("GET", f"/api/v1/evals/runs/{a.id}/export", raw=True)
    open(a.out, "wb").write(data)
    print(f"wrote {a.out}", file=sys.stderr)


def c_run_import(a):
    show(call("POST", "/api/v1/evals/runs/import", read_text(a.file).encode()))


def c_compare(a):
    v = call("GET", "/api/v1/evals/compare", query={"a": a.a, "b": a.b})
    sa, sb = [(x.get("groups") or [{}])[0] for x in (v["summary_a"], v["summary_b"])]
    cases = [c for c in v["cases"] if c["delta"] is not None and c.get("split") != "test"]
    cases.sort(key=lambda c: c["delta"])
    show({"a": _run_line(v["a"]), "b": _run_line(v["b"]),
          "facts_pct": [pct(sa.get("facts", {}).get("mean")), pct(sb.get("facts", {}).get("mean"))],
          "facts_ci": [pci(sa.get("facts", {}).get("ci")), pci(sb.get("facts", {}).get("ci"))],
          "judge_pct": [pct(sa.get("judge", {}).get("mean")), pct(sb.get("judge", {}).get("mean"))],
          "judge_ci": [pci(sa.get("judge", {}).get("ci")), pci(sb.get("judge", {}).get("ci"))],
          "biggest_drops": [{"id": c["id"], "delta": c["delta"]} for c in cases[:5] if c["delta"] < 0],
          "biggest_gains": [{"id": c["id"], "delta": c["delta"]} for c in cases[::-1][:5] if c["delta"] > 0],
          "note": "per-question changes list non-held-out questions only; a gap inside the intervals is not a finding"})


# ---- judge checks ---------------------------------------------------------------------------------------------

def c_check_list(a):
    show(call("GET", "/api/v1/evals/checks", query={"set_id": a.set, "judge_model": a.judge_model}))


def c_check_start(a):
    show(call("POST", "/api/v1/evals/checks", {"set_id": a.set, "judge_model": a.judge_model}))


def c_check_get(a):
    show(call("GET", f"/api/v1/evals/checks/{a.id}"))


def c_check_grade(a):
    show(call("PUT", f"/api/v1/evals/checks/{a.id}/items/{a.n}", {"score": a.score, "invented": a.invented, "note": a.note}))


def c_check_finish(a):
    show(call("POST", f"/api/v1/evals/checks/{a.id}/finish"))


# ---- Improvement ----------------------------------------------------------------------------------------------

def c_targets(a):
    show(call("GET", "/api/v1/improver/targets"))


def c_improver_sets(a):
    show(call("GET", "/api/v1/improver/sets"))


def c_target_new(a):
    show(call("GET", "/api/v1/improver/new", query={"kind": a.kind, "ref": a.ref, "run_model": a.run_model, "set_id": a.set}))


def c_target_create(a):
    body = {"kind": a.kind, "ref": a.ref or "", "set_id": a.set}
    if a.run_model:
        body["run_model"] = a.run_model
    if a.settings:
        body["settings"] = read_json(a.settings)
    show(call("POST", "/api/v1/improver/targets", body))


def _target(a):
    t = call("GET", f"/api/v1/improver/targets/{a.id}")
    cur = t["current_version_id"] if "current_version_id" in t else t.get("current_id")
    return t, cur


def c_target_get(a):
    t, _ = _target(a)
    vs = []
    for v in t["versions"]:
        item = {k: v[k] for k in ("id", "status", "origin", "applied", "note", "reason", "dev", "test") if k in v}
        item["verdict"] = (v.get("verdict") or {}).get("code")
        if a.full or v["status"] == "proposed":
            item.update(instructions=v["instructions"], model=v["model"], effort=v["effort"], parent_id=v["parent_id"])
        vs.append(item)
    show({"id": t["id"], "name": t["name"], "kind": t["kind"], "managed": t["managed"], "problem": t["problem"], "judge": t["judge"], "set": t["set"],
          "settings": t["settings"], "rule": t["rule"], "round_tokens_estimate": t["round_tokens"], "open_round": t["open_round"], "versions": vs,
          "rounds": [{k: r[k] for k in ("id", "status", "spent", "error")} for r in t["rounds"]]})


def c_version_diff(a):
    """The proposal's instructions against its parent's, as a unified diff, for the person to read before approving."""
    import difflib
    t, _ = _target(a)
    byid = {v["id"]: v for v in t["versions"]}
    v = byid.get(a.version) or die("no such version on this target")
    p = byid.get(v["parent_id"]) or {"instructions": "", "model": "", "effort": ""}
    sys.stdout.write("\n".join(difflib.unified_diff(p["instructions"].splitlines(), v["instructions"].splitlines(), "current", "proposed", lineterm="")) or "(instructions unchanged)")
    print(f"\nmodel: {p['model']} -> {v['model']}   effort: {p['effort']} -> {v['effort']}\nreason: {v.get('reason', '')}")


def c_target_wait(a):
    """Poll until no round is working: it ends, or waits for a decision."""
    waiting = ("awaiting_version", "awaiting_recipe")

    def state(t):
        r = t.get("open_round")
        if not r:
            return ("no open round", True)
        return (f"{r['status']}, {r['spent']:,} tokens spent", r["status"] in waiting)
    t = _wait(lambda: call("GET", f"/api/v1/improver/targets/{a.id}"), state, "round", a.interval, a.max_wait)
    r = t.get("open_round")
    last = t["rounds"][0] if t["rounds"] else None
    show({"open_round": r and {"id": r["id"], "status": r["status"]}, "last_round": last and {"id": last["id"], "status": last["status"], "error": last["error"]}})


def c_target_settings(a):
    t = call("GET", f"/api/v1/improver/targets/{a.id}")
    new = read_json(a.file)
    need_yes(a, f"change the settings of target {t['name']} (set {a.set or t['set']['id']}); new settings: {json.dumps(new)[:600]}")
    show(call("PUT", f"/api/v1/improver/targets/{a.id}", {"set_id": a.set or t["set"]["id"], "settings": new}))


def c_target_delete(a):
    need_yes(a, f"remove target {a.id} and delete its scoring runs")
    show(call("DELETE", f"/api/v1/improver/targets/{a.id}"))


def c_round_start(a):
    t = call("GET", f"/api/v1/improver/targets/{a.id}")
    s = t["set"]
    est = t["round_tokens"]
    need_yes(a, f"start a round on {t['name']}: from nothing about {2 * s['test'] + s['dev']} answers per measured version ({s['dev']} dev + 2 x {s['test']} held-out), "
                f"judge {t['judge']}; token estimate {est:,}" if est else
             f"start a round on {t['name']}: about {2 * s['test'] + s['dev']} answers per measured version ({s['dev']} dev + 2 x {s['test']} held-out), judge {t['judge']}; "
             f"no token estimate yet; spend limit {t['settings']['spend_limit']:,} tokens")
    show(call("POST", f"/api/v1/improver/targets/{a.id}/rounds"))


def c_round_stop(a):
    show(call("POST", f"/api/v1/improver/rounds/{a.id}/stop"))


def c_version_approve(a):
    need_yes(a, f"approve proposal {a.id}: it is measured next (spends tokens); show the person the diff first (version-diff)")
    show(call("POST", f"/api/v1/improver/versions/{a.id}/approve"))


def c_version_reject(a):
    show(call("POST", f"/api/v1/improver/versions/{a.id}/reject", {"reason": a.reason}))


def c_version_keep(a):
    need_yes(a, f"keep rolled-back proposal {a.id} AGAINST the rule; it is written where users get it (or shown to copy, if a config file manages the assistant)")
    show(call("POST", f"/api/v1/improver/versions/{a.id}/keep"))


def c_recipe_approve(a):
    need_yes(a, f"approve the proposed recipe of round {a.id}: later rounds of the target use it")
    show(call("POST", f"/api/v1/improver/rounds/{a.id}/recipe/approve"))


def c_recipe_reject(a):
    show(call("POST", f"/api/v1/improver/rounds/{a.id}/recipe/reject", {"reason": a.reason}))


# ---- Distillation ---------------------------------------------------------------------------------------------

def c_distill_new(a):
    show(call("GET", "/api/v1/distill/new"))


def c_distill_jobs(a):
    show(call("GET", "/api/v1/distill/jobs"))


def c_distill_get(a):
    show(call("GET", f"/api/v1/distill/jobs/{a.id}"))


def c_distill_create(a):
    show(call("POST", "/api/v1/distill/jobs", read_json(a.file)))


def c_distill_start(a):
    j = call("GET", f"/api/v1/distill/jobs/{a.id}")
    need_yes(a, f"start distillation job {j['name']}: teacher {j['teacher_model']} answers {j['total'] - j['done']} questions, judge {j['judge_model'] or 'none'}, "
                f"locality {j['locality']}, spend limit {j['settings']['spend_limit']:,} tokens")
    show(call("POST", f"/api/v1/distill/jobs/{a.id}/start", {"spend_limit": a.spend_limit} if a.spend_limit else None))


def c_distill_cancel(a):
    show(call("POST", f"/api/v1/distill/jobs/{a.id}/cancel"))


def c_distill_finish(a):
    show(call("POST", f"/api/v1/distill/jobs/{a.id}/finish"))


def c_distill_delete(a):
    need_yes(a, f"delete distillation job {a.id} with its examples")
    show(call("DELETE", f"/api/v1/distill/jobs/{a.id}"))


def c_distill_examples(a):
    show(call("GET", f"/api/v1/distill/jobs/{a.id}/examples", query={"status": a.status, "flagged": "1" if a.flagged else "", "answered": "1" if a.answered else "",
                                                                   "offset": a.offset, "limit": a.limit}))


def c_distill_example(a):
    body = {k: v for k, v in (("status", a.status), ("answer", a.answer)) if v}
    show(call("PATCH", f"/api/v1/distill/examples/{a.id}", body))


def c_distill_keep(a):
    """Keep every pending, answered example that is not flagged (--flagged-too: and the flagged ones); the rest stays for a person to review."""
    kept = skipped = offset = 0
    while True:
        page = call("GET", f"/api/v1/distill/jobs/{a.id}/examples", query={"status": "pending", "answered": "1", "offset": offset, "limit": 200})
        for e in page["items"]:
            if e["flags"] and not a.flagged_too:
                skipped += 1
            else:
                call("PATCH", f"/api/v1/distill/examples/{e['id']}", {"status": "kept"})
                kept += 1
        offset += len(page["items"])
        if not page["items"] or offset >= page["total"]:
            break
    show({"kept": kept, "left_pending_because_flagged": skipped})


def c_distill_export(a):
    need_yes(a, f"export the kept examples of job {a.id} (questions and answers, private data possibly) to {a.out}")
    data = call("GET", f"/api/v1/distill/jobs/{a.id}/export", raw=True)
    fd = os.open(a.out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    print(f"wrote {a.out} ({len(data.splitlines())} examples)", file=sys.stderr)


# ---- Fine-tuning ----------------------------------------------------------------------------------------------

FT = "/api/v1/finetune"
FT_OPEN = ("waiting", "training", "uploading", "registering", "evaluating")
FT_END = ("ready", "deployed", "failed", "cancelled")
FT_NOTE = ("the trainer command is withheld (it is shown once, to a person): in Admin > Fine-tuning open the job and press "
           "'Show a new command' (it makes a new token; the old one stops at once)")


def c_finetune_new(a):
    show(call("GET", FT + "/new"))


def _ft_line(j):
    return {k: j.get(k) for k in ("id", "name", "status", "student", "preset", "locality", "step", "total_steps", "verdict", "model_name", "created_at")}


def c_finetune_jobs(a):
    show([_ft_line(j) for j in call("GET", FT + "/jobs")])


def c_finetune_get(a):
    show(call("GET", f"{FT}/jobs/{a.id}"))


def c_finetune_create(a):
    """Read what the server will check, print each rule as ok or PROBLEM, and only then ask. The override is never filled in here."""
    new, d, s, jobs = call("GET", FT + "/new"), call("GET", f"/api/v1/distill/jobs/{a.distill}"), call("GET", f"/api/v1/evals/sets/{a.eval_set}"), call("GET", FT + "/jobs")
    m = {x["id"]: x for x in call("GET", "/api/models")["data"]}.get(a.assistant)
    stu = next((x for x in new["students"] if x["id"] == a.student), None)
    private, phrase = d["locality"] == "private", new["override_phrase"]
    tests = [c for c in s["cases"] if c.get("split") == "test"]
    bare = [c["id"] for c in tests if not c.get("facts")]
    open_ = [j["name"] for j in jobs if j["status"] in FT_OPEN]
    rules = [
        (not open_, "no other fine-tune is open (only one at a time)" if not open_ else f"another fine-tune is open: {', '.join(open_)}"),
        (d["status"] == "done", f"distillation job '{d['name']}' is {d['status']}" + ("" if d["status"] == "done" else " (finish its review first)")),
        (bool(stu and stu["usable"]), f"student {a.student}" + ("" if stu and stu["usable"] else f" is not usable: {(stu or {}).get('reason') or 'not in the list'}")),
        (any(p["id"] == a.preset for p in new["presets"]), f"preset {a.preset}" + ("" if any(p["id"] == a.preset for p in new["presets"]) else " is not one of " + ", ".join(p["id"] for p in new["presets"]))),
        (bool(tests) and not bare, f"eval set '{s['name']}' has {len(tests)} test questions, all with required facts" if tests and not bare else
         f"eval set '{s['name']}' needs test questions, each with required facts (test: {len(tests)}, without facts: {', '.join(bare) or 'none'})"),
        (bool(m and (m.get("info") or {}).get("base_model_id")) and not (private and not m.get("local")),
         f"assistant {a.assistant}" + ("" if m and (m.get("info") or {}).get("base_model_id") else " is not an assistant (a model with a base model)") +
         (" runs on a hosted model, and this data is private" if m and private and not m.get("local") else "")),
        (not private or a.override == phrase, "the data is public" if not private else
         "private data: the person has typed the override" if a.override == phrase else
         "private data goes to a machine outside this server: the person must read and pass the exact phrase with --override: \"" + phrase + "\""),
    ]
    for ok, text in rules:
        print(("ok: " if ok else "PROBLEM: ") + text, file=sys.stderr)
    kept = d["counts"]["kept"]
    if kept < new["min_examples"]:
        print(f"note: {kept} kept examples is under {new['min_examples']}: a smoke test, not enough to teach much", file=sys.stderr)
    if not all(ok for ok, _ in rules):
        die("not creating it: fix the problems above", 1)
    need_yes(a, f"create fine-tune '{a.name}': train {a.student} ({a.preset}) on the {kept} kept examples of '{d['name']}' on a remote GPU machine the person starts; "
                f"the trainer receives every question and answer of those examples as plain text" +
             ("; THE DATA IS PRIVATE and the override means the trainer, outside this server, receives private data" if private else "") +
             f"; tested in assistant {a.assistant} on the test questions of '{s['name']}'; nothing is visible to anyone until Deploy; {FT_NOTE}")
    body = {"name": a.name, "distill_job_id": a.distill, "student": a.student, "preset": a.preset, "where": "remote", "assistant_id": a.assistant, "eval_set_id": a.eval_set}
    if a.override:
        body["override"] = a.override
    show(call("POST", FT + "/jobs", body))
    print(FT_NOTE, file=sys.stderr)


def c_finetune_token(a):
    j = call("GET", f"{FT}/jobs/{a.id}")
    need_yes(a, f"make a new trainer token for '{j['name']}' ({j['status']}): the current command stops working at once. This script withholds the new command and cannot show it, "
                "so use it only to revoke; to get a command the person can run, press 'Show a new command' on the job page instead")
    call("POST", f"{FT}/jobs/{a.id}/token")
    print("rotated. " + FT_NOTE, file=sys.stderr)


def c_finetune_cancel(a):
    j = call("GET", f"{FT}/jobs/{a.id}")
    need_yes(a, f"cancel fine-tune '{j['name']}' ({j['status']}): the trainer is told to stop, the staged upload and a registered, not deployed model are removed")
    show(call("POST", f"{FT}/jobs/{a.id}/cancel"))


def c_finetune_evaluate(a):
    j = call("GET", f"{FT}/jobs/{a.id}")
    need_yes(a, f"evaluate '{j['name']}' ({j['status']}) again: every test question is asked twice of assistant {j['assistant_id']} as it is and twice with the tuned model "
                "(model answers and judge grades spend tokens); the old verdict is cleared")
    show(call("POST", f"{FT}/jobs/{a.id}/evaluate"))


def c_finetune_deploy(a):
    j = call("GET", f"{FT}/jobs/{a.id}")
    sc = j.get("scores") or {}
    need_yes(a, f"deploy '{j['name']}' ({j['status']}): un-hides model {j['model_name']} (verdict {j['verdict'] or 'none yet'}; test grade base {sc.get('base')} -> tuned {sc.get('tuned')}, "
                f"{sc.get('n')} answers each); who may use it is then the model's access settings; it runs on this install's own Ollama" +
             ("; the verdict is NOT 'better': say so" if j["verdict"] != "better" else ""))
    show(call("POST", f"{FT}/jobs/{a.id}/deploy"))


def c_finetune_delete(a):
    j = call("GET", f"{FT}/jobs/{a.id}")
    need_yes(a, f"delete fine-tune '{j['name']}' ({j['status']}) with its metrics" + ("; its deployed model stays" if j["status"] == "deployed" else "; a registered model that was not deployed is removed from Ollama"))
    show(call("DELETE", f"{FT}/jobs/{a.id}"))


def c_finetune_events(a):
    show(call("GET", f"{FT}/jobs/{a.id}/events", query={"after": a.after}))


def c_finetune_wait(a):
    """Poll until the job ends (ready, deployed, failed, cancelled). Quiet unless the status changes; reads only the events after the last one it saw."""
    seen = {"n": 0, "last": None, "count": 0}

    def fetch():
        j = call("GET", f"{FT}/jobs/{a.id}")
        ev = call("GET", f"{FT}/jobs/{a.id}/events", query={"after": seen["n"]})
        seen["n"], seen["count"] = ev["next"], seen["count"] + len(ev["items"])
        seen["last"] = ev["items"][-1] if ev["items"] else seen["last"]
        return j
    j = _wait(fetch, lambda j: (j["status"], j["status"] in FT_END), "fine-tune", a.interval, a.max_wait)
    e = seen["last"]
    show({"job": _ft_line(j), "error": j["error"], "scores": j["scores"], "events": seen["count"], "last_event": e and {k: e[k] for k in ("phase", "step", "total_steps", "loss")}})


# ---- escape hatch ---------------------------------------------------------------------------------------------

def c_call(a):
    if a.method.upper() != "GET":
        need_yes(a, f"{a.method.upper()} {a.path}")
    show(call(a.method.upper(), a.path, read_json(a.file) if a.file else None))


def build():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    def cmd(name, fn, *args, yes=False, **kw):
        sp = sub.add_parser(name, help=kw.pop("help", None))
        for a in args:
            flags, opts = a if isinstance(a, tuple) else (a, {})
            sp.add_argument(*([flags] if isinstance(flags, str) else flags), **opts)
        if yes:
            sp.add_argument("--yes", action="store_true", help="the person agreed to exactly this")
        sp.set_defaults(fn=fn)

    ID, FILE = "id", "file"
    cmd("models", c_models, help="model ids, local or not, assistants")
    cmd("sets", c_sets)
    cmd("set-get", c_set_get, ID, ("--out", {}), ("--held-out", {"action": "store_true"}))
    cmd("set-validate", c_set_validate, FILE, ("--name", {}), ("--probe", {"action": "append"}), ("--probe-paths", {"action": "store_true"}))
    cmd("set-create", c_set_create, FILE, ("--name", {}))
    cmd("set-put", c_set_put, ID, FILE, ("--name", {}))
    cmd("q-put", c_q_put, ID, ("--json", {}), ("--file", {}))
    cmd("q-rm", c_q_rm, ID, "qid")
    cmd("set-delete", c_set_delete, ID, yes=True)
    cmd("runs", c_runs, ("--set", {}), ("--model", {}), ("--status", {}), ("--source", {}), ("--limit", {"type": int, "default": 20}))
    cmd("run-start", c_run_start, ("--set", {"required": True}), ("--model", {"required": True}), ("--repeats", {"type": int, "default": 1}),
        ("--judge", {"action": "store_true"}), ("--judge-model", {"default": ""}), yes=True)
    cmd("run-wait", c_run_wait, ID, ("--interval", {"type": int, "default": 15}), ("--max-wait", {"type": int, "default": 1500}))
    cmd("run-get", c_run_get, ID)
    cmd("run-results", c_run_results, ID, ("--worst", {"type": int, "default": 0}), ("--chars", {"type": int, "default": 600}), ("--held-out", {"action": "store_true"}))
    cmd("run-cancel", c_run_cancel, ID)
    cmd("run-delete", c_run_delete, ID, yes=True)
    cmd("run-export", c_run_export, ID, ("--out", {"required": True}))
    cmd("run-import", c_run_import, FILE)
    cmd("compare", c_compare, "a", "b")
    cmd("check-list", c_check_list, ("--set", {"required": True}), ("--judge-model", {"required": True}))
    cmd("check-start", c_check_start, ("--set", {"required": True}), ("--judge-model", {"required": True}))
    cmd("check-get", c_check_get, ID)
    cmd("check-grade", c_check_grade, ID, ("n", {"type": int}), ("--score", {"type": int, "choices": [0, 1, 2], "required": True}),
        ("--invented", {"action": "store_true"}), ("--note", {"default": ""}))
    cmd("check-finish", c_check_finish, ID)
    cmd("targets", c_targets)
    cmd("improver-sets", c_improver_sets)
    cmd("target-new", c_target_new, ("--kind", {"default": "assistant"}), ("--ref", {"default": ""}), ("--set", {"required": True}), ("--run-model", {}))
    cmd("target-create", c_target_create, ("--kind", {"default": "assistant"}), ("--ref", {}), ("--set", {"required": True}), ("--run-model", {}), ("--settings", {}))
    cmd("target-get", c_target_get, ID, ("--full", {"action": "store_true"}))
    cmd("version-diff", c_version_diff, ID, "version")
    cmd("target-wait", c_target_wait, ID, ("--interval", {"type": int, "default": 60}), ("--max-wait", {"type": int, "default": 1800}))
    cmd("target-settings", c_target_settings, ID, FILE, ("--set", {}), yes=True)
    cmd("target-delete", c_target_delete, ID, yes=True)
    cmd("round-start", c_round_start, ID, yes=True)
    cmd("round-stop", c_round_stop, ID)
    cmd("version-approve", c_version_approve, ID, yes=True)
    cmd("version-reject", c_version_reject, ID, ("--reason", {"required": True}))
    cmd("version-keep", c_version_keep, ID, yes=True)
    cmd("recipe-approve", c_recipe_approve, ID, yes=True)
    cmd("recipe-reject", c_recipe_reject, ID, ("--reason", {"required": True}))
    cmd("distill-new", c_distill_new)
    cmd("distill-jobs", c_distill_jobs)
    cmd("distill-get", c_distill_get, ID)
    cmd("distill-create", c_distill_create, FILE)
    cmd("distill-start", c_distill_start, ID, ("--spend-limit", {"type": int}), yes=True)
    cmd("distill-cancel", c_distill_cancel, ID)
    cmd("distill-finish", c_distill_finish, ID)
    cmd("distill-delete", c_distill_delete, ID, yes=True)
    cmd("distill-examples", c_distill_examples, ID, ("--status", {}), ("--flagged", {"action": "store_true"}), ("--answered", {"action": "store_true"}),
        ("--offset", {"type": int, "default": 0}), ("--limit", {"type": int, "default": 50}))
    cmd("distill-example", c_distill_example, ID, ("--status", {"choices": ["kept", "dropped", "pending"]}), ("--answer", {}))
    cmd("distill-keep", c_distill_keep, ID, ("--flagged-too", {"action": "store_true"}))
    cmd("distill-export", c_distill_export, ID, ("--out", {"required": True}), yes=True)
    cmd("finetune-new", c_finetune_new)
    cmd("finetune-jobs", c_finetune_jobs)
    cmd("finetune-get", c_finetune_get, ID)
    cmd("finetune-create", c_finetune_create, ("--name", {"required": True}), ("--distill", {"required": True}), ("--student", {"required": True}), ("--preset", {"required": True}),
        ("--assistant", {"required": True}), ("--eval-set", {"required": True}), ("--override", {"default": None, "help": "the exact phrase from finetune-new, typed by the person; never defaulted"}), yes=True)
    cmd("finetune-token", c_finetune_token, ID, yes=True)
    cmd("finetune-cancel", c_finetune_cancel, ID, yes=True)
    cmd("finetune-evaluate", c_finetune_evaluate, ID, yes=True)
    cmd("finetune-deploy", c_finetune_deploy, ID, yes=True)
    cmd("finetune-delete", c_finetune_delete, ID, yes=True)
    cmd("finetune-events", c_finetune_events, ID, ("--after", {"type": int, "default": 0}))
    cmd("finetune-wait", c_finetune_wait, ID, ("--interval", {"type": int, "default": 30}), ("--max-wait", {"type": int, "default": 1800}))
    cmd("call", c_call, "method", "path", ("--file", {}), yes=True)
    return p


def main(argv=None):
    a = build().parse_args(argv)
    a.fn(a)


if __name__ == "__main__":
    main()
