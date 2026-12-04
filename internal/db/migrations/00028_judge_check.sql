-- +goose Up
-- Admin > Evals > Check the judge: a person grades a sample of the answers one judge model graded on one set,
-- without seeing the judge's grades, and Kera compares the two. The improver never reads these tables.
CREATE TABLE judge_check (
    id          text        PRIMARY KEY,
    set_id      text        NOT NULL REFERENCES eval_set (id) ON DELETE CASCADE,
    judge_model text        NOT NULL,
    grader_id   text        NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
    pool        jsonb       NOT NULL, -- answers per stratum when drawn: {"0":n,"1":n,"2":n,"invented":n}
    created_at  timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz           -- set: grades frozen, judge's grades shown
);
CREATE INDEX judge_check_pair ON judge_check (set_id, judge_model, created_at DESC);
CREATE UNIQUE INDEX judge_check_one_open ON judge_check (grader_id, set_id, judge_model) WHERE finished_at IS NULL;

CREATE TABLE judge_check_item (
    check_id   text    NOT NULL REFERENCES judge_check (id) ON DELETE CASCADE,
    n          integer NOT NULL, -- position shown to the grader, 1..
    run_id     text    NOT NULL,
    system     text    NOT NULL,
    case_id    text    NOT NULL,
    rep        integer NOT NULL,
    -- the question as the judge was given it: the set can be edited later
    q          text    NOT NULL,
    ref        text    NOT NULL,
    answerable boolean NOT NULL,
    score      integer CHECK (score BETWEEN 0 AND 2), -- the person's grade, NULL until graded
    invented   boolean NOT NULL DEFAULT false,
    note       text    NOT NULL DEFAULT '',
    graded_at  timestamptz,
    PRIMARY KEY (check_id, n),
    -- the answer itself is not copied: deleting a run removes its items
    FOREIGN KEY (run_id, system, case_id, rep) REFERENCES eval_result (run_id, system, case_id, rep) ON DELETE CASCADE
);
CREATE INDEX judge_check_item_result ON judge_check_item (run_id, system, case_id, rep);

-- +goose Down
DROP TABLE judge_check_item;
DROP TABLE judge_check;
