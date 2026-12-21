-- +goose Up
-- What a hook server does, in a sentence, and the icon name its card shows (the same names tool server display icons
-- use; empty shows the default hook icon).
ALTER TABLE hook_server ADD COLUMN description text NOT NULL DEFAULT '';
ALTER TABLE hook_server ADD COLUMN icon text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE hook_server DROP COLUMN icon;
ALTER TABLE hook_server DROP COLUMN description;
