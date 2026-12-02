package apply

import (
	"context"
	"strings"
	"testing"
)

// A user_key server holds no credential in the file or in its row: each user
// pastes their own key in the app.
func TestUserKeyToolServer(t *testing.T) {
	const head = "tool_servers:\n  - id: notes\n    kind: openapi\n    url: http://notes\n    auth: "
	for _, auth := range []string{"{type: user_key, key: shared}", "{type: user_key, header: X-Key}", "{type: user_key, provider: p}"} {
		_, err := Parse([]byte(head+auth+"\n"), ".", lookup(nil))
		if err == nil || !strings.Contains(err.Error(), "user_key auth takes no key, header or provider") {
			t.Errorf("%s: err = %v", auth, err)
		}
	}

	f, err := Parse([]byte(head+"{type: user_key}\nintegrations:\n  - {id: notes, kind: oauthToolServer, tool_server_id: notes, key_url: https://notes.example/keys}\n"),
		".", lookup(nil))
	if err != nil {
		t.Fatal(err)
	}
	if f.Integrations[0].KeyURL != "https://notes.example/keys" {
		t.Fatalf("key_url = %q", f.Integrations[0].KeyURL)
	}
	fx := setup(t)
	mustApply(t, fx, f, Options{})
	if n := count(t, fx.db, `SELECT count(*) FROM tool_server WHERE id = 'notes' AND auth = '{"type":"user_key"}'`); n != 1 {
		t.Fatal("auth not stored as user_key alone")
	}
	if n := count(t, fx.db, `SELECT count(*) FROM config WHERE key = 'ui.integrations' AND value::text LIKE '%keyUrl%'`); n != 1 {
		t.Fatal("keyUrl not stored for the web app")
	}
	assertNoChanges(t, mustApply(t, fx, f, Options{}))
	cfg, _, err := Export(context.Background(), fx.db, fx.keys)
	if err != nil {
		t.Fatal(err)
	}
	if a := cfg.ToolServers[0].Auth; a == nil || *a != (ToolAuth{Type: "user_key"}) {
		t.Fatalf("exported auth = %+v", a)
	}
}
