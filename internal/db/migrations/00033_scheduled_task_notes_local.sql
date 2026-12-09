-- +goose Up
-- Where a scheduled task's notes were written. A run on a local model may read mail, documents and other data that
-- must not reach a hosted provider, and its notes can repeat it, so a hosted run is only given notes a hosted run
-- wrote. true = a local run wrote them (or nobody knows: existing rows, hand edits), so the safe reading is the default.
ALTER TABLE scheduled_task ADD COLUMN notes_local boolean NOT NULL DEFAULT true;

-- +goose Down
ALTER TABLE scheduled_task DROP COLUMN notes_local;
