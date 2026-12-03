package plugin

import (
	"encoding/json"
	"os"
	"testing"
)

// The same fixture runs in the TypeScript SDK (test/webhooks.test.ts), so
// the two validators cannot drift.
func TestFetchBackPatternsMatchTheSharedFixture(t *testing.T) {
	data, err := os.ReadFile("../../testdata/fetch-back-patterns.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Accept []string `json:"accept"`
		Refuse []string `json:"refuse"`
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	for _, pattern := range fixture.Accept {
		if err := validFetchBackPattern(pattern); err != nil {
			t.Errorf("%s is refused: %v", pattern, err)
		}
	}
	for _, pattern := range fixture.Refuse {
		if err := validFetchBackPattern(pattern); err == nil {
			t.Errorf("%s is accepted", pattern)
		}
	}
}
