-- +goose Up
-- Eval sets, runs and per-answer results (Admin > Evals). A set is a list of
-- questions with required facts; a run asks one model every question; a result
-- is one answer with its scores, tool calls and usage.
CREATE TABLE eval_set (
    id          text        PRIMARY KEY,
    name        text        NOT NULL UNIQUE,
    description text        NOT NULL DEFAULT '',
    system      text        NOT NULL DEFAULT '',
    cases       jsonb       NOT NULL,
    created_by  text        REFERENCES "user" (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE eval_run (
    id          text        PRIMARY KEY,
    set_id      text        NOT NULL REFERENCES eval_set (id) ON DELETE RESTRICT,
    model_id    text        NOT NULL,
    repeats     integer     NOT NULL DEFAULT 1 CHECK (repeats BETWEEN 1 AND 5),
    judge_model text        NOT NULL DEFAULT '',
    source      text        NOT NULL DEFAULT 'live' CHECK (source IN ('live', 'import')),
    status      text        NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
    done        integer     NOT NULL DEFAULT 0,
    total       integer     NOT NULL DEFAULT 0,
    error       text        NOT NULL DEFAULT '',
    meta        jsonb       NOT NULL DEFAULT '{}',
    summary     jsonb       NOT NULL DEFAULT '{}',
    created_by  text        REFERENCES "user" (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    started_at  timestamptz,
    finished_at timestamptz
);
CREATE INDEX eval_run_set ON eval_run (set_id);
CREATE INDEX eval_run_created ON eval_run (created_at DESC);

CREATE TABLE eval_result (
    run_id         text    NOT NULL REFERENCES eval_run (id) ON DELETE CASCADE,
    case_id        text    NOT NULL,
    rep            integer NOT NULL DEFAULT 0,
    system         text    NOT NULL DEFAULT 'kb' CHECK (system IN ('kb', 'bare')),
    answer         text    NOT NULL DEFAULT '',
    facts          numeric NOT NULL DEFAULT 0,
    evidence       numeric,
    judge_score    integer,
    judge_invented boolean,
    judge_note     text    NOT NULL DEFAULT '',
    tool_calls     jsonb   NOT NULL DEFAULT '[]',
    usage          jsonb   NOT NULL DEFAULT '{}',
    sources        integer NOT NULL DEFAULT 0,
    seconds        numeric,
    error          text    NOT NULL DEFAULT '',
    PRIMARY KEY (run_id, system, case_id, rep)
);

-- +goose Down
DROP TABLE eval_result;
DROP TABLE eval_run;
DROP TABLE eval_set;
