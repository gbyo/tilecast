package media

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
)

// An editable copy of a legacy managed Widget is an ordinary Widget that
// binds the same Data Source, and only once a feed owns that data
// (docs/packages.md#legacy-managed-presentations).
func TestEditableCopyOfAnAdoptedManagedWidget(t *testing.T) {
	ctx, service, user, scores, _ := nestedValidationService(t)
	service.SetContentDefinitions(contentdefs.MustLoad())
	if _, err := service.db.Exec(ctx, `TRUNCATE external_package_managed_presentations,playlists CASCADE`); err != nil {
		t.Fatal(err)
	}
	raw := json.RawMessage(`{"dataSourceId":"` + scores + `","columns":[{"field":"label","label":"","align":"auto"}]}`)
	legacy, err := service.CreateWidget(ctx, user, WidgetInput{Provider: "table", Name: "Fleet board", Configuration: raw})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.db.Exec(ctx, `UPDATE assets SET system_managed=TRUE WHERE id=$1`, legacy.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.EditableCopyOfManagedWidget(ctx, legacy.ID, user); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a Widget no package manages = %v", err)
	}
	if _, err := service.db.Exec(ctx, `INSERT INTO playlists(id,organization_id,name,description,system_managed)
		SELECT gen_random_uuid(),id,'Fleet Monitor','',TRUE FROM organization_settings`); err != nil {
		t.Fatal(err)
	}
	if _, err := service.db.Exec(ctx, `INSERT INTO external_package_managed_presentations(organization_id,package_id,data_source_id,widget_id,playlist_id)
		SELECT id,'acme.fleet-monitor',$1,$2,(SELECT id FROM playlists LIMIT 1) FROM organization_settings`, scores, legacy.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.EditableCopyOfManagedWidget(ctx, legacy.ID, user); !errors.Is(err, ErrManagedNotAdopted) {
		t.Fatalf("a Widget whose package still writes the data = %v", err)
	}
	if _, err := service.db.Exec(ctx, `UPDATE external_package_managed_presentations SET adopted_at=now(),adopted_feed_id='screens'`); err != nil {
		t.Fatal(err)
	}
	copied, err := service.EditableCopyOfManagedWidget(ctx, legacy.ID, user)
	if err != nil {
		t.Fatal(err)
	}
	if copied.ID == legacy.ID || copied.Name != "Fleet board copy" || copied.Widget == nil || copied.Widget.Provider != "table" {
		t.Fatalf("copy = %+v", copied)
	}
	if got := widgetConfiguration(t, service, copied.ID.String())["dataSourceId"]; got != scores {
		t.Fatalf("the copy binds %v, want %s", got, scores)
	}
	var copyManaged, legacyManaged bool
	if err := service.db.QueryRow(ctx, `SELECT (SELECT system_managed FROM assets WHERE id=$1),(SELECT system_managed FROM assets WHERE id=$2)`,
		copied.ID, legacy.ID).Scan(&copyManaged, &legacyManaged); err != nil || copyManaged || !legacyManaged {
		t.Fatalf("copy managed=%v legacy managed=%v, %v", copyManaged, legacyManaged, err)
	}
}
