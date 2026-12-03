-- +goose Up
-- A task-only tool server joins every task (Cowork) of the people it is granted
-- to and no chat: it is left out of the chat Tools picker and a chat's tool_ids
-- cannot add it. For tools that act on their own, such as sending mail.
ALTER TABLE tool_server ADD COLUMN task_only boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE tool_server DROP COLUMN task_only;
