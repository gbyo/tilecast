package packagemanifest

import (
	"fmt"
	"slices"
)

// ManagedPresentationService is the released service that created one
// system-managed Data Source, Widget, and Playlist for a package. A package
// that hands its data to a feed stops requesting it.
const ManagedPresentationService = "managed-presentations.manage"

// Migrations declares what a version 6 package takes over from an earlier
// version of itself. The host validates and applies it; the package runs no
// migration code.
type Migrations struct {
	ManagedPresentation *ManagedPresentationMigration `json:"managedPresentation,omitempty"`
}

// ManagedPresentationMigration hands the data of the package's legacy
// managed presentation to one of its feeds. The host keeps the legacy Data
// Source ID as the feed's dataset, so the legacy Widget keeps its binding.
// The legacy Widget and Playlist stay read-only with their approvals,
// assignments, and schedules.
type ManagedPresentationMigration struct {
	// DataSource is the Data Source provider the legacy managed Data Source
	// uses, a Data Source identity of this package.
	DataSource string `json:"dataSource"`
	// Feed is the declared feed that takes the data.
	Feed string `json:"feed"`
	// FromVersions limits the installed package versions the migration
	// applies to, in the syntax of a Tilecast compatibility range. Empty
	// means every earlier version.
	FromVersions string `json:"fromVersions,omitempty"`
}

// Applies reports whether a migration declared by this manifest
// applies to an installation of version installed.
func (m ManagedPresentationMigration) Applies(installed string) bool {
	return m.FromVersions == "" || SatisfiesTilecastRange(m.FromVersions, installed)
}

func validateMigrations(m Manifest) error {
	if m.Migrations == nil {
		return nil
	}
	if m.APIVersion < 6 {
		return fmt.Errorf("package manifest: migrations require apiVersion 6")
	}
	migration := m.Migrations.ManagedPresentation
	if migration == nil {
		return fmt.Errorf("package manifest: migrations must declare managedPresentation")
	}
	if !InNamespace(migration.DataSource, m.PackageID) || migration.DataSource == m.PackageID || len(migration.DataSource) > MaxFeedProviderIDLength {
		return fmt.Errorf("package manifest: migrations.managedPresentation.dataSource must be a Data Source identity of this package of at most %d characters", MaxFeedProviderIDLength)
	}
	if _, ok := m.FeedByID(migration.Feed); !ok {
		return fmt.Errorf("package manifest: migrations.managedPresentation.feed %q is not a declared feed", migration.Feed)
	}
	if migration.FromVersions != "" && !ValidTilecastRange(migration.FromVersions) {
		return fmt.Errorf("package manifest: migrations.managedPresentation.fromVersions must be a version range such as <2.0.0")
	}
	if m.Capabilities != nil && slices.ContainsFunc(m.Capabilities.Services, func(grant ServiceGrant) bool { return grant.ID == ManagedPresentationService }) {
		return fmt.Errorf("package manifest: a package that migrates its managed presentation cannot request %s", ManagedPresentationService)
	}
	return nil
}
