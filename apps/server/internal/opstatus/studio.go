package opstatus

import (
	"strings"

	"github.com/google/uuid"
)

// Studio pages that the operations projections name as studioPath, so a
// native client and a Handoff activity open the page that Studio owns
// without building a route. packages/api-schema/operations/studio-paths.json
// is the shared list; a Go test and a Studio test check it.
const (
	StudioFleetPath     = "/screens"
	StudioIncidentsPath = "/activity?tab=incidents"
	StudioUpdatesPath   = "/settings/system/updates"
	studioScreenPath    = "/screens/{id}"
	studioGroupPath     = "/groups/{id}"
)

// StudioScreenPath is the Studio page of one screen.
func StudioScreenPath(id uuid.UUID) string {
	return strings.Replace(studioScreenPath, "{id}", id.String(), 1)
}

// StudioGroupPath is the Studio page of one Display Group.
func StudioGroupPath(id uuid.UUID) string {
	return strings.Replace(studioGroupPath, "{id}", id.String(), 1)
}
