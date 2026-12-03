package setupcode

import (
	"regexp"
	"strings"
	"testing"
	"time"
)

func TestIssue(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	seen := map[string]bool{}
	for i := 0; i < 200; i++ {
		code, data, err := Issue(now)
		if err != nil {
			t.Fatal(err)
		}
		if !regexp.MustCompile(`^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$`).MatchString(code) {
			t.Fatalf("code %q has the wrong shape", code)
		}
		if seen[code] {
			t.Fatalf("code %q repeated", code)
		}
		seen[code] = true
		if strings.Contains(string(data), code) || strings.Contains(string(data), strings.ReplaceAll(code, "-", "")) {
			t.Fatal("the document must not contain the code")
		}
		document, err := Parse(data)
		if err != nil {
			t.Fatal(err)
		}
		if document.SHA256 != Hash(code) || !document.ExpiresAt.Equal(now.Add(TTL)) {
			t.Fatalf("document = %+v", document)
		}
	}
}

// The Server tests the same vector in apps/server/internal/auth.
func TestHashMatchesServerVector(t *testing.T) {
	if got := Hash("abcd-efgh-jkmn"); got != "1973df908eadd5c6a869f2f630b20f7bdd57004bc5067e1acda60e2eb3ce2b27" {
		t.Fatalf("hash = %s", got)
	}
}

func TestParseRefusesBadDocuments(t *testing.T) {
	for _, document := range []string{
		`{}`,
		`{"version":1,"sha256":"00","issuedAt":"2026-12-01T00:00:00Z","expiresAt":"2026-12-02T00:00:00Z"}`,
		`{"version":1,"sha256":"` + strings.Repeat("0", 64) + `","issuedAt":"2026-12-01T00:00:00Z","expiresAt":"2026-12-01T00:00:00Z"}`,
		`{"version":1,"sha256":"` + strings.Repeat("0", 64) + `","issuedAt":"2026-12-01T00:00:00Z","expiresAt":"2026-12-02T00:00:00Z","code":"X"}`,
	} {
		if _, err := Parse([]byte(document)); err == nil {
			t.Errorf("accepted %s", document)
		}
	}
}
