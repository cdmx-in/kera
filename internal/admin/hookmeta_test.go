package admin

import "testing"

func TestHookDescriptionAndIcon(t *testing.T) {
	e := setup(t)
	base := map[string]any{"id": "h", "url": "http://h", "scope": "global"}
	with := func(k string, v any) map[string]any {
		m := map[string]any{k: v}
		for k, v := range base {
			m[k] = v
		}
		return m
	}
	e.fails(400, "bad_icon", "POST", "/api/v1/configs/hook_servers", with("icon", "Shield Check"))
	e.fails(400, "bad_icon", "POST", "/api/v1/configs/hook_servers/test", with("icon", "<svg>"))

	var hk hookServer
	body := with("icon", " shield ")
	body["description"] = "  Masks card numbers before the model sees them. "
	e.ok("POST", "/api/v1/configs/hook_servers", body, &hk)
	if hk.Icon != "shield" || hk.Description != "Masks card numbers before the model sees them." {
		t.Fatalf("saved hook = %+v", hk)
	}
	var list []hookServer
	e.ok("GET", "/api/v1/configs/hook_servers", nil, &list)
	if len(list) != 1 || list[0].Icon != "shield" || list[0].Description != hk.Description {
		t.Fatalf("listed = %+v", list)
	}
	// a save without them clears them: the form always sends both
	e.ok("POST", "/api/v1/configs/hook_servers", base, &hk)
	if hk.Icon != "" || hk.Description != "" {
		t.Fatalf("cleared hook = %+v", hk)
	}
}
