#!/bin/sh
# Builds the WebAssembly guests of the package samples and the starter
# template reproducibly and copies each module into the package's runtime/
# directory. With --check, it fails when a committed module differs from
# its source.
#
# A guest embeds source paths in panic locations. The build maps the
# checkout and the Cargo home to fixed prefixes, so the
# bytes do not depend on the machine, the user, or the checkout path. The
# toolchain itself comes from rust-toolchain.toml and the dependencies
# from Cargo.lock (--locked).
set -eu
cd "$(dirname "$0")/../.."
root="$(pwd -P)"
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
mkdir -p "$cargo_home"
CARGO_HOME="$(cd "$cargo_home" && pwd -P)"
export CARGO_HOME
check=0
if [ "${1:-}" = "--check" ]; then
	check=1
fi

# package-directory:cargo-package:module-file, below packages/
samples="
package-samples/hello-services:hello-services:hello_services.wasm
package-samples/shared-storage:shared-storage:shared_storage.wasm
package-samples/repository-status:repository-status:repository_status.wasm
package-template:notice-board:notice_board.wasm
"

target_dir="$root/target/package-samples"
export CARGO_TARGET_DIR="$target_dir"
export TILECAST_BUILD_ROOT="$root" TILECAST_BUILD_PREFIX=/tilecast
# Cargo hashes RUSTFLAGS into crate metadata. Pass machine-specific paths
# directly to rustc instead, so even the linked function order is stable.
export RUSTC_WRAPPER="$root/packages/package-template/scripts/remap-rustc.sh"
export RUSTFLAGS='' CARGO_ENCODED_RUSTFLAGS=''
export SOURCE_DATE_EPOCH=0

failed=0
for entry in $samples; do
	dir="${entry%%:*}"
	rest="${entry#*:}"
	package="${rest%%:*}"
	module="${rest#*:}"
	cargo build --locked --quiet -p "$package" --target wasm32-unknown-unknown --release
	built="$target_dir/wasm32-unknown-unknown/release/$module"
	committed="packages/$dir/runtime/$module"
	if [ "$check" -eq 1 ]; then
		if ! cmp -s "$built" "$committed"; then
			echo "package-samples: $committed differs from its source; run scripts/package-samples/build.sh" >&2
			failed=1
		fi
	else
		mkdir -p "$(dirname "$committed")"
		cp "$built" "$committed"
		echo "package-samples: wrote $committed"
	fi
done
exit "$failed"
