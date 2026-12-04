# Distillation

Admin > Distillation makes a training set from a stronger model. A **teacher** (any model or assistant) answers a list of questions, an optional **judge** grades the answers that have a reference, you keep or drop each one, and the kept ones are exported as chat JSONL (`{"messages": [...], "split": "train" | "val"}`). Train a smaller model on that file with any tool you like.

One row of the dataset is a question and the teacher's final answer. A student trained on it learns how to answer in that style. It does not learn tools or retrieval, so test a trained model inside the assistant, where it still has its knowledge.

## Where the questions come from

| Source | What happens |
|---|---|
| An eval set | Only the set's **dev** questions are used, with their reference answers. The set must have both dev and test questions and none without a split. |
| A pasted list | One question per line, no references. |
| An import | Lines of `{"question": "...", "answer": "...", "reference": "..."}` (`reference` optional). The job starts in review with the answers filled in; no teacher is called. This is how a dataset made elsewhere comes in. |

## Held-out questions never enter a job

Every question, from every source, is compared with every **test** question and every question of any set that has **no split**, across all eval sets. Comparison ignores case and punctuation. Equal questions are removed, and the create answer says how many (`removed`). Questions that share most of their words with one of those get the flag `near_test` and are shown in review. The check runs again when a job is exported (a set may have gained test questions since): such a question is left out of the file, and the response header `X-Distill-Blocked` says how many (`0` when none), and `distill.LoadGuard` is a function other modules call before using a dataset.

## Private data goes only to local models

The server decides where a job's questions may go. Eval sets, pasted lists and imports are **private** unless the admin declares the data **public** with `declared` when creating the job (`declared` is accepted for eval-set sources too; the default is private). A private job needs a **local teacher model** and, if set, a **local judge model**, because the questions go to the teacher and the answers and references go to the judge. The rule is checked when the job is created and again when it starts. A client cannot ask for a different locality.

This is the whole promise: the questions go only to local *models*. If the teacher is an assistant, the assistant still runs its own read-only tools on the question (knowledge search, web search, embeddings), and those may use hosted services, depending on how the assistant is set up. Pick a plain local model when that matters.

## Running a job

1. Create (a draft; every question row is stored now).
2. **Start.** The teacher answers `parallel` questions at a time through the normal chat engine, so an assistant's knowledge and read-only tools are used. One question has 5 minutes. Each answer is stored the moment it arrives.
3. If a judge is set and a question has a reference, the answer is graded 0 to 2. Answers graded below `drop_below` are dropped automatically. Everything else waits for you.
4. When every question is answered the job goes to **review**. You keep, drop or edit each answer. Editing an answer clears its grade.
5. **Finish** (needs at least one kept example) assigns `train` or `val` to kept examples by a fixed hash of the example id, about `val_percent` percent of them to `val` (it is a hash of each id, so a small job can get no `val` rows at all). Export is allowed in review and when done.

Only one job can be queued, running or in review at a time. A restart, an error, a stop, or the spend limit ends a running job as failed or cancelled, and **every answer already paid for is kept**. Starting it again asks only the questions without an answer; a question that cannot be answered can be dropped in review, and the job then goes on without it. When the spend limit stopped it, start it with a higher `spend_limit`. The limit counts teacher and judge tokens of the whole job.

Below about 200 examples the wizard warns that the set is fine for a smoke test and too small to teach much.

## Audit

Create, start, cancel, finish, delete and each review change are in the audit log. An export records counts only (examples, train, val, blocked), never question or answer text.

## API

See the Kera rows in [compat/openwebui-api.md](compat/openwebui-api.md): everything is under `/api/v1/distill` and admin-only.
