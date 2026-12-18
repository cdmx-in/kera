package settings

import "testing"

func TestReportURL(t *testing.T) {
	good := map[string]string{
		"":                         "",
		"   ":                      "",
		"mailto:abuse@example.com": "mailto:abuse@example.com",
		"  mailto:abuse@example.com?subject=Page%20report \n": "mailto:abuse@example.com?subject=Page%20report",
		"MAILTO:abuse@example.com":                            "MAILTO:abuse@example.com",
		"https://example.com/report":                          "https://example.com/report",
		"\thttps://example.com/report?a=1&b=2#x ":             "https://example.com/report?a=1&b=2#x",
	}
	for in, want := range good {
		if got, err := ReportURL(in); err != nil || got != want {
			t.Errorf("ReportURL(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{
		"javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)",
		"data:text/html,<script>alert(1)</script>", "vbscript:x", "file:///etc/passwd", "blob:https://example.com/x",
		"http://example.com/report", "ftp://example.com", "//example.com/report", "/report", "example.com/report", "abuse@example.com",
		"https:", "https://", "https:///report", "https:/example.com", `https:\\example.com`, "https://user:pw@example.com/",
		"https://exa mple.com", "https://example.com/a\nb", "mailto:", "mailto:?subject=x", "mailto://abuse@example.com",
		"https://example.com/" + repeat("a", 2000),
	} {
		if got, err := ReportURL(in); err == nil {
			t.Errorf("ReportURL(%q) = %q, want an error", in, got)
		}
	}
}

func repeat(s string, n int) string {
	out := ""
	for range n {
		out += s
	}
	return out
}
