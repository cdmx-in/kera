-- +goose Up
-- Why a fine-tune failed, when the upload itself was bad ('bad_artifact': a trainer that asks how its upload went is told so,
-- with the job's message, every time it asks).
ALTER TABLE finetune_job ADD COLUMN error_code text NOT NULL DEFAULT ''; -- '' or 'bad_artifact'

-- +goose Down
ALTER TABLE finetune_job DROP COLUMN error_code;
