#!/usr/bin/env bash
# Build the tilecast-supervisor Debian package and its CycloneDX SBOM for
# one architecture.
#
#   build-deb.sh VERSION ARCH OUTDIR
#
# Writes tilecast-supervisor_VERSION_ARCH.deb and
# tilecast-supervisor_VERSION_ARCH.sbom.cdx.json to OUTDIR.
# VERSION is a Tilecast release version (0.28.0 or 0.28.0-beta.1), ARCH is
# amd64 or arm64. The binaries are static (CGO_ENABLED=0) and reproducible
# for a given commit and toolchain: -trimpath, no build ID, and the commit
# time as the package mtime. nFPM is pinned and runs with go run, so the
# release needs no package tool from the runner image.
set -euo pipefail

NFPM_VERSION=v2.49.0
CYCLONEDX_GOMOD_VERSION=v1.12.0

version="${1:?version}"
arch="${2:?arch: amd64 or arm64}"
out="${3:?output directory}"
case "$arch" in amd64 | arm64) ;; *)
	echo "unsupported architecture: $arch" >&2
	exit 2
	;;
esac
if ! [[ "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-beta\.[1-9][0-9]*)?$ ]]; then
	echo "not a Tilecast release version: $version" >&2
	exit 2
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
module="$(cd "$here/.." && pwd)"
# A released package must embed the production TUF trust anchor. An empty
# or test anchor refuses every verified installation, so the release build
# stops (deploy/managed/readiness.json, stage release and later).
if [[ ${TILECAST_REQUIRE_TRUST_ANCHOR:-0} == 1 ]]; then
	python3 "$module/../../scripts/release/managed_readiness.py" trust --trust "$module/internal/release/trust"
fi
mkdir -p "$out"
out="$(cd "$out" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-$(git -C "$module" log -1 --format=%ct 2>/dev/null || date +%s)}"
ldflags="-s -w -buildid= -X github.com/tilecast/tilecast/apps/supervisor/internal/supervisor.Version=$version"
(
	cd "$module"
	for command in tilecast-supervisor tilecast-admin; do
		CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -ldflags "$ldflags" -o "$work/bin/$command" "./cmd/$command"
	done
	# Completions come from a binary for this machine.
	go build -trimpath -o "$work/host-admin" ./cmd/tilecast-admin
)
mkdir -p "$work/bin/completions"
"$work/host-admin" completion bash >"$work/bin/completions/tilecast-admin.bash"

cp -R "$here/nfpm.yaml" "$here/systemd" "$here/sysusers.d" "$here/tmpfiles.d" "$here/debian" "$work/"
cp "$module/../../LICENSE" "$work/LICENSE"
GOBIN="$work/tools" go install "github.com/goreleaser/nfpm/v2/cmd/nfpm@$NFPM_VERSION"
nfpm="$work/tools/nfpm"
mkdir -p "$work/dist"
(
	cd "$work"
	VERSION="$version" DEB_ARCH="$arch" "$nfpm" package --config nfpm.yaml --packager deb --target "$work/dist/"
)
package="$(ls "$work"/dist/*.deb)"
name="tilecast-supervisor_${version}_${arch}"
mv "$package" "$out/$name.deb"

# The SBOM describes the Go modules linked into the Supervisor for this
# platform. tilecast-admin links a subset of the same modules. SKIP_SBOM=1
# is for local builds in a Git worktree, where cyclonedx-gomod cannot read
# the repository; release builds always write the SBOM.
if [[ ${SKIP_SBOM:-0} == 1 ]]; then
	echo "warning: no SBOM written (SKIP_SBOM=1)" >&2
	echo "$out/$name.deb"
	exit 0
fi
GOBIN="$work/tools" go install "github.com/CycloneDX/cyclonedx-gomod/cmd/cyclonedx-gomod@$CYCLONEDX_GOMOD_VERSION"
(
	cd "$module"
	GOOS=linux GOARCH="$arch" CGO_ENABLED=0 "$work/tools/cyclonedx-gomod" app -json -main cmd/tilecast-supervisor \
		-output "$out/$name.sbom.cdx.json" .
)
echo "$out/$name.deb"
