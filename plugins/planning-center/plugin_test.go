package planningcenter_test

import (
	"strings"
	"testing"

	planningcenter "github.com/tilecast/tilecast/plugins/planning-center"
)

func TestManifestReadsOnly(t *testing.T) {
	manifest := planningcenter.New().Manifest()
	if err := manifest.Validate(); err != nil {
		t.Fatal(err)
	}
	connection, ok := manifest.ConnectionByID("planning_center")
	if !ok || strings.Join(connection.OAuth.Scopes, " ") != "calendar services" {
		t.Fatalf("connection = %+v", connection)
	}
}
