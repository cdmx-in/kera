package finetune

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestTrainerTokenChecks(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	path := tp(c.ID, "/spec")
	for name, tok := range map[string]string{"none": "", "wrong": strings.Repeat("0", 64), "the hash": hashToken(c.Token), "a prefix": c.Token[:40]} {
		if code, b := g.tr("GET", path, tok, nil, nil); code != http.StatusUnauthorized {
			t.Errorf("%s token: %d %s", name, code, b)
		}
	}
	if code, _ := g.tr("GET", tp("nosuchjob", "/spec"), c.Token, nil, nil); code != http.StatusUnauthorized { // not 404: ids are not confirmed
		t.Errorf("another job: %d", code)
	}
	if code, _ := g.tr("GET", path, "", nil, map[string]string{"Authorization": "Basic " + c.Token}); code != http.StatusUnauthorized {
		t.Errorf("a basic header: %d", code)
	}
	var spec struct {
		Name    string `json:"name"`
		Student struct {
			HFID string `json:"hf_id"`
			Name string `json:"name"`
		} `json:"student"`
		Preset  Preset `json:"preset"`
		Adapter bool   `json:"adapter_only"`
		Train   int    `json:"train_examples"`
		Val     int    `json:"val_examples"`
		Chunk   int64  `json:"chunk_bytes"`
		Max     int64  `json:"max_artifact_bytes"`
	}
	code, b := g.tr("GET", path, c.Token, nil, nil)
	if code != 200 {
		t.Fatalf("%d %s", code, b)
	}
	if err := json.Unmarshal(b, &spec); err != nil {
		t.Fatal(err)
	}
	if spec.Name != "My tune" || spec.Student.HFID != "Qwen/Qwen2.5-1.5B-Instruct" || spec.Preset.ID != "quick" || spec.Adapter || spec.Train != 10 || spec.Val != 2 || spec.Chunk != 1024 || spec.Max != maxGGUF {
		t.Fatalf("%s", b)
	}
	// the first call from the trainer makes the job show as connected
	j := g.get(c.ID)
	if !j.Trainer.Connected || j.Trainer.LastSeen == nil {
		t.Fatalf("%+v", j.Trainer)
	}
	g.advance(10 * time.Minute)
	if g.get(c.ID).Trainer.Connected {
		t.Fatal("still connected after ten quiet minutes")
	}
}

// A new command kills the old token at once; the new one works.
func TestTokenRotation(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	var n struct{ Token, Command string }
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/token", "", &n)
	if len(n.Token) != 64 || n.Token == c.Token || !strings.Contains(n.Command, "KERA_TOKEN="+n.Token) || !strings.Contains(n.Command, "KERA_JOB="+c.ID) {
		t.Fatalf("%+v", n)
	}
	if code, _ := g.tr("GET", tp(c.ID, "/spec"), c.Token, nil, nil); code != http.StatusUnauthorized {
		t.Fatalf("the old token: %d", code)
	}
	if code, _ := g.tr("GET", tp(c.ID, "/spec"), n.Token, nil, nil); code != http.StatusOK {
		t.Fatalf("the new token: %d", code)
	}
	if h := g.str(`SELECT token_hash FROM finetune_job WHERE id = $1`, c.ID); h != hashToken(n.Token) {
		t.Fatal("the new hash is not stored")
	}
	// rotating also while training; not once the artifact is in
	g.sql(`UPDATE finetune_job SET status = 'training' WHERE id = $1`, c.ID)
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/token", "", nil)
	g.sql(`UPDATE finetune_job SET status = 'uploading' WHERE id = $1`, c.ID)
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/token", "", nil)
	g.sql(`UPDATE finetune_job SET status = 'registering' WHERE id = $1`, c.ID)
	if code, _ := g.do("POST", "/api/v1/finetune/jobs/"+c.ID+"/token", ""); code != http.StatusConflict {
		t.Fatalf("rotation while registering: %d", code)
	}
}

func TestTokenExpires(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	g.advance(23 * time.Hour)
	if code, _ := g.tr("GET", tp(c.ID, "/spec"), c.Token, nil, nil); code != http.StatusOK {
		t.Fatalf("after 23 hours: %d", code)
	}
	g.advance(2 * time.Hour)
	code, b := g.tr("GET", tp(c.ID, "/spec"), c.Token, nil, nil)
	if code != http.StatusUnauthorized || !strings.Contains(string(b), "token_expired") {
		t.Fatalf("after 25 hours: %d %s", code, b)
	}
	// a new command starts the 24 hours again
	var n struct{ Token string }
	g.ok("POST", "/api/v1/finetune/jobs/"+c.ID+"/token", "", &n)
	if code, _ := g.tr("GET", tp(c.ID, "/spec"), n.Token, nil, nil); code != http.StatusOK {
		t.Fatalf("%d", code)
	}
}

