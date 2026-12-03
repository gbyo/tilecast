package auth

import (
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func setupCodeDocument(code string, expires time.Time) []byte {
	hash := HashSetupCode(code)
	return []byte(fmt.Sprintf(`{"version":1,"sha256":%q,"issuedAt":%q,"expiresAt":%q}`,
		hex.EncodeToString(hash[:]), expires.Add(-time.Hour).Format(time.RFC3339), expires.Format(time.RFC3339)))
}

func TestSetupCodeCheck(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	code, err := ParseSetupCode(setupCodeDocument("ABCD-EFGH-JKMN", now.Add(time.Hour)))
	if err != nil {
		t.Fatal(err)
	}
	for _, typed := range []string{"ABCD-EFGH-JKMN", "abcd efgh jkmn", "abcdefghjkmn"} {
		if err := code.Check(typed, now); err != nil {
			t.Errorf("%q: %v", typed, err)
		}
	}
	if err := code.Check("", now); !errors.Is(err, ErrSetupCodeRequired) {
		t.Errorf("empty: %v", err)
	}
	if err := code.Check("ABCD-EFGH-JKMP", now); !errors.Is(err, ErrSetupCodeInvalid) {
		t.Errorf("wrong: %v", err)
	}
	if err := code.Check("ABCD-EFGH-JKMN", now.Add(time.Hour)); !errors.Is(err, ErrSetupCodeExpired) {
		t.Errorf("expired: %v", err)
	}
}

func TestSetupCodeLockout(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	code, err := ParseSetupCode(setupCodeDocument("ABCD-EFGH-JKMN", now.Add(time.Hour)))
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < setupCodeMaxFailures; i++ {
		if err := code.Check(fmt.Sprintf("WRONG-%d", i), now); !errors.Is(err, ErrSetupCodeInvalid) {
			t.Fatalf("attempt %d: %v", i, err)
		}
	}
	// The correct code is refused too while setup is locked, so a guesser
	// learns nothing from the lockout.
	if err := code.Check("ABCD-EFGH-JKMN", now.Add(time.Minute)); !errors.Is(err, ErrSetupCodeLocked) {
		t.Fatalf("locked: %v", err)
	}
	if err := code.Check("ABCD-EFGH-JKMN", now.Add(setupCodeWindow+time.Second)); err != nil {
		t.Fatalf("after the window: %v", err)
	}
}

func TestParseSetupCodeRefusesMalformedFiles(t *testing.T) {
	valid := string(setupCodeDocument("ABCD", time.Now().Add(time.Hour)))
	for name, document := range map[string]string{
		"not json":   "ABCD-EFGH",
		"version":    strings.Replace(valid, `"version":1`, `"version":2`, 1),
		"short hash": strings.Replace(valid, `"sha256":"`, `"sha256":"00`, 1),
		"no expiry":  `{"version":1,"sha256":"` + strings.Repeat("0", 64) + `"}`,
		"plaintext":  strings.Replace(valid, `"version":1`, `"version":1,"code":"ABCD"`, 1),
	} {
		if _, err := ParseSetupCode([]byte(document)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := LoadSetupCode(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Error("a missing file must not open setup")
	}
	path := filepath.Join(t.TempDir(), "setup_code")
	if err := os.WriteFile(path, []byte(valid), 0o400); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadSetupCode(path); err != nil {
		t.Fatal(err)
	}
}

// The Supervisor computes the same hash. This vector is the contract
// between the two programs.
func TestSetupCodeHashVector(t *testing.T) {
	hash := HashSetupCode("abcd-efgh-jkmn")
	if got := hex.EncodeToString(hash[:]); got != "1973df908eadd5c6a869f2f630b20f7bdd57004bc5067e1acda60e2eb3ce2b27" {
		t.Fatalf("hash = %s", got)
	}
}
