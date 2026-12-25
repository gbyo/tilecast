package playlists

import (
	"strings"
	"testing"
)

func TestValidateDetailsCountsCharacters(t *testing.T) {
	if err := validateDetails(strings.Repeat("학", 180), strings.Repeat("й", 2000)); err != nil {
		t.Fatal(err)
	}
	if validateDetails(strings.Repeat("학", 181), "") == nil || validateDetails("", "") == nil || validateDetails("Lobby", strings.Repeat("й", 2001)) == nil {
		t.Fatal("a name or description outside its limit was accepted")
	}
}
