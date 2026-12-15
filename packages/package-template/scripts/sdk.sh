#!/bin/sh
# Checks out the Tilecast SDK at the revision in tilecast-sdk.json into
# .tilecast-sdk (or $TILECAST_SDK). The package SDK, the guest SDK, the
# packing tool, and the real-host test all come from that one revision.
set -eu
cd "$(dirname "$0")/.."
sdk="${TILECAST_SDK:-.tilecast-sdk}"
repository=$(sed -n 's/.*"repository": *"\([^"]*\)".*/\1/p' tilecast-sdk.json)
revision=$(sed -n 's/.*"revision": *"\([0-9a-f]\{40\}\)".*/\1/p' tilecast-sdk.json)
if [ -z "$revision" ] || [ "$revision" = "0000000000000000000000000000000000000000" ]; then
	echo "sdk: set revision in tilecast-sdk.json to the full Tilecast commit you build against" >&2
	exit 1
fi
if [ ! -d "$sdk/.git" ]; then
	git init --quiet "$sdk"
	git -C "$sdk" remote add origin "$repository"
fi
git -C "$sdk" fetch --quiet --depth 1 origin "$revision"
git -C "$sdk" checkout --quiet --detach "$revision"
echo "sdk: $sdk at $revision"
