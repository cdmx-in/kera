-- +goose Up
-- Opt-in sharing of a scheduled task's runs. With share_runs on, the scheduler shares each finished run as a
-- read-only snapshot (the chat share). shared_chat_id is the last run it handled, so a run the owner unshares by
-- hand is not shared again.
ALTER TABLE scheduled_task ADD COLUMN share_runs boolean NOT NULL DEFAULT false;
ALTER TABLE scheduled_task ADD COLUMN shared_chat_id text;

-- +goose Down
ALTER TABLE scheduled_task DROP COLUMN shared_chat_id;
ALTER TABLE scheduled_task DROP COLUMN share_runs;
