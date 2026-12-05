package kvstore

import (
	"errors"
	"strings"
	"testing"
)

func TestBounds(t *testing.T) {
	if CheckKey(strings.Repeat("k", MaxKeyBytes)) != nil || !errors.Is(CheckKey(strings.Repeat("k", MaxKeyBytes+1)), ErrInvalidKey) ||
		!errors.Is(CheckKey(""), ErrInvalidKey) {
		t.Fatal("key bounds")
	}
	if CheckEntry("k", make([]byte, MaxValueBytes)) != nil || !errors.Is(CheckEntry("k", make([]byte, MaxValueBytes+1)), ErrValueTooLarge) {
		t.Fatal("value bounds")
	}
	if CheckQuota(MaxNamespaceBytes-10, 10) != nil || !errors.Is(CheckQuota(MaxNamespaceBytes-10, 11), ErrQuotaExceeded) {
		t.Fatal("quota")
	}
}

func TestCompareRule(t *testing.T) {
	value := []byte("v")
	other := []byte("w")
	if !Matches(false, nil, nil) || Matches(true, value, nil) {
		t.Fatal("a nil expected value matches only an absent key")
	}
	if !Matches(true, value, &value) || Matches(true, value, &other) || Matches(false, nil, &value) {
		t.Fatal("an expected value matches only the same bytes")
	}
	large := make([]byte, MaxValueBytes+1)
	if CheckExpected(nil) != nil || !errors.Is(CheckExpected(&large), ErrValueTooLarge) {
		t.Fatal("expected value bound")
	}
}
