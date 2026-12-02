-- +goose Up
-- Step graphs and loops (docs/pipelines.md, "Loops and step graphs"). A script step that runs again gets one row per
-- pass; start_order numbers a run's script steps in the order they started (seq is the order the rows were made, and
-- declared steps are made up front); edges is which step the script declared may follow which, [[from, to], ...].
-- An older binary keeps working on this schema: every column has a default and nothing it inserts conflicts with the
-- wider unique key (it writes pass 1 only).
ALTER TABLE pipeline_step
    ADD COLUMN pass integer NOT NULL DEFAULT 1 CHECK (pass > 0),
    ADD COLUMN start_order integer,
    DROP CONSTRAINT pipeline_step_run_id_kera_key_key,
    ADD CONSTRAINT pipeline_step_run_id_kera_key_pass_key UNIQUE (run_id, kera, key, pass);
ALTER TABLE pipeline_run ADD COLUMN edges jsonb NOT NULL DEFAULT '[]';

-- +goose Down
-- Later passes go: the narrower key allows one row per step name.
DELETE FROM pipeline_step WHERE pass > 1;
ALTER TABLE pipeline_step
    DROP CONSTRAINT pipeline_step_run_id_kera_key_pass_key,
    ADD CONSTRAINT pipeline_step_run_id_kera_key_key UNIQUE (run_id, kera, key),
    DROP COLUMN pass,
    DROP COLUMN start_order;
ALTER TABLE pipeline_run DROP COLUMN edges;
