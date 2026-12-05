#!/bin/sh
# Cargo includes RUSTFLAGS in its crate metadata hash. Keep absolute paths
# out of that hash by applying the remapping only at the compiler boundary.
set -eu
exec "$@" "--remap-path-prefix=$TILECAST_BUILD_ROOT=$TILECAST_BUILD_PREFIX" "--remap-path-prefix=$CARGO_HOME=/cargo"
