-- +goose Up
-- The hours an hourly scheduled task may start in: minutes after local midnight in the task's zone, from window_start
-- up to but not including window_end; an end before the start crosses midnight. Equal values = no window.
ALTER TABLE scheduled_task ADD COLUMN window_start integer NOT NULL DEFAULT 0 CHECK (window_start BETWEEN 0 AND 1439);
ALTER TABLE scheduled_task ADD COLUMN window_end integer NOT NULL DEFAULT 0 CHECK (window_end BETWEEN 0 AND 1439);

-- +goose Down
ALTER TABLE scheduled_task DROP COLUMN window_end;
ALTER TABLE scheduled_task DROP COLUMN window_start;
