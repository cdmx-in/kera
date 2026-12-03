# Search your merged pull requests in Kera

`git_history.py` turns the merged pull requests (GitLab: merge requests) of one repository into a knowledge collection, so people can ask "which change touched the login page in March?". It writes one markdown file per month and pushes them with [`kera pipeline push`](../../../docs/pipelines.md). A month that did not change is the same bytes as last time, so it is not uploaded again.

**Anyone who can read the collection sees the titles, branch names and changed file names of the repository**, whether or not they can open the repository itself. They are copied as written, so a customer name or a secret that someone put in a title or a file name is published too. Choose who can read the collection with that in mind.

Each entry holds the number, title, source branch (when the commit message names it), merge date, ticket keys (optional) and up to 30 changed file names. No diffs, no description beyond the title, no author names or email addresses.

## What counts as a merged pull request

The script reads the first-parent history of one branch and recognises these commit messages:

| Host | Message |
|---|---|
| GitHub | `Merge pull request #N from owner/branch`, or a title ending in `(#N)` (squash merge) |
| GitLab | a merge commit with `See merge request group/project!N` |
| Bitbucket Cloud | `Merged in branch (pull request #N)` |
| Bitbucket Data Center | `Merge pull request #N in PROJ/repo from branch to main`, or `Pull request #N: title` |

Not seen: rebase and fast-forward merges (they leave no trace in the message) and custom merge message templates. A direct commit whose title ends in `(#N)` is counted as a pull request even if `N` is an issue. If nothing is recognised, or the repository cannot be read, the script fails and pushes nothing.

## Settings

| Variable | Meaning |
|---|---|
| `GIT_HISTORY_REPO` | Repository URL, or the path of a local repository |
| `GIT_HISTORY_BRANCH` | Branch the pull requests are merged into (default `main`) |
| `GIT_HISTORY_COLLECTION` | Knowledge collection to push to |
| `GIT_HISTORY_TICKET_REGEX` | Optional, for example `[A-Z]{2,}-[0-9]+`; the whole match in a title or branch name is listed |

Needs Python 3.9 or newer and git 2.29 or newer. To read the result before anything is sent:

```sh
GIT_HISTORY_REPO=https://github.com/OWNER/REPO.git python3 git_history.py --no-push
cat git-history-docs/*.md
```

It keeps a bare clone in `git-history.git` and writes `git-history-docs/`, both in the current folder. `python3 git_history.py --self-test` checks the script against throwaway repositories.

## Run it as a Kera-run pipeline

The runner in the Compose stack has Python, git and `kera` already ([Kera-run pipelines](../../../docs/kera-run-pipelines.md)). It must be able to reach your git host.

1. **Admin > Pipelines > New**: name it, and create or choose the collection. Use one pipeline and one collection per repository.
2. In its edit page choose **How it runs: Run by Kera**.
3. **Script** tab: add `git_history.py`, pick it as the entry file, save.
4. **Environment** tab: add `GIT_HISTORY_REPO` and `GIT_HISTORY_COLLECTION` (and the optional ones).
5. Set a timetable, for example daily, then **Run now**. The run shows the steps `fetch`, `write` and `push`.

**Private repository**: use an HTTPS URL with a read-only access token, such as `https://USER:TOKEN@host/group/repo.git` (percent-encode special characters), and tick **Secret** for the variable. The script does not print the URL's credentials or write them to a file; git does get the URL as an argument, so it is visible in the process list of the runner while a fetch runs. SSH works only if you give the runner a key and a known-hosts file yourself.

**Local repository**: mount it read-only into the runner and set `GIT_HISTORY_REPO` to the mounted path. The script reads that repository's local branch, so keep it up to date.

## Or run it from your own scheduler

With a [`kera` binary](../../../docs/pipelines.md#wrap-a-script) where the script runs, set `KERA_URL`, `KERA_PIPELINE` and `KERA_PIPELINE_TOKEN` besides the variables above, and start it from cron or CI:

```sh
kera pipeline run -- python3 git_history.py
```
