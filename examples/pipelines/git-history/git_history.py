#!/usr/bin/env python3
"""Make a repository's merged pull requests searchable in a Kera knowledge collection.

Environment:
  GIT_HISTORY_REPO          repository URL or local path (required)
  GIT_HISTORY_BRANCH        branch the pull requests are merged into (default: main)
  GIT_HISTORY_COLLECTION    collection to push to (required unless --no-push)
  GIT_HISTORY_TICKET_REGEX  ticket keys to list per pull request, e.g. [A-Z]{2,}-[0-9]+ (optional)

  git_history.py              fetch, write one markdown file per month, push with `kera pipeline push`
  git_history.py --no-push    fetch and write only
  git_history.py --self-test  check the script against throwaway repositories

Works in the current folder (git-history.git, git-history-docs/). Standard library and git only.
"""
import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

CLONE = "git-history.git"
OUT = "git-history-docs"
FILES_LISTED = 30  # changed file names per pull request
MARK = os.environ.get("KERA_MARK") or "::"  # without Kera's wrapper the markers are plain log lines


class Failure(Exception):
    pass


def mark(text):
    print(MARK + text, flush=True)  # flush: git and kera write to the same pipe


def userinfo(repo):
    """The user:password part of a repository URL, "" when there is none."""
    m = re.match(r"[A-Za-z][A-Za-z0-9+.-]*://([^/]*)@", repo) or re.match(r"https?://(.*:.*)@", repo)
    return m.group(1) if m else ""


def scrub(text, repo):
    """text without the repository address or anything from its user:password part."""
    text = text.replace(repo, "<repository>")
    text = re.sub(r"://[^/\s'\"]*@", "://***@", text)
    for part in re.split(r"[:/@?#]", userinfo(repo)):
        if len(part) >= 3:
            text = text.replace(part, "***")
    return text


def git(repo, *args, config=()):
    """Run git in the bare clone. Errors never carry the repository's credentials."""
    cmd = ["git"]
    for c in ("core.quotePath=false",) + tuple(config):
        cmd += ["-c", c]
    cmd += ["--git-dir", CLONE] + list(args)
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=1800,
                           env=dict(os.environ, GIT_TERMINAL_PROMPT="0"))
    except subprocess.TimeoutExpired:  # its message holds the command line, so the URL
        raise Failure("git %s took more than 30 minutes" % args[0]) from None
    except OSError as e:
        raise Failure("cannot run git: %s" % e.strerror) from None
    if p.returncode:
        raise Failure("git %s failed: %s" % (args[0], scrub(p.stderr.strip(), repo)))
    return p.stdout


def fetch(repo, branch):
    """Bring the branch into the bare clone. The URL is passed each time, so it is never stored in the clone's config."""
    git(repo, "init", "--quiet", "--bare")
    source, options = repo, []
    if os.path.isdir(repo):
        # a mounted repository usually belongs to another user; the operator named this one. The check is made by the
        # process that reads the source (upload-pack), which does not take the outer git's -c.
        source, options = os.path.abspath(repo), ["--upload-pack=git -c 'safe.directory=*' upload-pack"]
    # a configured credential helper would save the URL's password to a file
    config = ["credential.helper="] if userinfo(repo) else []
    git(repo, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", *options, "--", source,
        "+refs/heads/%s:refs/heads/%s" % (branch, branch), config=config)


def first_line(body):
    """The first line of a commit body that is not empty, a trailer or GitLab's reference: where hosts put the title."""
    for line in body.splitlines():
        line = line.strip()
        if line and not re.match(r"([A-Za-z-]+-by:|See merge request )", line):
            return line
    return ""


