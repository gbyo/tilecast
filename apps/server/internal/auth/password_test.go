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

func TestValidatePasswordLengthUsesUTF8Bytes(t *testing.T) {
	for _, password := range []string{strings.Repeat("a", 12), strings.Repeat("é", 6), strings.Repeat("é", 512)} {
		if err := ValidatePasswordLength(password); err != nil {
			t.Errorf("valid byte length %d: %v", len(password), err)
		}
	}
	for _, password := range []string{strings.Repeat("a", 11), strings.Repeat("é", 513)} {
		if err := ValidatePasswordLength(password); err == nil || !strings.Contains(err.Error(), "bytes") {
			t.Errorf("invalid byte length %d: %v", len(password), err)
		}
	}
}

func TestMalformedPasswordHash(t *testing.T) {
	if VerifyPassword("not-a-password-hash", "anything") {
		t.Fatal("malformed hash must not verify")
	}
}
