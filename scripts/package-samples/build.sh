#!/bin/sh
# Builds the WebAssembly guests of the package samples and the starter
# template reproducibly and copies each module into the package's runtime/
# directory. With --check, it fails when a committed module differs from
# its source.
#
# A guest embeds source paths in panic locations. Map the checkout and
# Cargo home to fixed prefixes. Rust's crate identities and link order
# can also vary with the host triple (including host-built proc macros),
# so use the same Linux x86-64 host as CI for the committed modules.
# rust-toolchain.toml pins Rust and Cargo.lock pins the dependencies.
set -eu
cd "$(dirname "$0")/../.."
root="$(pwd)"
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
check=0
if [ "${1:-}" = "--check" ]; then
	check=1
fi

host="$(rustc -vV | sed -n 's/^host: //p')"
if [ "$host" != "x86_64-unknown-linux-gnu" ]; then
	echo "package-samples: use a Linux x86-64 Rust toolchain (CI's build host) to rebuild or check committed modules; found $host" >&2
	exit 1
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
export RUSTFLAGS="--remap-path-prefix=$root=/tilecast --remap-path-prefix=$cargo_home=/cargo"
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