def parse(subject, body):
    """(kind, number, title, branch) when the commit merged a pull or merge request, else None.
    A fork owner or user in front of a branch name is dropped."""
    m = re.match(r"Merge pull request #(\d+) from [^/\s]+/(\S+)$", subject)  # GitHub merge commit
    if m:
        return "PR", m[1], first_line(body) or m[2], m[2]
    m = re.match(r"Merged in (\S+) \(pull request #(\d+)\)", subject)  # Bitbucket Cloud
    if m:
        return "PR", m[2], first_line(body) or m[1], m[1]
    m = re.match(r"Merge pull request #(\d+) in \S+ from (\S+) to \S+", subject)  # Bitbucket Data Center
    if m:
        branch = m[2].split(":")[-1]
        return "PR", m[1], branch, branch  # the body lists commits, not the title
    m = re.match(r"Pull request #(\d+): (.+)", subject)  # Bitbucket Data Center, newer
    if m:
        b = re.search(r"^Merge in \S+ from (\S+) to ", body, re.M)
        return "PR", m[1], m[2], b[1].split(":")[-1] if b else ""
    m = re.search(r"^See merge request \S*!(\d+)\s*$", body, re.M)  # GitLab
    if m:
        b = re.match(r"Merge branch '(.+?)' into ", subject)
        branch = b[1] if b else ""
        return "MR", m[1], first_line(body) or branch or subject, branch
    m = re.match(r"(.+?) \(#(\d+)\)$", subject)  # GitHub squash merge, or a merge commit titled after the pull request
    if m:
        return "PR", m[2], m[1], ""
    return None


def merged(repo, branch):
    """The pull requests on the branch's first-parent history, oldest first."""
    out = git(repo, "log", "--first-parent", "--diff-merges=first-parent", "--no-renames", "--name-only", "--no-show-signature",
              "--encoding=UTF-8", "--format=%x00%H%x00%P%x00%cs%x00%s%x00%b%x00", "refs/heads/" + branch)
    fields = out.split("\0")[1:]  # NUL cannot appear in a commit message or a file name
    prs = []
    for i in range(0, len(fields) - 5, 6):
        _, _, date, subject, body, names = fields[i:i + 6]
        found = parse(subject, body)
        if found:
            kind, number, title, branch_name = found
            prs.append((kind, number, title[:200], branch_name, date, sorted(n for n in names.split("\n") if n)))
    return prs[::-1]


def documents(prs, branch, ticket_re):
    """{file name: text}, one per month. Nothing in the text depends on when or how often this runs."""
    months = {}
    for kind, number, title, source, date, names in prs:
        lines = ["## %s %s%s: %s" % (kind, "!" if kind == "MR" else "#", number, title), "", "- Merged: " + date]
        if source:
            lines.append("- Branch: " + source)
        if ticket_re:
            keys = sorted({m.group(0) for m in ticket_re.finditer(title + "\n" + source) if m.group(0)})
            if keys:
                lines.append("- Tickets: " + ", ".join(keys))
        if names:
            more = len(names) - FILES_LISTED
            lines.append("- Changed files: " + ", ".join(names[:FILES_LISTED]) + (" and %d more" % more if more > 0 else ""))
        months.setdefault(date[:7], []).append("\n".join(lines) + "\n")
    return {"git-history-%s.md" % month: "# Merged into %s, %s\n\n%s" % (branch, month, "\n".join(entries))
            for month, entries in months.items()}


def write(docs):
    out = Path(OUT)
    out.mkdir(exist_ok=True)
    for old in out.glob("git-history-*.md"):
        if old.name not in docs:
            old.unlink()
    for name, text in docs.items():
        (out / name).write_bytes(text.encode("utf-8"))


