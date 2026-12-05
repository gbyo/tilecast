#!/bin/sh
# Builds the guest, validates the package, and packs its OCI image layout
# into build/oci. The build is reproducible: the same sources, toolchain
# (rust-toolchain.toml), and Cargo.lock give the same artifact digest.
# Run scripts/sdk.sh first.
set -eu
cd "$(dirname "$0")/.."
root="$(pwd -P)"
sdk="$(cd "${TILECAST_SDK:-.tilecast-sdk}" && pwd)"
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
mkdir -p "$cargo_home"
CARGO_HOME="$(cd "$cargo_home" && pwd -P)"
export CARGO_HOME

# A guest embeds source paths in panic locations. Map them to fixed
# prefixes so the module does not depend on the machine or the user.
export CARGO_TARGET_DIR="$root/target"
export TILECAST_BUILD_ROOT="$root" TILECAST_BUILD_PREFIX=/package
export RUSTC_WRAPPER="$root/scripts/remap-rustc.sh"
export RUSTFLAGS='' CARGO_ENCODED_RUSTFLAGS=''
export SOURCE_DATE_EPOCH=0
cargo build --locked --quiet --manifest-path guest/Cargo.toml --target wasm32-unknown-unknown --release
mkdir -p runtime build
cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/notice_board.wasm" runtime/

package() {
	(cd "$sdk/packages/package-sdk/go" && GOWORK=off go run ./cmd/tilecast-package "$@")
}
package validate "$root"
package pack -o "$root/build/oci" -digest-file "$root/build/artifact-digest.txt" "$root"
