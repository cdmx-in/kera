package improver

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A person's grades from "Check the judge" must never reach the improver or any model. The improver reads answers
// through evals.Rows and run summaries only, and evals exports nothing about checks; this keeps it from reading the
// tables itself.
func TestImproverDoesNotReadHumanGrades(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil || len(files) == 0 {
		t.Fatal("no files", err)
	}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(b), "judge_check") {
			t.Errorf("%s names the judge check tables", f)
		}
	}
}