def run(push):
    repo = os.environ.get("GIT_HISTORY_REPO", "")
    branch = os.environ.get("GIT_HISTORY_BRANCH") or "main"
    collection = os.environ.get("GIT_HISTORY_COLLECTION", "")
    pattern = os.environ.get("GIT_HISTORY_TICKET_REGEX", "")
    mark("steps fetch write" + (" push" if push else ""))
    mark("step fetch")
    if not repo:
        raise Failure("GIT_HISTORY_REPO is not set")
    if push and not collection:
        raise Failure("GIT_HISTORY_COLLECTION is not set")
    try:
        ticket_re = re.compile(pattern) if pattern else None
    except re.error as e:
        raise Failure("GIT_HISTORY_TICKET_REGEX is not a valid regular expression: %s" % e) from None
    fetch(repo, branch)

    mark("step write")
    prs = merged(repo, branch)
    if not prs:
        raise Failure("no merged pull request found on %s; nothing was written or pushed (see the README for what is recognised)" % branch)
    docs = documents(prs, branch, ticket_re)
    write(docs)
    mark("count prs=%d" % len(prs))
    mark("count files=%d" % len(docs))
    print("%d merged pull requests in %d files in %s" % (len(prs), len(docs), os.path.abspath(OUT)), flush=True)

    if not push:
        return 0
    mark("step push")
    try:
        return subprocess.run(["kera", "pipeline", "push", "--collection", collection, "--dir", OUT]).returncode
    except OSError as e:
        raise Failure("cannot run the kera command: %s" % e.strerror) from None


