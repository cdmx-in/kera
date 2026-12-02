package db_test

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/cdmx-in/kera/internal/testdb"
)

// 00024 lets a step name have one row per pass. The SQL of the binary before it (no pass, no start_order, no edges)
// must keep working on the new schema, since a rollback keeps migrations; Down keeps the first passes and Up works again.
func TestMigration00024(t *testing.T) {
	b, err := os.ReadFile("migrations/00024_pipeline_step_pass.sql")
	if err != nil {
		t.Fatal(err)
	}
	up, down, _ := strings.Cut(strings.SplitN(string(b), "-- +goose Up", 2)[1], "-- +goose Down")
	pool := testdb.New(t)
	ctx := context.Background()
	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	mustExec(`INSERT INTO "user" (id, email) VALUES ('u', 'u@example.com')`)
	mustExec(`INSERT INTO pipeline (id, name, user_id) VALUES ('p', 'p', 'u')`)
	// the previous binary's writes
	var run int64
	if err := pool.QueryRow(ctx, `INSERT INTO pipeline_run (pipeline_id, trigger, dry_run, started_at, active_at, source, queued, script_version)
		VALUES ('p', 'script', false, now(), now(), '{}'::jsonb, false, NULL) RETURNING id`).Scan(&run); err != nil {
		t.Fatal(err)
	}
	mustExec(`INSERT INTO pipeline_step (run_id, seq, kera, key, name) VALUES ($1, 1, false, 'a', 'a')`, run)
	mustExec(`INSERT INTO pipeline_step (run_id, seq, kera, key, name, pass) VALUES ($1, 2, false, 'a', 'a', 2)`, run)
	if _, err := pool.Exec(ctx, `INSERT INTO pipeline_step (run_id, seq, kera, key, name, pass) VALUES ($1, 3, false, 'a', 'a', 2)`, run); err == nil {
		t.Fatal("a pass was stored twice")
	}
	if _, err := pool.Exec(ctx, `INSERT INTO pipeline_step (run_id, seq, kera, key, name, pass) VALUES ($1, 4, false, 'b', 'b', 0)`, run); err == nil {
		t.Fatal("pass 0 was accepted")
	}
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM pipeline_step WHERE run_id = $1 AND NOT kera AND key = ANY($2)`, run, []string{"a"}).Scan(&n); err != nil || n != 2 {
		t.Fatalf("the old step lookup: %d %v", n, err)
	}
	var edges string
	if err := pool.QueryRow(ctx, `SELECT edges::text FROM pipeline_run WHERE id = $1`, run).Scan(&edges); err != nil || edges != "[]" {
		t.Fatalf("edges default %q %v", edges, err)
	}
	mustExec(down)
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM pipeline_step WHERE run_id = $1`, run).Scan(&n); err != nil || n != 1 {
		t.Fatalf("after down %d steps %v", n, err)
	}
	mustExec(up)
}
