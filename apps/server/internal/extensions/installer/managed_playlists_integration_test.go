package installer

import (
	"context"
	"testing"

	"github.com/google/uuid"
)

// The assignment picker lists a package's managed playlist only while the
// package is installed and after its first job created the playlist.
func TestManagedPlaylistsFollowThePackageLifecycle(t *testing.T) {
	f := newInstallerFixture(t, WithUnsignedDevelopmentAllowed())
	ctx := context.Background()
	list := func() []ManagedPlaylist {
		t.Helper()
		items, err := f.service.ManagedPlaylists(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return items
	}
	if got := list(); len(got) != 0 {
		t.Fatalf("empty installation lists %+v", got)
	}

	if _, err := f.service.Activate(ctx, testActivation("2.4.1", testDigestV1)); err != nil {
		t.Fatal(err)
	}
	// Installed, but the first job has not created the playlist yet.
	if got := list(); len(got) != 0 {
		t.Fatalf("a package without a managed presentation lists %+v", got)
	}

	managedPresentation := func(packageID string) uuid.UUID {
		t.Helper()
		playlist := uuid.New()
		if _, err := f.pool.Exec(ctx, `INSERT INTO playlists(id,organization_id,name,description,system_managed)
			VALUES($1,(SELECT id FROM organization_settings WHERE singleton),'Scores','',TRUE)`, playlist); err != nil {
			t.Fatal(err)
		}
		if _, err := f.pool.Exec(ctx, `INSERT INTO external_package_managed_presentations(organization_id,package_id,data_source_id,widget_id,playlist_id)
			VALUES((SELECT id FROM organization_settings WHERE singleton),$1,$2,$3,$4)`, packageID, uuid.New(), uuid.New(), playlist); err != nil {
			t.Fatal(err)
		}
		return playlist
	}
	playlist := managedPresentation("acme.athletics")
	// A row that names a package this installation does not have, as a
	// restore from a newer release can leave, is not assignable.
	managedPresentation("acme.unknown")

	got := list()
	if len(got) == 1 {
		// The Widget ID is the random one managedPresentation stored.
		got[0].WidgetID = uuid.Nil
	}
	want := ManagedPlaylist{PlaylistID: playlist, Name: "Scores", PackageID: "acme.athletics", PackageName: "Athletics", PackageVersion: "2.4.1"}
	if len(got) != 1 || got[0] != want {
		t.Fatalf("managed playlists = %+v, want [%+v]", got, want)
	}

	// An update keeps the playlist and reports the new version.
	if _, err := f.service.Activate(ctx, testActivation("2.5.0", testDigestV2)); err != nil {
		t.Fatal(err)
	}
	if got := list(); len(got) != 1 || got[0].PlaylistID != playlist || got[0].PackageVersion != "2.5.0" {
		t.Fatalf("after update = %+v", got)
	}

	// Removal deletes the playlist, so nothing is left to assign.
	if err := f.service.Remove(ctx, "acme.athletics", f.userID); err != nil {
		t.Fatal(err)
	}
	if got := list(); len(got) != 0 {
		t.Fatalf("after removal = %+v", got)
	}
}
