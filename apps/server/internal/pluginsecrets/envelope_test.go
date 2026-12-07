package pluginsecrets

import (
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestSecretRefAcceptsTheLongestPackageID(t *testing.T) {
	ref := SecretRef{PluginID: "a." + strings.Repeat("b", 126), OwnerType: OwnerOrganization, OwnerID: uuid.New(), Key: "token"}
	if len(ref.PluginID) != 128 {
		t.Fatalf("test ID has %d characters", len(ref.PluginID))
	}
	if err := ref.validate(); err != nil {
		t.Fatalf("a 128-character package ID is refused: %v", err)
	}
	ref.PluginID += "c"
	if err := ref.validate(); err == nil {
		t.Fatal("a 129-character ID is accepted")
	}
}
