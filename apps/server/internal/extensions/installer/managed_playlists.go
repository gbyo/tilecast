package installer

import (
	"context"

	"github.com/google/uuid"
)

// ManagedPlaylist is the playlist that one installed package created
// through managed-presentations.manage@1. An operator assigns it to a
// screen or a Display Group with the ordinary assignment routes; nobody
// edits or deletes it outside the package lifecycle.
type ManagedPlaylist struct {
	PlaylistID     uuid.UUID `json:"playlistId"`
	Name           string    `json:"name"`
	PackageID      string    `json:"packageId"`
	PackageName    string    `json:"packageName"`
	PackageVersion string    `json:"packageVersion"`
	// WidgetID is the managed Widget the playlist shows.
	WidgetID uuid.UUID `json:"widgetId"`
	// Adopted reports that a feed of the package took over the data. The
	// playlist and Widget stay read-only; an operator makes an editable copy
	// of the Widget to change it.
	Adopted bool `json:"adopted"`
}

// ManagedPlaylists lists the managed playlists of installed packages. A
// package whose first job has not created its playlist yet has no row,
// and removal deletes the row with the playlist, so neither is listed.
// A row that names a package this installation does not have, for
// example after a restore from a newer release, is not listed either.
func (s *Service) ManagedPlaylists(ctx context.Context) ([]ManagedPlaylist, error) {
	rows, err := s.db.Query(ctx, `SELECT p.id,p.name,m.package_id,COALESCE(i.manifest->>'name',''),i.package_version,m.widget_id,m.adopted_at IS NOT NULL
		FROM external_package_managed_presentations m
		JOIN installed_packages i ON i.organization_id=m.organization_id AND i.package_id=m.package_id
		JOIN playlists p ON p.id=m.playlist_id AND p.system_managed AND p.deleted_at IS NULL
		WHERE m.organization_id=(SELECT id FROM organization_settings WHERE singleton)
		ORDER BY lower(COALESCE(i.manifest->>'name','')),m.package_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ManagedPlaylist{}
	for rows.Next() {
		var item ManagedPlaylist
		if err := rows.Scan(&item.PlaylistID, &item.Name, &item.PackageID, &item.PackageName, &item.PackageVersion, &item.WidgetID, &item.Adopted); err != nil {
			return nil, err
		}
		if item.PackageName == "" {
			item.PackageName = item.PackageID
		}
		out = append(out, item)
	}
	return out, rows.Err()
}