def self_test():
    import functools
    import http.server
    import tempfile
    import threading

    with tempfile.TemporaryDirectory() as tmp:
        src, work, bin_dir = Path(tmp, "src"), Path(tmp, "work"), Path(tmp, "bin")
        for d in (src, work, bin_dir):
            d.mkdir()
        called = Path(tmp, "kera-args")
        (bin_dir / "kera").write_text('#!/bin/sh\necho "$@" >> "%s"\n' % called)
        (bin_dir / "kera").chmod(0o755)

        env = {k: v for k, v in os.environ.items() if not k.startswith(("KERA_", "GIT_")) and not k.lower().endswith("_proxy")}
        env.update(GIT_AUTHOR_NAME="Ada Author", GIT_AUTHOR_EMAIL="ada@example.com", GIT_COMMITTER_NAME="Ada Author",
                   GIT_COMMITTER_EMAIL="ada@example.com", GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_NOSYSTEM="1",
                   PATH=str(bin_dir) + os.pathsep + env["PATH"])

        def g(*args, day="2026-01-10"):
            d = day + "T12:00:00+00:00"
            subprocess.run(["git", "-C", str(src)] + list(args), check=True, capture_output=True,
                           env=dict(env, GIT_AUTHOR_DATE=d, GIT_COMMITTER_DATE=d))

        def commit(path, *messages, day="2026-01-10"):
            p = src / path
            p.parent.mkdir(parents=True, exist_ok=True)
            with p.open("a") as f:
                f.write("SECRET-DIFF-LINE\n")
            g("add", "-A")
            g("commit", "-q", *[a for m in messages for a in ("-m", m)], day=day)

        def merge(branch, path, *messages, day="2026-01-10"):
            g("checkout", "-qb", branch, "main")
            commit(path, "inner commit (#999)", day=day)  # not on the first-parent line: ignored
            g("checkout", "-q", "main")
            g("merge", "-q", "--no-ff", branch, *[a for m in messages for a in ("-m", m)], day=day)

        def script(repo, *args, **extra):
            e = dict(env, GIT_HISTORY_REPO=str(repo), GIT_HISTORY_COLLECTION="History", GIT_HISTORY_TICKET_REGEX="[A-Z]{2,}-[0-9]+")
            e.update(extra)
            p = subprocess.run([sys.executable, os.path.abspath(__file__)] + list(args), cwd=work, env=e, capture_output=True, text=True)
            return p.returncode, p.stdout + p.stderr

        def docs():
            return {p.name: p.read_bytes() for p in (work / OUT).iterdir()}

        g("init", "-q", "-b", "main")
        commit("README", "init")
        code, out = script(src)
        assert code == 1 and "no merged pull request" in out and not called.exists(), out

        merge("fix/ABC-1", "a.txt", "Merge pull request #1 from ada-fork/fix/ABC-1", "GitHub merge\n\nlong description")
        commit("b.txt", "Squashed change XY-22 (#2)", "SECRET-BODY\n\nCo-authored-by: Bob <bob@example.com>")
        merge("gl", "c.txt", "Merge branch 'gl' into 'main'", "GitLab title\n\nSECRET-BODY", "See merge request group/project!3")
        merge("bb", "d.txt", "Merged in feature/bb (pull request #4)", "Bitbucket title\n\nApproved-by: Bob Boss")
        merge("dc", "e.txt", "Merge pull request #5 in PROJ/repo from ~BOB/repo:feature/dc to main", "* commit 'abc':\n  SECRET-BODY")
        merge("dc2", "f.txt", "Pull request #6: Data Center title", "Merge in PROJ/repo from dc2 to main\n\n* commit 'abc':")
        merge("local", "g.txt", "Merge branch 'local'")  # a local merge: not a pull request
        commit("h.txt", "direct commit, see #7")

        code, out = script(src)
        assert code == 0, out
        assert called.read_text() == "pipeline push --collection History --dir %s\n" % OUT, called.read_text()
        assert "::step fetch" in out and "::step push" in out, out
        first = docs()
        assert list(first) == ["git-history-2026-01.md"], first
        text = first["git-history-2026-01.md"].decode()
        assert re.findall(r"^## (.+)$", text, re.M) == [
            "PR #1: GitHub merge", "PR #2: Squashed change XY-22", "MR !3: GitLab title", "PR #4: Bitbucket title",
            "PR #5: feature/dc", "PR #6: Data Center title"], text
        assert "- Branch: fix/ABC-1\n- Tickets: ABC-1\n- Changed files: a.txt\n" in text, text
        assert "- Tickets: XY-22\n" in text and "- Branch: feature/bb\n" in text and "- Branch: dc2\n" in text, text
        for private in ("SECRET", "Ada", "ada", "Bob", "BOB", "@", "long description"):
            assert private not in text, private

        merge("later", "i.txt", "Merge pull request #8 from o/later", "February", day="2026-02-03")
        code, out = script(src, "--no-push", GIT_TEST_ASSUME_DIFFERENT_OWNER="1")  # as a repository mounted into the runner
        assert code == 0 and docs()["git-history-2026-01.md"] == first["git-history-2026-01.md"] and len(docs()) == 2, out
        assert len(called.read_text().splitlines()) == 1, "--no-push pushed"

        # a URL with credentials: served over http, then unreachable, then a repository that does not exist
        g("update-server-info")

        class Handler(http.server.SimpleHTTPRequestHandler):
            def do_GET(self):  # asks for a password, so git really uses the one in the URL
                if self.headers.get("Authorization"):
                    return super().do_GET()
                self.send_response(401)
                self.send_header("WWW-Authenticate", "Basic")
                self.end_headers()

            def log_message(self, *args):
                pass

        # a helper that saves every password it is told about, as a developer's own git setup may
        Path(work, ".gitconfig").write_text("[credential]\n\thelper = store\n")
        env.update(HOME=str(work), GIT_CONFIG_GLOBAL=str(work / ".gitconfig"))
        handler = functools.partial(Handler, directory=str(src / ".git"))
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        secret = "s3cretpass"
        url = "http://bot:%s@127.0.0.1:%d/" % (secret, server.server_port)
        try:
            code, out = script(url, "--no-push")
            assert code == 0 and secret not in out, out
            code, out = script(url + "missing.git")
            assert code == 1 and "git fetch failed" in out and secret not in out, out
        finally:
            server.shutdown()
            server.server_close()
        code, out = script(url)
        assert code == 1 and "git fetch failed" in out and secret not in out, out
        code, out = script(src, GIT_HISTORY_BRANCH="nope")
        assert code == 1 and "git fetch failed" in out, out
        for p in work.rglob("*"):
            assert p.is_dir() or secret.encode() not in p.read_bytes(), "credentials written to %s" % p
        assert len(called.read_text().splitlines()) == 1, "a failed run pushed"
    print("self-test ok")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--no-push", action="store_true", help="write the files and stop")
    ap.add_argument("--self-test", action="store_true", help="check the script against throwaway repositories")
    args = ap.parse_args()
    if args.self_test:
        self_test()
        return 0
    try:
        return run(not args.no_push)
    except Failure as e:
        mark("fail " + " ".join(str(e).split()))
        return 1


if __name__ == "__main__":
    sys.exit(main())
