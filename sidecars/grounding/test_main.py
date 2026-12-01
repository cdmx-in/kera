import json
import math
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

import pytest

import main

PASSAGE = "Refunds are paid within 14 days. The status moves to AWAITING_APPROVAL and the limit is 1,500 EUR."


def envelope(reply, evidence=None, complete=True, said="what is the refund limit?"):
    if evidence is None:
        evidence = [{"cite": 1, "name": "refunds.md", "text": PASSAGE}]
    return {"run": {"id": "r1"}, "model": {"id": "m1"}, "message": {"content": reply},
            "request": {"messages": [{"role": "user", "content": said},
                                     {"role": "assistant", "content": "earlier reply: 9999"}]},
            "evidence": evidence, "evidence_complete": complete}


def config(**env):
    return main.Config({"GROUNDING_" + k.upper(): v for k, v in env.items()})


def test_statements_skip_code_and_headings():
    reply = """## Limits 2026
The limit is 1,500 EUR [1]. Refunds take 14 days.[1]

- First item, e.g. a refund
- Second item [1, 2]
```
curl 123456
```
| Status | Code |
|---|---|
| held | ERR_42 |
"""
    assert main.statements(reply) == [
        "The limit is 1,500 EUR [1].", "Refunds take 14 days.[1]", "First item, e.g. a refund",
        "Second item [1, 2]", "| Status | Code |", "| held | ERR_42 |"]
    assert main.cited("a [1, 2] b [4][1]") == [1, 2, 4]


def test_exact_values():
    assert main.exact_values("Set `max_retries` to 500ms for ABC-12 in DRAFT, 3 times [123].") == [
        "max_retries", "500", "ABC-12", "DRAFT"]
    assert main.exact_values("It is _very_ quick, takes 14 days and costs 1,500 EUR.") == ["1,500"]


@pytest.mark.parametrize("value, text, found", [
    ("1,500", "the limit is 1500 eur", True),
    ("500", "the limit is 1500 eur", False),
    ("500", "version 500.5", False),
    ("500", "it is 500.", True),
    ("AWAITING_APPROVAL", "status: awaiting_approval", True),
])
def test_occurs(value, text, found):
    assert main.occurs(value, main.normalise(text)) is found


def test_supported_reply_is_not_flagged_and_gets_no_notice():
    cfg = config(mode="warn")
    reply = "The limit is 1500 EUR and the status is AWAITING_APPROVAL [1]."
    assert main.check(cfg, envelope(reply))["flagged"] == 0
    assert main.outlet(cfg, envelope(reply)) == {}


def test_invented_values_are_flagged(capsys):
    cfg = config(mode="warn")
    # 9999 is only in an earlier reply, which is no evidence
    out = main.outlet(cfg, envelope("The limit is 2,750 EUR [1]. Error ERR_LIMIT applies to 9999."))
    block = out["events"][0]["data"]["block"]
    assert (block["type"], block["kind"]) == ("notice", "grounding")
    assert block["text"] == "Source check: 2 statements to verify."
    assert block["items"] == ["“The limit is 2,750 EUR.” — not in the sources: 2,750",
                              "“Error ERR_LIMIT applies to 9999.” — not in the sources: ERR_LIMIT, 9999"]
    logged = capsys.readouterr().out
    assert json.loads(logged)["flagged"] == 2 and json.loads(logged)["missing_values"] == 3
    # counts only: neither the statements nor their values
    assert "2,750" not in logged and "ERR_LIMIT" not in logged and "applies" not in logged


def test_log_mode_changes_nothing(capsys):
    assert main.outlet(config(), envelope("The limit is 2750 EUR.")) == {}
    assert json.loads(capsys.readouterr().out)["flagged"] == 1


@pytest.mark.parametrize("statement, quoted", [
    ("**Refunds** take `14` days [1][2].", "Refunds take 14 days."),
    ("See [the policy](https://example.com/a) for ERR_42 [3] .", "See the policy for ERR_42."),
    ("| held | ERR_42 |", "held | ERR_42"),
    ("word " * 40, ("word " * 22).strip() + "…"),
])
def test_quote(statement, quoted):
    assert main.quote(statement) == quoted


def test_the_notice_names_each_statement_once_and_counts_the_rest(monkeypatch):
    monkeypatch.setattr(main, "ask_model", lambda *a: 0.0)
    reply = " ".join(f"Item {n} costs {n}000 EUR [1]." for n in range(2, 9))
    block = main.notice(main.check(config(model_url="http://model/v1"), envelope(reply)))
    assert block["text"] == "Source check: 7 statements to verify."
    assert len(block["items"]) == 6 and block["items"][-1] == "and 2 more"
    assert block["items"][0] == "“Item 2 costs 2000 EUR.” — not in the sources: 2000; the cited source may not support it"


def test_what_the_user_wrote_is_not_invented():
    assert main.check(config(), envelope("You asked about order 778899.", said="where is 778899?"))["flagged"] == 0


def test_json_tool_results_are_read_as_their_strings():
    evidence = [{"name": "lookup", "text": json.dumps({"note": "state:\nIN_TRANSIT", "count": 4120})}]
    assert main.check(config(), envelope("It is IN_TRANSIT with 4120 rows.", evidence))["flagged"] == 0


