#!/bin/sh
set -e

# Xcode Cloud cannot interactively approve Swift package build plugins.
# Note: "Validatation" is intentionally misspelled; that is Xcode's key.
defaults write com.apple.dt.Xcode IDESkipPackagePluginFingerprintValidatation -bool YES

# Only coordinated release tags override the app marketing version. Keep the
# Xcode Cloud build number and ordinary development builds unchanged.
if [ -n "${CI_TAG:-}" ]; then
  version="$(printf '%s\n' "$CI_TAG" | sed -nE 's/^v([0-9]+\.[0-9]+\.[0-9]+)(-beta\.[0-9]+)?$/\1/p')"
  if [ -n "$version" ]; then
    # App Store Connect uses X.Y for zero-patch release lines.
    version="$(printf '%s\n' "$version" | sed -E 's/\.0$//')"
    config="$(dirname "$0")/../Config/Base.xcconfig"
    grep -q '^MARKETING_VERSION = ' "$config"
    sed -i '' "s/^MARKETING_VERSION = .*/MARKETING_VERSION = $version/" "$config"
    echo "Tilecast iOS marketing version: $version"
  fi
fi
