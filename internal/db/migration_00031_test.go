package db_test

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/cdmx-in/kera/internal/testdb"
)

// 00031 adds finetune_job.error_code on top of 00030: rows that already exist get ”, the column takes a value, and Down
// then Up leaves a working table with its rows.
func TestMigration00031(t *testing.T) {
	b, err := os.ReadFile("migrations/00031_finetune_error_code.sql")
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
	str := func(q string) (v string) {
		t.Helper()
		if err := pool.QueryRow(ctx, q).Scan(&v); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		return v
	}
	// the table as 00030 made it, with a row of the version before: take the column away and put it back, as an upgrade does
	mustExec(down)
	mustExec(`INSERT INTO finetune_job (id, name, status, student, preset, locality, assistant_id, token_hash, token_expires_at)
		VALUES ('old', 'n', 'failed', 's', 'quick', 'public', 'a', 'h', now())`)
	if str(`SELECT count(*) FROM information_schema.columns WHERE table_name = 'finetune_job' AND column_name = 'error_code'`) != "0" {
		t.Fatal("the column is still there after down")
	}
	mustExec(up)
	if str(`SELECT '[' || error_code || ']' FROM finetune_job WHERE id = 'old'`) != "[]" {
		t.Fatal("an existing row did not get an empty code")
	}
	mustExec(`UPDATE finetune_job SET error_code = 'bad_artifact' WHERE id = 'old'`)
	if str(`SELECT error_code FROM finetune_job WHERE id = 'old'`) != "bad_artifact" {
		t.Fatal("the code was not stored")
	}
	if _, err := pool.Exec(ctx, `INSERT INTO finetune_job (id, name, status, student, preset, locality, assistant_id, token_hash, token_expires_at, error_code)
		VALUES ('x', 'n', 'failed', 's', 'quick', 'public', 'a', 'h', now(), NULL)`); err == nil {
		t.Fatal("a null code was accepted")
	}
	mustExec(down)
	mustExec(up)
	if str(`SELECT count(*) FROM finetune_job`) != "1" {
		t.Fatal("the row was lost")
	}
}