def test_numbered_passages_of_the_knowledge_search_tool():
    result = json.dumps([{"source": 3, "file": "a.md", "text": "alpha"}])
    assert main.passages([{"name": "query_knowledge_files", "text": result}]) == {3: ["alpha"]}
    # another tool's "source" field is not a citation number
    assert main.passages([{"name": "lookup", "text": result}]) == {}


def test_nothing_to_check_and_incomplete_evidence():
    cfg = config(mode="warn")
    assert main.outlet(cfg, envelope("The year is 2026.", evidence=[])) == {}
    out = main.outlet(cfg, envelope("The limit is 2750.", complete=False))
    assert out["events"][0]["data"]["block"]["text"].startswith("Source check not run")
    plain = envelope("The limit is 2750.")
    del plain["evidence"]
    assert main.outlet(cfg, plain) == {}


def test_yes_probability():
    tops = [{"token": " Yes", "logprob": math.log(0.6)}, {"token": "no", "logprob": math.log(0.2)}]
    assert main.yes_probability(tops) == pytest.approx(0.75)
    # "No" missing: at most as likely as the last token listed
    assert main.yes_probability([{"token": "Yes", "logprob": -0.1}, {"token": "The", "logprob": -3}]) < 1
    with pytest.raises(ValueError):
        main.yes_probability([{"token": "Maybe", "logprob": 0}])


def test_support_flags_a_low_score(monkeypatch):
    asked = []

    def fake(cfg, prompt, timeout):
        asked.append(prompt)
        return 0.9 if "STATEMENT:\nRefunds take 14 days." in prompt else 0.01

    monkeypatch.setattr(main, "ask_model", fake)
    cfg = config(mode="warn", model_url="http://model/v1")
    result = main.check(cfg, envelope("Refunds take 14 days. [1] Refunds are never paid [1]. No citation here."))
    assert (result["cited"], result["low"], result["flagged"], result["unchecked"]) == (2, 1, 1, 0)
    assert len(asked) == 2 and PASSAGE in asked[0]
    assert main.notice(result)["items"] == ["“Refunds are never paid.” — the cited source may not support it"]


def test_a_model_that_fails_leaves_the_statement_unchecked(monkeypatch):
    def down(cfg, prompt, timeout):
        raise urllib.error.URLError("secret prompt text")

    monkeypatch.setattr(main, "ask_model", down)
    result = main.check(config(model_url="http://model/v1"), envelope("Refunds take 14 days [1]."))
    assert (result["unchecked"], result["low"], result["flagged"], result["errors"]) == (1, 0, 0, ["URLError"])
    assert main.notice(result) == {"type": "notice", "kind": "grounding", "text": "Source check: 1 statement not checked."}


def test_out_of_time_and_unknown_citation(monkeypatch):
    monkeypatch.setattr(main, "ask_model", lambda *a: pytest.fail("asked after the budget"))
    cfg = config(model_url="http://model/v1", budget_seconds="0")
    result = main.check(cfg, envelope("Refunds take 14 days [1]. See also this [7]."))
    assert (result["unchecked"], result["unresolved_citations"], result["errors"]) == (2, 1, ["out_of_time"])


def test_template_is_filled_in_one_pass(monkeypatch):
    seen = []
    monkeypatch.setattr(main, "ask_model", lambda cfg, prompt, timeout: seen.append(prompt) or 1.0)
    cfg = config(model_url="http://model/v1")
    main.check(cfg, envelope("The claim is here [1].", [{"cite": 1, "name": "a", "text": "has {claim} in it"}]))
    assert "has {claim} in it" in seen[0]


def test_chunks_keep_every_word():
    text = " ".join(f"w{i}" for i in range(5000))
    parts = list(main.chunks(text, 600))
    assert len(parts) > 1 and all(len(p) <= 600 for p in parts) and " ".join(parts) == text


def test_server_needs_the_key_and_answers():
    server = ThreadingHTTPServer(("127.0.0.1", 0), main.handler(config(mode="warn", key="k1")))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"

    def post(body, key="k1"):
        req = urllib.request.Request(base + "/outlet", body, {"Authorization": "Bearer " + key})
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, json.load(r)
        except urllib.error.HTTPError as e:
            return e.code, {}

    try:
        body = json.dumps(envelope("The limit is 2750 EUR.")).encode()
        assert post(body, key="wrong")[0] == 401
        assert post(b"not json")[0] == 400
        status, out = post(body)
        assert status == 200 and out["events"][0]["type"] == "block"
        with urllib.request.urlopen(base + "/health", timeout=5) as r:
            assert json.load(r) == {"status": "ok", "mode": "warn", "model_check": False}
    finally:
        server.shutdown()


def test_deeply_nested_json_does_not_stop_the_check():
    deep = "[" * 100_000
    evidence = [{"name": "lookup", "text": deep}, {"name": "query_knowledge_files", "text": deep}]
    assert main.check(config(), envelope("The limit is 2750 EUR.", evidence))["flagged"] == 1


def test_the_default_budget_fits_the_timeout_kera_gives_a_hook():
    assert config().budget < 10
