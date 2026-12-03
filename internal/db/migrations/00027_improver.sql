-- +goose Up
-- Admin > Improvement: a target (what gets better), its versions, and rounds
-- that measure them on an eval set. eval_run learns which split, version and
-- round it belongs to.
CREATE TABLE improver_target (
    id                 text        PRIMARY KEY,
    kind               text        NOT NULL CHECK (kind IN ('assistant', 'cowork')),
    ref                text        NOT NULL DEFAULT '', -- model id of an assistant; '' for cowork
    set_id             text        NOT NULL REFERENCES eval_set (id) ON DELETE RESTRICT,
    settings           jsonb       NOT NULL,
    recipe             text        NOT NULL DEFAULT '', -- '' = the built-in recipe
    current_version_id text,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    UNIQUE (kind, ref)
);

CREATE TABLE improver_round (
    id              text        PRIMARY KEY,
    target_id       text        NOT NULL REFERENCES improver_target (id) ON DELETE CASCADE,
    status          text        NOT NULL DEFAULT 'measuring' CHECK (status IN ('measuring', 'proposing',
                    'awaiting_version', 'evaluating', 'proposing_recipe', 'awaiting_recipe', 'done', 'stopped', 'failed')),
    settings        jsonb       NOT NULL, -- as they were at the start, models resolved
    recipe          text        NOT NULL DEFAULT '',
    recipe_proposal text        NOT NULL DEFAULT '',
    recipe_reason   text        NOT NULL DEFAULT '',
    recipe_note     text        NOT NULL DEFAULT '', -- why an admin rejected the last recipe proposal
    spent           bigint      NOT NULL DEFAULT 0,  -- tokens
    error           text        NOT NULL DEFAULT '',
    started_by      text        REFERENCES "user" (id) ON DELETE SET NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    finished_at     timestamptz
);
-- one open round at a time, for the whole install
CREATE UNIQUE INDEX improver_round_one_open ON improver_round ((true)) WHERE status NOT IN ('done', 'stopped', 'failed');
CREATE INDEX improver_round_target ON improver_round (target_id, created_at DESC);

CREATE TABLE improver_version (
    id           text        PRIMARY KEY,
    target_id    text        NOT NULL REFERENCES improver_target (id) ON DELETE CASCADE,
    round_id     text        REFERENCES improver_round (id) ON DELETE SET NULL,
    parent_id    text        REFERENCES improver_version (id) ON DELETE SET NULL,
    instructions text        NOT NULL DEFAULT '',
    model        text        NOT NULL DEFAULT '',
    effort       text        NOT NULL DEFAULT '',
    reason       text        NOT NULL DEFAULT '',
    origin       text        NOT NULL CHECK (origin IN ('live', 'outside', 'improver')),
    status       text        NOT NULL CHECK (status IN ('measured', 'refused', 'proposed', 'rejected', 'approved', 'kept', 'rolled_back')),
    note         text        NOT NULL DEFAULT '', -- an admin's rejection reason, or why a proposal was refused
    verdict      jsonb,
    applied      boolean     NOT NULL DEFAULT false, -- this is what users get
    decided_by   text        REFERENCES "user" (id) ON DELETE SET NULL,
    decided_at   timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX improver_version_target ON improver_version (target_id, created_at);
ALTER TABLE improver_target ADD CONSTRAINT improver_target_current FOREIGN KEY (current_version_id)
    REFERENCES improver_version (id) ON DELETE SET NULL;

ALTER TABLE eval_run
    ADD COLUMN split      text NOT NULL DEFAULT '' CHECK (split IN ('', 'dev', 'test')),
    ADD COLUMN version_id text REFERENCES improver_version (id) ON DELETE CASCADE,
    ADD COLUMN round_id   text REFERENCES improver_round (id) ON DELETE SET NULL;
CREATE INDEX eval_run_version ON eval_run (version_id);

-- +goose Down
ALTER TABLE eval_run DROP COLUMN split, DROP COLUMN version_id, DROP COLUMN round_id;
ALTER TABLE improver_target DROP CONSTRAINT improver_target_current;
DROP TABLE improver_version;
DROP TABLE improver_round;
DROP TABLE improver_target;
