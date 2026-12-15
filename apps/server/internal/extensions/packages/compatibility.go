package packages

import (
	"github.com/tilecast/tilecast/apps/server/internal/version"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// AllowsTilecastRange reports whether the running build permits installation
// of a package. Development has no release version to compare, so it permits
// testing packages with valid release ranges. Release builds and unknown
// version strings retain the SDK's strict range check.
func AllowsTilecastRange(versionRange, serverVersion string) bool {
	if serverVersion == version.DevelopmentVersion {
		return packagemanifest.ValidTilecastRange(versionRange)
	}
	return packagemanifest.SatisfiesTilecastRange(versionRange, serverVersion)
}
