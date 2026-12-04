package db_test

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/cdmx-in/kera/internal/testdb"
)

// 00029 adds the distillation tables: statuses and localities are checked, only one job can be open (a draft is
// not open), examples go with their job, and Down then Up leaves working tables.
func TestMigration00029(t *testing.T) {
	b, err := os.ReadFile("migrations/00029_distill.sql")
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
		return `INSERT INTO distill_job (id, name, status, source, locality, settings) VALUES ('` + id + `', 'n', '` + status + `', 'paste', 'private', '{}')`
	}
	mustExec(job("j1", "draft"))
	mustExec(job("j2", "draft"))
	mustExec(job("j3", "failed"))
	mustExec(job("j4", "review"))
	fails(job("j5", "running")) // one open job at a time
	fails(job("j6", "queued"))
	mustExec(job("j7", "done")) // finished jobs do not count
	fails(job("j8", "paused"))
	fails(`INSERT INTO distill_job (id, name, source, locality, settings) VALUES ('j9', 'n', 'chats', 'private', '{}')`)
	fails(`INSERT INTO distill_job (id, name, source, locality, settings) VALUES ('j9', 'n', 'paste', 'secret', '{}')`)

	mustExec(`INSERT INTO distill_example (id, job_id, position, question, flags) VALUES ('e1', 'j4', 0, 'q', '{near_test}')`)
	fails(`INSERT INTO distill_example (id, job_id, position, question) VALUES ('e2', 'j4', 0, 'again')`) // one row per position
	fails(`INSERT INTO distill_example (id, job_id, position, question, judge_score) VALUES ('e2', 'j4', 1, 'q', 3)`)
	fails(`INSERT INTO distill_example (id, job_id, position, question, status) VALUES ('e2', 'j4', 1, 'q', 'maybe')`)
	fails(`INSERT INTO distill_example (id, job_id, position, question, split) VALUES ('e2', 'j4', 1, 'q', 'test')`)
	mustExec(`DELETE FROM distill_job WHERE id = 'j4'`)
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM distill_example`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("examples after their job went: %d %v", n, err)
	}

	mustExec(down)
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.tables WHERE table_name LIKE 'distill_%'`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("distill tables are still there after down: %d %v", n, err)
	}
	mustExec(up)
	mustExec(job("j1", "queued"))
}
