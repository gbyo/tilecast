module github.com/tilecast/tilecast/packages/package-sdk/go

go 1.26.0

require github.com/tilecast/tilecast/packages/config-schema/go v0.0.0

require (
	github.com/google/uuid v1.6.0 // indirect
	golang.org/x/text v0.44.0 // indirect
)

// The configuration schema is a separate module in this repository (see
// go.work). The replacement keeps a build without the workspace resolving it.
replace github.com/tilecast/tilecast/packages/config-schema/go => ../../config-schema/go
