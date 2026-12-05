# Fine-tuning

Admin > Fine-tuning trains a small model (a **student**) on the kept examples of a finished [distillation](distillation.md) job, tests it inside an assistant, and offers it to you only when you click Deploy. Nothing the training makes is visible to anyone before that.

The training runs in a container, the **trainer**, which you start with one pasted command on any machine with an NVIDIA GPU: a rented one (RunPod, Vast.ai and similar), a cloud instance, or a server of your own. The trainer calls Kera over HTTPS with a token made for that one job. It does not need to be on your network, and Kera never connects out to it.

Training on this server's own GPU is not built yet: the wizard shows it as "Coming next".

> **Status when this shipped.** The whole path was tested end to end with a stand-in trainer that runs the real trainer code and fakes only the training step and the GPU check: the wizard, the per-job token, the chunked upload, registration as a hidden model, the evaluation, the verdict and Deploy, plus cancel, restart, disk-full and corrupted-chunk handling. **Training on a real GPU, the conversion of the result to a model file, and the trainer image itself had not been run before this release.** Try it first with a small student and a small dataset, and tell us what breaks.

## What it does

1. **Pick the data.** A distillation job in status `done`: its kept examples, the `train` and `val` split it already has.
2. **Pick the student and how hard to train it.** The list of students is in code: each is small enough for QLoRA (4-bit weights, a small trainable adapter) on a 24 GB GPU and has a licence that lets you keep what you train. The presets (quick try, balanced, thorough) set the adapter size, the passes over the data and the learning rate. The default trainer uses TRL and PEFT with 4-bit bitsandbytes. A variant that trains with [Unsloth](https://github.com/unslothai/unsloth) can be built from `sidecars/trainer/unsloth/` (see its [README](../sidecars/trainer/unsloth/README.md)); it is not published, because Unsloth's files are mostly AGPL-3.0.
3. **Pick the test.** An assistant (a real, visible assistant, not a plain model; for private data one on a local model, because the test questions go to it), and an eval set that has a **test** split in which every question has required facts. This is checked when you start, not after the training. The tuned model is judged on those test questions, in that assistant (same instructions, tools and knowledge, only the base model changes).
4. **Start.** Kera shows one `docker run` command. Paste it on the GPU machine. The page shows "waiting for the trainer", then the trainer's GPU, the loss curve and an estimate of the time left.
5. **Registration.** When the trainer has uploaded its result, Kera registers it in Ollama as a model named `kera-<name>-<n>` (never the name of a model that exists), pulling the student's base model first if Ollama does not have it.
6. **Evaluation.** The test questions are asked twice each, once of the assistant as it is and once of the same assistant with the tuned model in place, and graded by a judge. The page shows both scores with their 95% intervals and a verdict.
7. **Deploy.** You click Deploy, and the model stops being hidden. It is still your decision who may use it (the model's access settings, as for any model). A model that was not tested (see below) cannot be deployed.

Only one fine-tune can be open (waiting, training, being registered or evaluated) at a time. Cancel it, or let it end, to start another.

A student is listed as unusable, with the reason, when a job with it would be refused now: Ollama cannot be reached, or the student's base model is not in Ollama and cannot be downloaded from this server (an offline install). The check from this server is an approximation; Ollama may differ.

## The command

```sh
docker run --rm --gpus all -e KERA_URL=https://kera.example.com -e KERA_JOB=<job id> -e KERA_TOKEN=<token> ghcr.io/cdmx-in/kera-trainer:<version>
```

On a rented GPU service whose machines run an **image with environment variables** (RunPod and Vast.ai pods do not give you a `docker run`), use the same three values as a recipe: image `ghcr.io/cdmx-in/kera-trainer:<version>`, environment variables `KERA_URL`, `KERA_JOB` and `KERA_TOKEN`, a GPU with 24 GB, and no start command (the image starts the trainer). Paste the values from the command into the service's form.

`KERA_URL` is Kera's public address (`KERA_URL` of the server), so the machine must be able to reach it. The command is shown once, when the job is made; **Show a new command** makes a new token and the old one stops working at once. A token expires after 24 hours and, once the job has ended, is good for nothing but an answer that tells the trainer to stop.

## What leaves this server

The training data: every question and answer of the kept examples, as plain text, to the trainer. Nothing else: not your eval sets, assistants, knowledge or settings. The trainer sends back metrics (step, loss, the GPU's name and memory) and the finished model, and it talks only to `KERA_URL` and to Hugging Face (where it downloads the student model).

- **Private data.** A distillation job whose data is private is refused for a remote trainer, unless you type the exact sentence the wizard shows. That choice is recorded in the audit log (`finetune.private_override`, with counts only). For anything sensitive, use a machine you control, or a provider's dedicated option rather than a shared marketplace host. The rented machine's owner can in principle read what is on it.
- **Held-out questions.** The leakage check of the distillation module runs again when the job is made and again when the trainer fetches the data: a question that has become a test question of any eval set since is left out and counted in `blocked`.
- **A model that comes back could be poisoned**, by a machine you do not control. That is why it is registered hidden, tested, and deployed only by a click.

Besides the training data, **this server asks the public Ollama registry** (a HEAD request for the base model's manifest, answered from a 10-minute cache) whether a student's base model exists, when Ollama does not have it yet. That is how the wizard knows to mark a student unusable on an install that is offline.

## Limits and checks

| | |
|---|---|
| Upload | Chunks of 32 MiB, each with its SHA-256 (a chunk that does not match is `422 bad_chunk` and the trainer sends it again). The trainer then calls complete, which starts the whole-file check in the background and answers `202 {"verifying": true}` (as often as it is asked, until it is done); the answer is then `200 {"ok": true}`, or `422 bad_artifact` for a file that does not match, which the trainer reports as a failure. Registration starts only after a good check. Nothing here depends on the trainer's connection staying up. |
| Disk | Before the **first** chunk Kera needs free disk space of twice the largest the artifact can be (2 x chunks x chunk size); a later chunk needs room for itself and 256 MiB more. When there is not enough, Kera answers `507 disk_full`, **keeps the job and the chunks it has**, and the job page says "This server is out of disk space" until a chunk is taken again; the trainer retries with a long back-off (up to about 30 minutes) and never reports a failure for it. Free some space and the upload goes on. |
| Size | At most 20 GiB for a merged model and 2 GiB for an adapter, per job. |
| Examples | A warning under 200. A job needs at least one `train` example left after the leakage check. |
| Metrics | A trainer sends at most one event every 2 seconds (Kera ignores faster ones); only `train` events move the step, loss and time left. Kera keeps up to 20 000 event rows per job and accepts, but does not store, later ones. |
| Restart | A server restart fails a job that was training, uploading, being registered or evaluated, with a message. A job still waiting for its trainer, and a ready one, stay as they are. |
| Time | A token lasts 24 hours. A job that waited that long without a trainer ending is failed when the next one is made. |

**Two trainers on one job** are not supported. To start the job on another machine, use **Show a new command** (a new token): the old token stops working at once, and a chunk that an old run was still sending when a new run began is refused (`422 bad_chunk`). Once the whole-file check has started the job takes no more chunks.

**A trainer that is started again** (its machine restarted it, or you pasted the command again) while an upload was in progress asks for the data again: Kera throws the partial upload away and puts the job back to training, and the new run trains from the start. "Show a new command" is allowed while waiting, training or uploading.

When a refused chunk is answered (507, 422, 401), Kera first reads and discards the rest of the body and closes the connection after, so a trainer sending 32 MiB sees the status instead of a broken connection.

**Answers to the trainer.** `401` for a wrong or expired token. `409` with `{"error": "cancelled"}` means the job was **cancelled**: stop, and nothing else is ever a 409. A job that has moved on (its upload is accepted and being registered or tested, it is ready or deployed, or it failed) answers `422 wrong_state` to a trainer call, except that complete, asked again with the same hash, still says `ok`. Every other state conflict (a complete call before all chunks are there, a different number of chunks than announced) is `422` with `{"error": "<code>", "message": "..."}`, and `507` is the disk case above.

The staged upload is kept under `KERA_DATA_DIR/finetune/<job id>/` only until Kera has sent it to Ollama (or the job ends); it is deleted then. Registration needs free disk space for the file in Ollama too.

## Adapter or merged model

A LoRA adapter is a few hundred MB, and Ollama can build a model from a base model plus an adapter. Recent Ollama versions **no longer accept adapters**: when a job is made, Kera asks the running Ollama whether it does (and only for students whose model family has taken adapters), and otherwise the trainer merges the adapter into the model and uploads a quantised GGUF (Q4_K_M) of a few GB. The job page tells which it is (`adapter_only`). A merged model has no parent to inherit from, so Kera gives it the base model's template, system prompt and parameters.

## The verdict

The tuned model is compared with the assistant as it is on the **test** questions only, with the rule that [Admin > Improvement](improver.md) keeps or rolls back a version by: judge grade, required facts found and invented details in points from 0 to 100 (noise and tolerance 8 points each). Unlike the Improver it does not compare tokens per answer: two different models write answers of different lengths without being better or worse for it. **Better** needs one measure to improve by more than its noise and none to get worse by more than its tolerance; **worse** is one measure getting worse by more than its tolerance; anything else, or a run with too many failed or ungraded answers, is **can't tell**. With a few test questions a big gap is needed: the page shows the intervals, and "can't tell" is an honest answer.

A **private** dataset is judged by a local model (the local task model of Settings > Tasks), because the judge reads the reference answers and the tuned model's answers. A public one uses the assistant's task model.

## Models left behind

The tuned model's row in Models is written **hidden before** Ollama creates the model, and a base model that Kera had to download for the job gets a hidden row too, so neither can appear for everyone on an install where base models are public (show the base under Admin > Models if you want it used). When a job is cancelled during registration or evaluation, fails during registration, or you delete a `ready`, `failed` or `cancelled` job, Kera removes the model from Ollama and then its hidden row. The row is removed only when the model is confirmed gone; when Ollama cannot be asked, the row stays and the job says to remove the model by hand (`ollama rm <name>`). A deployed model stays when its job is deleted. A job whose **evaluation** fails keeps its registered model (the job is failed and still names it): press **Evaluate** to ask the test questions again, or delete the job to remove the model. When a create is interrupted and the model is not (yet) listed in Ollama, the hidden row is kept as well, because the create may still finish; the job error says so.

If the eval set has lost its test questions by the time the model is registered, the job is not failed: it stays `ready` with no verdict and cannot be deployed. Add test questions and press **Evaluate** (`POST /api/v1/finetune/jobs/{id}/evaluate`, from `ready`, or from `failed` while the model is still in Ollama).

## GPU and provider notes

- Pick a GPU with 24 GB for the 7B students; the 1.5B student fits in less. The page shows the memory the trainer reports.
- A first small run (quick try, the smallest student) shows whether the pipeline works on a machine before you pay for a long one. It is usually about an hour for a small job; prices differ by provider and change, so check the provider's own page.
- The container needs the NVIDIA container toolkit (`--gpus all`) and outbound HTTPS to Kera and to Hugging Face. It runs as a non-root user and needs no Docker socket.
- Stop the machine when the job ends: the trainer exits by itself, but a rented instance goes on billing until you stop it.

## Audit

Create, new command, cancel, delete, evaluate and deploy are in the audit log, and so is a private override. Entries carry counts and ids, never an example, a token or the command.

## API

Everything is under `/api/v1/finetune` (admin only) and `/api/v1/trainer/jobs/{id}` (the trainer, with the job's token as a Bearer token and never a user session). See the Kera rows in [compat/openwebui-api.md](compat/openwebui-api.md).