// 409 {"error":"cancelled"} is for a cancelled job and nothing else. A job that has moved on or ended gets 422 wrong_state on
// every trainer call (complete, asked again with the file's hash, is still told ok), so progress is never read as a cancel.
func TestOnlyACancelledJobGets409(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	calls := func(want int, code string) {
		t.Helper()
		for _, call := range []struct{ method, path string }{{"GET", "/spec"}, {"GET", "/dataset"}, {"POST", "/events"}, {"PUT", "/artifact/0"}, {"POST", "/artifact/complete"}, {"POST", "/fail"}} {
			got, b := g.tr(call.method, tp(c.ID, call.path), c.Token, []byte(`{}`), nil)
			if got != want || !strings.Contains(string(b), `"error":"`+code+`"`) {
				t.Errorf("%s %s: %d %s", call.method, call.path, got, b)
			}
		}
	}
	for _, st := range []string{"registering", "evaluating", "ready", "deployed", "failed"} {
		g.sql(`UPDATE finetune_job SET status = $2 WHERE id = $1`, c.ID, st)
		calls(http.StatusUnprocessableEntity, "wrong_state")
	}
	g.sql(`UPDATE finetune_job SET status = 'cancelled' WHERE id = $1`, c.ID)
	calls(http.StatusConflict, "cancelled")
	// complete after the upload was accepted is still ok for the same file, and a heartbeat in registering is not a cancel
	g.sql(`UPDATE finetune_job SET status = 'registering', artifact_sha256 = $2 WHERE id = $1`, c.ID, sum([]byte("f")))
	if code, _ := g.complete(c.ID, c.Token, "gguf", 1, []byte("f")); code != http.StatusOK {
		t.Fatalf("%d", code)
	}
	if code, b := g.tr("POST", tp(c.ID, "/events"), c.Token, []byte(`{"phase":"upload","message":"x"}`), nil); code != http.StatusUnprocessableEntity {
		t.Fatalf("heartbeat in registering: %d %s", code, b)
	}
}

func TestEventsAreStoredAndThrottled(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	post := func(body string) int {
		code, b := g.tr("POST", tp(c.ID, "/events"), c.Token, []byte(body), nil)
		if code != http.StatusNoContent && code != http.StatusBadRequest {
			t.Fatalf("%d %s", code, b)
		}
		return code
	}
	post(`{"phase":"prepare","message":"downloading the model","gpu":{"name":"Test GPU","vram_gb":24}}`)
	if j := g.get(c.ID); j.Status != "waiting" || j.Phase != "prepare" || j.Trainer.GPU != "Test GPU" || j.Trainer.VRAMGB != 24 || j.Message != "downloading the model" {
		t.Fatalf("%+v", j)
	}
	post(`{"phase":"train","step":1,"total_steps":40,"loss":2.5,"lr":0.0002,"eta_seconds":120}`)
	if j := g.get(c.ID); j.Status != "training" || j.Step != 1 || j.TotalSteps != 40 || j.Loss == nil || *j.Loss != 2.5 || j.ETASeconds == nil || *j.ETASeconds != 120 {
		t.Fatalf("%+v", j)
	}
	// more than two a second in one phase: ignored (and still answered 204)
	for i := 2; i < 12; i++ {
		post(`{"phase":"train","step":` + string(rune('0'+i%10)) + `,"total_steps":40,"loss":2.0}`)
	}
	g.advance(time.Second)
	post(`{"phase":"train","step":20,"total_steps":40,"loss":1.2,"lr":0.0001}`)
	post(`{"phase":"merge","message":"merging"}`) // a new phase is never dropped
	if code := post(`{"phase":"dance"}`); code != http.StatusBadRequest {
		t.Fatalf("an unknown phase: %d", code)
	}
	var out struct {
		Items []struct {
			N, Step, TotalSteps int
			Phase               string
			Loss, LR            *float64
		} `json:"items"`
		Next int `json:"next"`
	}
	g.ok("GET", "/api/v1/finetune/jobs/"+c.ID+"/events", "", &out)
	if len(out.Items) != 4 || out.Next != 4 || out.Items[0].N != 1 || out.Items[1].Phase != "train" || out.Items[2].Step != 20 || out.Items[3].Phase != "merge" || out.Items[3].Loss != nil {
		t.Fatalf("%+v", out)
	}
	g.ok("GET", "/api/v1/finetune/jobs/"+c.ID+"/events?after=3", "", &out)
	if len(out.Items) != 1 || out.Items[0].N != 4 || out.Next != 4 {
		t.Fatalf("%+v", out)
	}
	g.ok("GET", "/api/v1/finetune/jobs/"+c.ID+"/events?after=9", "", &out)
	if len(out.Items) != 0 || out.Next != 9 {
		t.Fatalf("%+v", out)
	}
}

func TestTrainerFailEndsTheJob(t *testing.T) {
	g := newRig(t)
	c := g.create(nil)
	code, b := g.tr("POST", tp(c.ID, "/fail"), c.Token, []byte(`{"error":"`+strings.Repeat("x", 800)+`"}`), nil)
	if code != http.StatusNoContent {
		t.Fatalf("%d %s", code, b)
	}
	j := g.get(c.ID)
	if j.Status != "failed" || len(j.Error) < 500 || len(j.Error) > 510 {
		t.Fatalf("%d chars: %.40s", len(j.Error), j.Error)
	}
	if code, _ := g.tr("GET", tp(c.ID, "/spec"), c.Token, nil, nil); code != http.StatusUnprocessableEntity {
		t.Fatalf("%d", code)
	}
}
