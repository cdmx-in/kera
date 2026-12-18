-- +goose Up
-- A published page: a snapshot of one html block of a chat, shown to signed-in users behind a link. It is data,
-- never served as a document (internal/artifacts). Deleting the chat or the user removes the link.
-- visibility 'public' is reserved for a later stage; nothing sets it yet.
CREATE TABLE artifact (
    id         text PRIMARY KEY,
    user_id    text        NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
    chat_id    text        NOT NULL REFERENCES chat (id) ON DELETE CASCADE,
    message_id text        NOT NULL,
    title      text        NOT NULL DEFAULT '',
    content    text        NOT NULL,
    visibility text        NOT NULL DEFAULT 'signed_in' CHECK (visibility IN ('signed_in', 'public')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
-- the owner's links, and the cascade from chat
CREATE INDEX artifact_user ON artifact (user_id);
CREATE INDEX artifact_chat ON artifact (chat_id);

-- +goose Down
DROP TABLE artifact;
