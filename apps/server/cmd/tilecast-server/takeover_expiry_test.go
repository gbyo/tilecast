package main

import (
	"os"
	"strings"
	"testing"
)

// A Takeover ends through takeovers.Service.ExpireDue, which also emits
// takeover.ended@1. Raw SQL in the maintenance loop would end it silently.
func TestMaintenanceNeverExpiresTakeoversWithRawSQL(t *testing.T) {
	source, err := os.ReadFile("main.go")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(source), "UPDATE takeovers SET status='expired'") {
		t.Fatal("main.go expires Takeovers with raw SQL; call takeoverService.ExpireDue")
	}
	if !strings.Contains(string(source), "takeoverService.ExpireDue(") {
		t.Fatal("the maintenance loop does not expire Takeovers through the service")
	}
}
