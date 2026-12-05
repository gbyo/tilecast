#!/bin/sh
# Runs build/oci through Tilecast's real install path: repository
# resolution, the latest release, the release-tag manifest cross-check, OCI
# resolution, the provenance and compatibility gates, the install review,
# installation, and removal. Only the network endpoints and the Sigstore
# check are test doubles. Run scripts/build.sh first, and start PostgreSQL
# with `docker compose up -d`.
set -eu
cd "$(dirname "$0")/.."
root="$(pwd)"
sdk="$(cd "${TILECAST_SDK:-.tilecast-sdk}" && pwd)"
export TEST_DATABASE_URL="${TEST_DATABASE_URL:-postgres://postgres:postgres@localhost:5432/postgres?sslmode=disable}"
export TILECAST_EXTERNAL_PACKAGE_FIXTURE="$root/build/oci"
cd "$sdk/apps/server"
go test ./internal/extensions/pipeline -run '^TestPublicInstallPathAcceptsExternalPackageFixture$' -count=1 -v
