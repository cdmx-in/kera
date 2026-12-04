# Contributing

Thanks for helping. A few rules keep the project healthy.

## Sign your commits (DCO)

Every commit needs a `Signed-off-by:` line (`git commit -s`). It certifies the
[Developer Certificate of Origin](https://developercertificate.org/): you wrote
the change or have the right to submit it under the Apache-2.0 license.

## Clean-room rule for Open WebUI

Kera serves a subset of the Open WebUI HTTP API, so existing scripts and clients keep working, but it is not a fork.

- You may read Open WebUI to learn route paths, JSON field names, database column meanings and observable behaviour. Write what you learn in your own words in `docs/compat/openwebui-api.md`, and implement from that document.
- Do not copy code, comments, docstrings, prompt texts, CSS, tests or translations from any Open WebUI release newer than v0.6.5.
- Code ported from v0.6.5 or older (BSD-3-Clause) must start with the header below and be listed in `docs/compat/ports.md`:

  ```
  // Portions derived from Open WebUI v0.6.5 (BSD-3-Clause), Copyright (c) 2023-2025 Timothy Jaeryang Baek.
  // Upstream: <path> @ v0.6.5. See NOTICE.
  ```

## Pull requests

- Use a conventional-commit title (`feat:`, `fix:`, `docs:`, ...).
- Run `make test` before pushing. Database tests need `make testdb`.
- Keep deployment-specific names, URLs and prompts out of the core; they belong in your own configuration.
- Small, focused changes review fastest.

## Releases (maintainers)

The version is the git tag: `make`, `deploy.sh` and the release workflow stamp `internal/version` with `git describe --tags`, so a build at a tag reports `v1.3.0` and a build after it `v1.3.0-4-gabc1234` (`-dirty` with uncommitted changes). There is no version file to edit.

1. **Pick the number** from the last tag (`git describe --tags --abbrev=0`), [semver](https://semver.org/): patch for fixes only, minor for new features, major when an upgrade needs people to change their setup (a removed setting, route or environment variable).
2. **Write What's new** in `web/src/features/whatsnew/releases.ts`: a new entry on top with the version and today's date. It is for the people who use Kera: plain words, nothing the release does not really do, `for` on a note that only admins or people with a permission can use. The app shows the running version's entry once to each person, by itself, and keeps it in the account menu.
3. **Check**: `make lint && make test`.
4. **Commit and tag**: `git commit -s -m "release: v1.3.0"`, then an annotated tag `git tag -a v1.3.0 -m "Kera v1.3.0"`, and push both: `git push origin main v1.3.0`.
5. **The release workflow** checks the entry (it publishes nothing for a tag without a dated one), then publishes the images. Write the GitHub release page for people who run Kera: upgrade steps and migrations, as for earlier releases.
6. **Docker Hub.** The workflow's `dockerhub` job copies the released `kera` image (only that one) from GHCR to [`docker.io/cdmx1/kera`](https://hub.docker.com/r/cdmx1/kera) under the same tags. It is skipped until the repository has, under Settings > Secrets and variables > Actions, the variable `DOCKERHUB_USERNAME` (the Docker Hub account to sign in as) and the secret `DOCKERHUB_TOKEN` (an access token of that account with Read & Write permission). Until then, run this after the workflow, with the release's tag, on a machine signed in to Docker Hub with push access:

   ```sh
   docker buildx imagetools create -t docker.io/cdmx1/kera:v1.4.0 -t docker.io/cdmx1/kera:latest ghcr.io/cdmx-in/kera:v1.4.0
   ```

## Build and run from source

You need Go 1.26, Node 24 and pnpm.

```sh
make testdb                       # Postgres 18 + pgvector on 127.0.0.1:55432
export KERA_DATABASE_URL=postgres://kera:kera-test@127.0.0.1:55432/kera?sslmode=disable
export KERA_SECRET_KEY=$(openssl rand -hex 32)
make build && ./kera serve        # http://localhost:8080
```

Run the tests with `make test`. The database tests use the `testdb` container.

## Layout

| Path | What |
|---|---|
| `cmd/kera` | the binary: `serve`, `db`, `apply`, `export`, `user`, `pipeline`, `health`, ... |
| `internal/` | server packages, one per feature |
| `web/` | React + Vite app, embedded into the binary |
| `sidecars/` | helper services: document extraction and the pipeline runner (both in the Compose stack), reranking, Cowork desktop, source check |
| `deploy/` | Docker Compose example, with opt-in Ollama and LiteLLM profiles |
| `docs/` | documentation |

## Where to start

- Look for issues labelled [`good first issue`](https://github.com/cdmx-in/kera/labels/good%20first%20issue) or [`help wanted`](https://github.com/cdmx-in/kera/labels/help%20wanted).
- Documentation fixes are welcome: a wrong command, a missing step in a troubleshooting table, an out-of-date row in [docs/comparison.md](docs/comparison.md) (include a link to the source).
- Set up: `make testdb` starts the test Postgres, `make build` builds the web app and the binary, `make test` runs the Go and web tests. [AGENTS.md](AGENTS.md) describes the code layout: each feature is one package under `internal/`.
- Dependabot opens grouped dependency update pull requests every week (`.github/dependabot.yml`); a review of one is welcome: read the release notes of what changed and check that CI passes.
- For a larger change, open an issue or a [discussion](https://github.com/cdmx-in/kera/discussions) first so the approach can be agreed before you write it.
