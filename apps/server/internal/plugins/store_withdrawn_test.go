package plugins

import (
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/extensions/catalog"
)

// A listing whose releases were all taken down is not offered, and stays
// listed only where it is installed, so it can still be managed.
func TestWithdrawnListingStaysOnlyWhereInstalled(t *testing.T) {
	listings := []catalog.Listing{{PackageID: "acme.board", Version: "1.0.0", Withdrawn: true}}
	if items := appendMarketplaceItems(nil, map[string]string{}, listings); len(items) != 0 {
		t.Fatalf("items = %+v", items)
	}
	items := appendMarketplaceItems(nil, map[string]string{"acme.board": "2.0.0"}, listings)
	if len(items) != 1 {
		t.Fatalf("items = %+v", items)
	}
	if entry := items[0].Marketplace; entry.Version != "2.0.0" || entry.UpdateAvailable || !entry.Installed {
		t.Fatalf("entry = %+v", entry)
	}
}
