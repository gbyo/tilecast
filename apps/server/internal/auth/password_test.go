package auth

import (
	"strings"
	"testing"
)

func TestPasswordRoundTrip(t *testing.T) {
	hash, err := HashPassword("a strong example password")
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}
	if !VerifyPassword(hash, "a strong example password") {
		t.Fatal("expected password to verify")
	}
	if VerifyPassword(hash, "a different password") {
		t.Fatal("expected different password to fail")
	}
}

func TestPasswordMinimumLength(t *testing.T) {
	if _, err := HashPassword("too-short"); err == nil {
		t.Fatal("expected a short password to fail")
	}
}

func TestValidatePasswordUsesUTF8Bytes(t *testing.T) {
	for _, password := range []string{strings.Repeat("a", 12), strings.Repeat("é", 6), strings.Repeat("é", 512)} {
		if err := ValidatePassword(password); err != nil {
			t.Errorf("valid byte length %d: %v", len(password), err)
		}
	}
	for _, password := range []string{strings.Repeat("a", 11), strings.Repeat("é", 513)} {
		if err := ValidatePassword(password); err == nil || !strings.Contains(err.Error(), "bytes") {
			t.Errorf("invalid byte length %d: %v", len(password), err)
		}
	}
}

func TestValidatePasswordRejectsBlankPasswords(t *testing.T) {
	for _, tc := range []struct {
		name     string
		password string
		valid    bool
	}{
		{"passphrase", "correct horse battery staple", true},
		{"spaces inside and around", "  a passphrase  ", true},
		{"too short", "short", false},
		{"too long", strings.Repeat("a", 1025), false},
		{"only spaces", strings.Repeat(" ", 12), false},
		{"only tabs and newlines", strings.Repeat("\t\n", 6), false},
		{"only non-breaking spaces", strings.Repeat("\u00a0", 6), false},
	} {
		if err := ValidatePassword(tc.password); (err == nil) != tc.valid {
			t.Errorf("%s: err = %v, want valid = %t", tc.name, err, tc.valid)
		}
	}
}

func TestMalformedPasswordHash(t *testing.T) {
	if VerifyPassword("not-a-password-hash", "anything") {
		t.Fatal("malformed hash must not verify")
	}
}
