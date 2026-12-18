package settings

import (
	"errors"
	"net/url"
	"strings"
)

// ReportURL checks the setting artifacts.report_url, the address the "Report" link on a page links to. It trims s and
// accepts "" (no link), a mailto: address or an https: address with a host and no sign-in details; anything else
// (javascript:, data:, http:, a relative address) is an error. The result is what to store and send to the browser.
func ReportURL(s string) (string, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", nil
	}
	if len(s) > 2000 {
		return "", errors.New("the report link is too long (2000 characters at most)")
	}
	u, err := url.Parse(s)
	if err != nil {
		return "", errors.New("the report link is not a valid address")
	}
	switch u.Scheme {
	case "https":
		if u.Host == "" || u.User != nil {
			return "", errors.New("an https report link needs a host and no user name or password, for example https://example.com/report")
		}
	case "mailto":
		if u.Opaque == "" || strings.HasPrefix(u.Opaque, "?") {
			return "", errors.New("a mailto report link needs an address, for example mailto:abuse@example.com")
		}
	default:
		return "", errors.New("the report link must start with mailto: or https:")
	}
	return s, nil
}
