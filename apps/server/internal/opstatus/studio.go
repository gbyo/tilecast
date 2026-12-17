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

	// Studio presentations that a native host shows in a native sheet.
	// Studio owns the routes below /__native/modal; the Server names them
	// so the app never builds one.
	studioLiveStreamPath         = "/__native/modal/live-stream/{id}"
	studioQuickPresentScreenPath = "/__native/modal/quick-present/screen/{id}"
	studioQuickPresentGroupPath  = "/__native/modal/quick-present/group/{id}"
	// StudioAddScreenPath is guided screen pairing.
	StudioAddScreenPath = "/__native/modal/add-screen"
)

// StudioScreenPath is the Studio page of one screen.
func StudioScreenPath(id uuid.UUID) string {
	return strings.Replace(studioScreenPath, "{id}", id.String(), 1)
}

// StudioGroupPath is the Studio page of one Display Group.
func StudioGroupPath(id uuid.UUID) string {
	return strings.Replace(studioGroupPath, "{id}", id.String(), 1)
}

// StudioLiveStreamPath is the Watch Live presentation of one screen.
func StudioLiveStreamPath(id uuid.UUID) string {
	return strings.Replace(studioLiveStreamPath, "{id}", id.String(), 1)
}

// StudioQuickPresentScreenPath is the Show Now presentation of one screen.
func StudioQuickPresentScreenPath(id uuid.UUID) string {
	return strings.Replace(studioQuickPresentScreenPath, "{id}", id.String(), 1)
}

// StudioQuickPresentGroupPath is the Show Now presentation of one Display
// Group.
func StudioQuickPresentGroupPath(id uuid.UUID) string {
	return strings.Replace(studioQuickPresentGroupPath, "{id}", id.String(), 1)
}
