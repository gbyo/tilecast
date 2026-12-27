package auth

import (
	"strings"
	"testing"
)

func TestValidateSetupCountsCharacters(t *testing.T) {
	input := SetupInput{OrganizationName: strings.Repeat("학", 120), OwnerName: "이영", Username: "owner", Password: "a long enough password"}
	if err := validateSetup(input); err != nil {
		t.Fatal(err)
	}
	// One character of three bytes is shorter than the two the message asks for.
	input.OwnerName = "이"
	if validateSetup(input) == nil {
		t.Fatal("a one-character name was accepted")
	}
}
