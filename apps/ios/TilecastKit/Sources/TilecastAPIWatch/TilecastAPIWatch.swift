// The watchOS build of the Tilecast API client. It is generated from the
// same contract and generator configuration as TilecastAPI, which are
// linked here. Xcode runs a package build-tool plugin once per platform
// but gives both runs one output directory, so an iOS app that embeds a
// watchOS app cannot build one plugin target for both platforms.
// TilecastClient imports this module on watchOS and TilecastAPI elsewhere,
// and re-exports the one it imports.
