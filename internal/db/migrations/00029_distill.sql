-- +goose Up
-- Admin > Distillation: a teacher model answers a list of questions, the answers are graded or reviewed by a
-- person, and the kept ones are exported as chat JSONL. Question rows are inserted when the job is created, so a
-- restart or a failure keeps every answer already paid for and a resume only asks the rows without one.
CREATE TABLE distill_job (
    id            text        PRIMARY KEY,
    name          text        NOT NULL,
    status        text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'queued', 'running', 'review', 'done', 'failed', 'cancelled')),
    source        text        NOT NULL CHECK (source IN ('set', 'paste', 'import')),
    set_id        text        REFERENCES eval_set (id) ON DELETE SET NULL,
    set_name      text        NOT NULL DEFAULT '',
    teacher_model text        NOT NULL DEFAULT '', -- '' for an import
    judge_model   text        NOT NULL DEFAULT '', -- '' = no judge, people review
    locality      text        NOT NULL CHECK (locality IN ('private', 'public')), -- decided by the server
    settings      jsonb       NOT NULL,
    done          integer     NOT NULL DEFAULT 0,
    total         integer     NOT NULL DEFAULT 0,
    tokens        bigint      NOT NULL DEFAULT 0, -- teacher + judge
    error         text        NOT NULL DEFAULT '',
    created_by    text        REFERENCES "user" (id) ON DELETE SET NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    started_at    timestamptz,
    finished_at   timestamptz
);
-- one open job at a time, for the whole install (a draft does not count)
CREATE UNIQUE INDEX distill_job_one_open ON distill_job ((true)) WHERE status IN ('queued', 'running', 'review');
CREATE INDEX distill_job_created ON distill_job (created_at DESC);
CREATE INDEX distill_job_created_by ON distill_job (created_by);
CREATE INDEX distill_job_set ON distill_job (set_id);

CREATE TABLE distill_example (
    id          text        PRIMARY KEY,
    job_id      text        NOT NULL REFERENCES distill_job (id) ON DELETE CASCADE,
    position    integer     NOT NULL,
    question    text        NOT NULL,
    answer      text        NOT NULL DEFAULT '', -- '' until answered
    reference   text        NOT NULL DEFAULT '',
    judge_score integer     CHECK (judge_score BETWEEN 0 AND 2),
    status      text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'kept', 'dropped')),
    edited      boolean     NOT NULL DEFAULT false,
    split       text        NOT NULL DEFAULT '' CHECK (split IN ('', 'train', 'val')),
    flags       text[]      NOT NULL DEFAULT '{}', -- e.g. near_test
    UNIQUE (job_id, position)
);

-- +goose Down
DROP TABLE distill_example;
DROP TABLE distill_job;
