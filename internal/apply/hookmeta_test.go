package apply

import (
	"context"
	"strings"
	"testing"
)

// A hook server's description and icon go to its row and come back in the export.
func TestHookDescriptionAndIcon(t *testing.T) {
	const head = "hook_servers:\n  - id: mask\n    url: http://mask\n    description: Masks card numbers\n    icon: "
	for _, icon := range []string{"Shield", "shield check", "-x", "a_b"} {
		_, err := Parse([]byte(head+`"`+icon+`"`+"\n"), ".", lookup(nil))
		if err == nil || !strings.Contains(err.Error(), "hook_servers[mask].icon") {
			t.Errorf("icon %q: err = %v", icon, err)
		}
	}
	f, err := Parse([]byte(head+"shield-check\n"), ".", lookup(nil))
	if err != nil {
		t.Fatal(err)
	}
	fx := setup(t)
	mustApply(t, fx, f, Options{})
	if n := count(t, fx.db, `SELECT count(*) FROM hook_server WHERE id = 'mask' AND description = 'Masks card numbers' AND icon = 'shield-check'`); n != 1 {
		t.Fatal("description and icon not stored")
	}
	assertNoChanges(t, mustApply(t, fx, f, Options{}))
	cfg, _, err := Export(context.Background(), fx.db, fx.keys)
	if err != nil {
		t.Fatal(err)
	}
	if h := cfg.HookServers[0]; h.Description != "Masks card numbers" || h.Icon != "shield-check" {
		t.Fatalf("exported hook = %+v", h)
	}
}
