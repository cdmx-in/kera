package db_test

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/cdmx-in/kera/internal/testdb"
)

// 00034 adds the artifact table: a link needs its user and chat, visibility is checked and defaults to signed_in,
// deleting the chat or the user removes the link, and Down then Up leaves a working table.
func TestMigration00034(t *testing.T) {
	b, err := os.ReadFile("migrations/00034_artifact.sql")
	if err != nil {
		t.Fatal(err)
	}
	up, down, _ := strings.Cut(strings.SplitN(string(b), "-- +goose Up", 2)[1], "-- +goose Down")
	pool := testdb.New(t)
	ctx := context.Background()
	mustExec := func(q string) {
		t.Helper()
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	fails := func(q string) {
		t.Helper()
		if _, err := pool.Exec(ctx, q); err == nil {
			t.Errorf("accepted: %s", q)
		}
	}
	count := func() (n int) {
		t.Helper()
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM artifact`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	mustExec(`INSERT INTO "user" (id, email) VALUES ('u1', 'a@x'), ('u2', 'b@x')`)
	mustExec(`INSERT INTO chat (id, user_id) VALUES ('c1', 'u1'), ('c2', 'u2')`)
	mustExec(`INSERT INTO artifact (id, user_id, chat_id, message_id, content) VALUES ('a1', 'u1', 'c1', 'm', '<p>x</p>')`)
	var vis string
	if err := pool.QueryRow(ctx, `SELECT visibility FROM artifact WHERE id = 'a1'`).Scan(&vis); err != nil || vis != "signed_in" {
		t.Fatalf("default visibility %q %v", vis, err)
	}
	mustExec(`INSERT INTO artifact (id, user_id, chat_id, message_id, content, visibility) VALUES ('a2', 'u1', 'c1', 'm', 'x', 'public')`)
	fails(`INSERT INTO artifact (id, user_id, chat_id, message_id, content, visibility) VALUES ('a3', 'u1', 'c1', 'm', 'x', 'everyone')`)
	fails(`INSERT INTO artifact (id, user_id, chat_id, message_id, content) VALUES ('a4', 'nobody', 'c1', 'm', 'x')`)
	fails(`INSERT INTO artifact (id, user_id, chat_id, message_id, content) VALUES ('a5', 'u1', 'nochat', 'm', 'x')`)
	fails(`INSERT INTO artifact (id, user_id, chat_id, message_id) VALUES ('a6', 'u1', 'c1', 'm')`) // content is required
	mustExec(`INSERT INTO artifact (id, user_id, chat_id, message_id, content) VALUES ('a7', 'u2', 'c2', 'm', 'x')`)

	mustExec(`DELETE FROM chat WHERE id = 'c1'`)
	if n := count(); n != 1 {
		t.Fatalf("%d links after the chat went, want 1", n)
	}
	mustExec(`DELETE FROM "user" WHERE id = 'u2'`)
	if n := count(); n != 0 {
		t.Fatalf("%d links after the user went, want 0", n)
	}

	mustExec(down)
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.tables WHERE table_name = 'artifact'`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("artifact is still there after down: %d %v", n, err)
	}
	mustExec(up)
	mustExec(`INSERT INTO chat (id, user_id) VALUES ('c9', 'u1')`)
	mustExec(`INSERT INTO artifact (id, user_id, chat_id, message_id, content) VALUES ('a9', 'u1', 'c9', 'm', 'x')`)
}
