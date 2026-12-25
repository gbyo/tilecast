package media

import (
	"strings"
	"testing"
)

func TestCleanOrganizationNameCountsCharacters(t *testing.T) {
	if _, err := cleanOrganizationName(strings.Repeat("학", 120), 120); err != nil {
		t.Fatal(err)
	}
	if _, err := cleanOrganizationName(strings.Repeat("학", 121), 120); err == nil {
		t.Fatal("a 121-character name was accepted")
	}
}
