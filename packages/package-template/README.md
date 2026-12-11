# Tilecast package starter

A minimal, complete Tilecast extension package that you copy into your own
repository. It builds, validates, tests, and publishes without a build of
the Tilecast repository.

The starter is **Notice Board**: an operator types short notices in the
package's settings, and a background job publishes them as a feed. Operators
show the feed in their own table Widgets. It uses:

- a version 6 package manifest, `tilecast.package.json`
- organization settings that Tilecast stores and Studio edits
- a WebAssembly guest, in `guest/`, built on the Tilecast guest SDK
- a feed, `notices`, with one text field
- two explicit service grants: `settings.read@1` and `feeds.publish@1`
- a background job, `publish`, every five minutes

For a package that calls an authenticated API through a host-owned
connection, read the Repository Status sample in
`packages/package-samples/repository-status`.

## What you need

- Rust through `rustup`. `rust-toolchain.toml` pins the toolchain and the
  `wasm32-unknown-unknown` target.
- Go, at the version in the Tilecast checkout's `apps/server/go.mod`.
- Docker, for the PostgreSQL that the host test uses.
- A public GitHub repository and GitHub Container Registry, to publish.

## Start your package

1. Copy this directory to the root of a new repository.
2. In `tilecast-sdk.json`, set `revision` to the full commit of the Tilecast
   release you build against. Every SDK piece comes from this one revision.
3. In `guest/Cargo.toml`, replace the path dependency on the guest SDK with
   the Git dependency at that revision:

   ```toml
   tilecast-package-guest = { git = "https://github.com/gbyo/tilecast", rev = "<revision>" }
   ```

4. Create and commit the lockfile:
   `cargo generate-lockfile --manifest-path guest/Cargo.toml`.
5. In `tilecast.package.json`, set your identity: `packageId` (it starts
   with your publisher ID), `publisher`, `repository`, `distribution.oci`
   (`ghcr.io/<owner>/<repository>`), `name`, `description`, and the
   `tilecast.version` range of releases you test against. Feeds need
   Tilecast 1.7.0 or later.
6. Remove `runtime/notice_board.wasm` before your first commit. Tilecast's
   repository keeps this module as a test fixture. Your package builds it
   locally and in CI. Keep the source, manifests, and lockfiles in Git;
   publish generated runtime files in the OCI artifact.

## Build, validate, and test

```sh
scripts/sdk.sh          # check out the Tilecast SDK into .tilecast-sdk
cargo test --manifest-path guest/Cargo.toml --locked
scripts/build.sh        # build the guest, validate, and pack build/oci
docker compose up -d    # PostgreSQL for the host test
scripts/host-test.sh    # install and remove through Tilecast's real path
```

`scripts/build.sh` runs `tilecast-package validate` and
`tilecast-package pack` from the package SDK. Validation uses the same
manifest parser as Tilecast Server. Packing writes the OCI image layout and
prints its digest. For reproducible release artifacts, use the same build
host triple (the release workflow uses Linux x86-64), sources, pinned
toolchain, and lockfile. A build on a different host triple can produce
different module bytes.

`scripts/host-test.sh` runs your built artifact through the custom-package
install path of Tilecast Server: repository resolution, the latest release,
the release-tag manifest cross-check, OCI resolution, the provenance and
compatibility gates, the install review, installation, and removal. Only
the network endpoints and the Sigstore check are test doubles.

## Change what the package does

- **Settings.** Add fields under `settings.organization`. Use the controls
  of the package profile; a `secret` field is write-only, and the guest
  reads only whether it is set.
- **Services.** Each host service the guest calls needs a grant under
  `capabilities.services`. An undeclared call fails with no grant.
- **An authenticated API.** Declare a connection under
  `capabilities.connections`, grant `http.fetch@1`, and add a `connection`
  and a `secret` setting. The guest names the secret in a request header;
  Tilecast adds the value. See Repository Status.
- **Feed fields.** Add fields to the feed and set them on each record in
  `guest/src/lib.rs`. Give each text field a `maxLength` that fits the
  Widgets operators use. A changed field list needs a new feed `version`.
- **A Widget or a Player contribution.** Add a contribution directory and
  list it under `contributions`. See the other samples in
  `packages/package-samples` and the package documentation.

Read the developer documentation for the capability matrix, the manifest
versions, and the limits of each service.

## Publish

1. Bump `packageVersion`, commit, and push the tag `v<packageVersion>`.
2. `.github/workflows/release.yml` builds and packs the artifact, refuses a
   version that the registry already holds with a different build, pushes it
   with `oras`, attests its build provenance with Sigstore, and then creates
   the GitHub release. If a run stops after the push, run it again: the same
   build resumes from the attestation.
   The workflow file name is part of the provenance identity.
3. In Tilecast Studio, open **Plugins**, choose **Add from GitHub**, and
   enter the repository address. Studio shows the review:
   identity, version, compatibility, digest, provenance, contributions,
   service grants, and connections.

A package without verifying provenance installs only on a development
build of Tilecast Server with `TILECAST_ALLOW_UNSIGNED_EXTENSIONS=true`.
Release builds refuse it.

## List it in the Marketplace

After a release is published and installed from GitHub on a Tilecast
release in your range, open a pull request against
`marketplace/catalog.json` in the Tilecast repository. List the digest the
release workflow pushed. Do not list a version you have not installed and
run.

## License

The starter is Apache-2.0. Your package can use any license.
