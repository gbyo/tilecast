package samplereport

import (
	"testing"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

func TestDeclarationsHold(t *testing.T) {
	if err := plugin.CheckDeclarations(New()); err != nil {
		t.Fatal(err)
	}
}
