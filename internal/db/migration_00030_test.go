package db_test

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/cdmx-in/kera/internal/testdb"
)

// 00030 adds the fine-tuning tables: statuses, phases and localities are checked, only one job can be open (a ready
// job is not open), a model name belongs to one job, events and chunks go with their job, and Down then Up leaves
// working tables.
func TestMigration00030(t *testing.T) {
	b, err := os.ReadFile("migrations/00030_finetune.sql")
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
	job := func(id, status string) string {
		return `INSERT INTO finetune_job (id, name, status, student, preset, locality, assistant_id, token_hash, token_expires_at)
			VALUES ('` + id + `', 'n', '` + status + `', 's', 'quick', 'private', 'a', 'h', now())`
	}
	mustExec(job("j1", "failed"))
	mustExec(job("j2", "ready"))
	mustExec(job("j3", "deployed"))
	mustExec(job("j4", "evaluating"))
	for _, st := range []string{"waiting", "training", "uploading", "registering", "evaluating"} {
		fails(job("x"+st, st)) // one open job at a time
	}
	fails(job("j5", "paused"))
	fails(`INSERT INTO finetune_job (id, name, student, preset, locality, assistant_id, token_hash, token_expires_at) VALUES ('j6', 'n', 's', 'quick', 'secret', 'a', 'h', now())`)
	fails(`INSERT INTO finetune_job (id, name, student, preset, location, locality, assistant_id, token_hash, token_expires_at) VALUES ('j6', 'n', 's', 'quick', 'host', 'public', 'a', 'h', now())`)
	fails(`UPDATE finetune_job SET phase = 'dance' WHERE id = 'j1'`)
	fails(`UPDATE finetune_job SET artifact_kind = 'zip' WHERE id = 'j1'`)
	fails(`UPDATE finetune_job SET verdict = 'great' WHERE id = 'j1'`)
	mustExec(`UPDATE finetune_job SET phase = 'merge', verdict = 'cant_tell', model_name = 'kera-x-1' WHERE id = 'j1'`)
	fails(`UPDATE finetune_job SET model_name = 'kera-x-1' WHERE id = 'j2'`)
	mustExec(`UPDATE finetune_job SET model_name = '' WHERE id IN ('j2', 'j3')`) // unnamed jobs do not clash

	mustExec(`INSERT INTO finetune_event (job_id, n) VALUES ('j4', 1)`)
	fails(`INSERT INTO finetune_event (job_id, n) VALUES ('j4', 1)`)
	mustExec(`INSERT INTO finetune_chunk (job_id, idx, size, sha256) VALUES ('j4', 0, 10, 'x')`)
	fails(`INSERT INTO finetune_chunk (job_id, idx, size, sha256) VALUES ('j4', 0, 10, 'x')`) // one row per chunk
	fails(`INSERT INTO finetune_chunk (job_id, idx, size, sha256) VALUES ('j4', -1, 10, 'x')`)
	mustExec(`UPDATE finetune_job SET status = 'failed' WHERE id = 'j4'`)
	mustExec(`DELETE FROM finetune_job WHERE id = 'j4'`)
	var n int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM finetune_event) + (SELECT count(*) FROM finetune_chunk)`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("events and chunks after their job went: %d %v", n, err)
	}

	mustExec(down)
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.tables WHERE table_name LIKE 'finetune_%'`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("finetune tables are still there after down: %d %v", n, err)
	}
	mustExec(up)
	mustExec(job("j1", "waiting"))
}
