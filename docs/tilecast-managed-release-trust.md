# Tilecast Managed release trust

This document is the release trust contract of Tilecast Managed: what the
Supervisor installs, how it authenticates it, and how maintainers sign it.
The decision record is [`adr/tilecast-managed.md`](adr/tilecast-managed.md).
The threat model is
[`tilecast-managed-threat-model.md`](tilecast-managed-threat-model.md).

Status: Phase 4. The client, the inventory format with the optional Caddy and
cloudflared images, the Server image attestation, and the inventory tooling
exist. The TUF repository is prepared but has no production root.
Until the maintainers hold the root key ceremony, the Supervisor
compiles in an empty trust anchor and refuses every verified installation.

## Two mechanisms, two questions

| Mechanism                  | Library                      | Question it answers                                                                                                                          |
| -------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| The Update Framework (TUF) | go-tuf v2 `metadata/updater` | Which releases exist, which release each channel offers, and which image and package digests belong to a release. Is this information fresh? |
| Sigstore build provenance  | sigstore-go, ORAS Go         | Did the coordinated Tilecast release workflow on `main` build this exact Server image or Supervisor package digest?                          |

The Supervisor installs a release only when both answers are yes. A
registry tag, a GitHub release, or a moved `stable` alias never selects a
release.

TUF and Sigstore describe and authenticate. They do not install. The
Supervisor jobs install, verify readiness, and record the known-good
deployment.

## TUF repository

### Targets

| Target                    | Content                                                                                   |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| `channels/stable.json`    | `{"schemaVersion": 1, "channel": "stable", "version": "X.Y.Z"}`                           |
| `channels/beta.json`      | The same for the beta channel. It names the newest release of either kind.                |
| `releases/<version>.json` | The release inventory. One file for each release. A published inventory is never changed. |

The release inventory:

| Field                              | Rule                                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`                    | `1`.                                                                                                                                              |
| `version`, `channel`               | The coordinated release. A beta version is never a stable release.                                                                                |
| `commit`                           | The full release commit.                                                                                                                          |
| `serverCommit`                     | The full originating Server build commit. For an inherited image this is the source release's commit.                                             |
| `server.image`                     | `ghcr.io/gbyo/tilecast-server@sha256:...`.                                                                                                        |
| `server.platforms`                 | The platforms that the digest provides.                                                                                                           |
| `services.postgres`                | The PostgreSQL image digest and its platforms, from `deploy/managed/release.json`.                                                                |
| `services.proxy`                   | Optional. The Caddy image digest and its platforms. It must be in `docker.io/library/caddy`.                                                      |
| `services.tunnel`                  | Optional. The cloudflared image digest and its platforms. It must be in `docker.io/cloudflare/cloudflared`.                                       |
| `supervisor.packages[]`            | `platform`, `format` (`deb`), the canonical Tilecast GitHub release asset `url`, `sha256`, and `sizeBytes` of each `tilecast-supervisor` package. |
| `compatibility.deploymentSchema`   | The `DesiredState` schema. A Supervisor that does not implement it refuses the release.                                                           |
| `compatibility.supervisorProtocol` | The management protocol. A Supervisor with an older protocol refuses the release.                                                                 |
| `compatibility.minimumUpgradeFrom` | Optional. The oldest installed Server version that can update to this release (Phase 5).                                                          |

The Supervisor decodes every document strictly. It refuses unknown fields,
trailing data, and a document larger than 256 KiB. The package digest is
authenticated by the TUF targets role, so it is not an unsigned checksum.
The Server, PostgreSQL image, and Supervisor package must share at least one
supported platform before a release can be published in a channel.

`scripts/release/managed_inventory.py` writes these targets from a published
release. `scripts/release/testdata/managed/` holds a fixture that the Python
test writes and the Supervisor test parses, so both sides stay compatible.

### Roles and keys

| Role      | Keys and threshold          | Expiry   | Where the keys live                             |
| --------- | --------------------------- | -------- | ----------------------------------------------- |
| root      | 3 offline keys, threshold 2 | 1 year   | Encrypted offline keys and independent backups. |
| targets   | 1 protected online key      | 3 months | `tuf-release` environment, required approval.   |
| snapshot  | 1 online key                | 14 days  | `tuf-online` environment.                       |
| timestamp | 1 online key                | 7 days   | The same freshness key.                         |

All roles use ML-DSA-65 (FIPS 204) and consistent snapshots. The signing
scheme is `ml-dsa-65/1`, as specified in
[TUF TAP 21](https://github.com/theupdateframework/taps/blob/master/tap21.md).
The policy requires five distinct keys of this scheme. The reference Python
publisher and go-tuf v2.6.0 implement the scheme. The publisher does not
implement signature cryptography. The targets role
directly signs both channel and release inventory documents; a separate
delegation adds no custody boundary when both use the same key.
Root and both CI keys must be distinct. No root private key enters CI.
A root change needs the threshold of the old and new root; clients
follow consecutive versions. Timestamp expiry limits a freeze to seven
days. The scheduled freshness job renews with five days remaining.
Targets renewal requires approval with 30 days remaining; root renewal
requires two offline signatures.

The first production anchor uses ML-DSA-65, not the earlier experimental
Ed25519 scheme. This adds post-quantum metadata authentication without
additional keys, services, or release approvals. Key rotation retains both
threshold checks. A future change of signing scheme needs a reviewed policy
and compatible verifiers before a rotation; it must retain and authenticate
the historical root chain. Do not reset a repository or accept an unsigned
root to change algorithms. The current policy does not allow an algorithm
downgrade. ML-DSA makes TUF signatures quantum-resistant; it does not make
the installer bootstrap, Sigstore trust chain, TLS, or the rest of Tilecast
post-quantum secure.

This changes the earlier offline release-signing design before any
production root is shipped. The release key is accessible to an approved
GitHub-hosted main workflow, not to normal build jobs. Both CI keys are
held in main-only environment secrets; the release environment requires
review, prevents self-review and disallows admin bypass. A compromised
release-signing job could authorize different release metadata; a
compromised freshness key alone cannot. GitHub administrator and workflow
compromise remains a shared trust boundary. Independent Sigstore checks
for both root-running packages and first-party images reduce the damage
of a stolen targets key, but do not protect against an attacker who also
controls the authorized build workflow. An offline threshold remains the
recovery authority.

### Tooling and publication

The main repository `gbyo/tilecast` contains policy, signing tools, and
workflows. The `managed-tuf` branch stores signed metadata and hashed
targets. The existing GitHub Pages docs deployment publishes them at
`https://tilecast.org/managed-tuf/` without replacing the docs site.
Use the pinned reference Python TUF and securesystemslib APIs, not custom
cryptography. No separate repository, custom GitHub App, paid KMS,
release service or additional DNS record is required.
See [setup, rotation and recovery](../deploy/managed/tuf/README.md).

The Supervisor compiles in two files:

- `apps/supervisor/internal/release/trust/root.json`: the first trusted root.
  The client trusts its own verified copy after the first refresh.
- `apps/supervisor/internal/release/trust/repository.json`: the metadata
  and targets URLs. Only `https` is accepted, except loopback addresses for
  tests.

Both are empty now. A build with an empty anchor reports
`release verification is not configured in this build` and changes
nothing. From the `release` readiness stage, `supervisor-release.yml` sets
`TILECAST_REQUIRE_TRUST_ANCHOR`, and the package build stops when the anchor
is empty. The `trust` launch gate also refuses an anchor that does not have
the topology and signing scheme in `deploy/managed/tuf/roles.json`.

### Release procedure

1. `release.yml` publishes the coordinated release. Its Server image job
   attests the image digest (see below).
2. `release.yml` calls `supervisor-release.yml`, which builds the packages,
   their SBOMs, and the stamped installer, and attests each file. The
   readiness stage decides whether the files are optional or required. See
   [Tilecast Managed packages](release-process.md#tilecast-managed-packages).
3. The coordinated workflow dispatches the Managed target-signing workflow.
   The read-only preparation job checks immutable GitHub release assets,
   exact package provenance, the originating Server attestation, and the
   actual OCI platforms; it uses `managed_inventory.py` and
   `release_plan.py` to generate the proposed targets.
4. After protected approval the targets job signs the reviewed proposal,
   retaining all earlier inventories and never rolling back a channel.
5. The separate freshness job creates snapshot and timestamp; the
   Supervisor client verifies the static candidate before a fast-forward
   metadata branch commit. The existing Pages workflow deploys it;
   the scheduled monitor checks the served site with the embedded anchor.

A release that is not in the signed targets is not installable, even when
it is published on GitHub. A partial release therefore never becomes
installable.

### Client behavior

`internal/release` (`Client`, `Session`):

- The metadata cache is `/var/lib/tilecast/release/tuf`, mode 0700, owned
  by root. What it holds is trusted.
- Each refresh loads root (following rotation), timestamp, snapshot, and
  targets, and enforces signatures, thresholds, expiry, and version
  monotonicity against the cache. A frozen or rolled-back mirror fails.
- Errors are classified as `ErrMetadataExpired`, `ErrMetadataInvalid`,
  `ErrUnreachable`, `ErrUnknownRelease`, or `ErrNotConfigured`.
- Requests use the caller's context, a 60 second timeout, the TUF length
  limits, and `https` redirects only.

Tests in `internal/release/tuf_test.go` build real signed repositories with
the go-tuf metadata API and cover expiry, a wrong targets key, rollback, a
tampered target, root and targets key rotation, and an unreachable mirror.

## Server image provenance

`server-release.yml` runs `actions/attest-build-provenance` with
`push-to-registry` for the published digest. The attestation is a Sigstore
bundle stored as an OCI referrer of the digest in GHCR.

The Supervisor policy (`release.ServerImagePolicy`):

| Field                    | Value                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------- |
| Repository               | `ghcr.io/gbyo/tilecast-server`                                                          |
| Issuer                   | `https://token.actions.githubusercontent.com`                                           |
| Subject alternative name | `https://github.com/gbyo/tilecast/.github/workflows/server-release.yml@refs/heads/main` |
| Source repository        | `https://github.com/gbyo/tilecast`                                                      |
| Build configuration      | `https://github.com/gbyo/tilecast/.github/workflows/release.yml@refs/heads/main`        |
| Predicate                | `https://slsa.dev/provenance/v1`                                                        |

The bundle must cover the exact digest, chain to the Sigstore public-good
Fulcio, and have a transparency log entry and an observer timestamp. The
Sigstore trust root comes from Sigstore's own TUF repository and is cached
in `/var/lib/tilecast/release/sigstore`. The certificate must name the
signed inventory's `serverCommit`, including for an inherited Server image.
Development images from
`server-image.yml` do not match the policy.

ORAS reads at most 32 referrers and 1 MiB for each bundle, and uses the
referrers tag schema where a registry has no referrers API.

The PostgreSQL image is a Docker Official Image. It carries no Tilecast
attestation. The signed inventory pins its digest, and the Docker Engine
verifies the content against that digest.

## Supervisor package provenance

Before a self-update or rollback package is handed to the privileged
executor, the Supervisor verifies its exact inventory digest against the
published `PACKAGE.deb.sigstore.json` bundle. The policy requires
`supervisor-release.yml@refs/heads/main`, called by
`release.yml@refs/heads/main`, repository ID 1298598207, a GitHub-hosted
runner, the inventory's full coordinated commit, the GitHub Actions
issuer, SLSA provenance v1, a trusted Fulcio chain, transparency log and
observer timestamp. The bundle must come from the canonical GitHub release
asset URL (limited HTTPS GitHub asset redirects, max 1 MiB). The package
downloader and executor separately check the signed digest and size.
Missing or wrong provenance fails closed before download or execution;
the rollback package must pass the same check.

The administrator-driven recovery procedure in the signing runbook is
independent of TUF. It never silently clears the rollback cache or
installs an unattested package, and preserves deployment data.

## Approved third-party images

Tilecast builds and attests the Server image and the Supervisor package.
PostgreSQL, Caddy, and cloudflared are third-party images. Tilecast does not
attest them. The signed inventory approves each one by its index digest, so
the TUF targets role authenticates the choice. The deployment policy
restricts each service to its repository, and the Supervisor runs an image
only by digest and only for the service it belongs to.

| Service     | Repository                         | Use                     |
| ----------- | ---------------------------------- | ----------------------- |
| PostgreSQL  | `docker.io/library/postgres`       | Always.                 |
| Caddy       | `docker.io/library/caddy`          | Managed HTTPS only.     |
| cloudflared | `docker.io/cloudflare/cloudflared` | Cloudflare Tunnel only. |

`scripts/release/managed_inventory.py` copies the entries of
`deploy/managed/release.json` into each inventory. It refuses an image
outside its repository, a tag without a digest, a platform that Managed
does not support, and an unknown service. Inventories without `proxy` or
`tunnel` stay valid: Studio then reports that the release does not include
that remote access method. A Supervisor older than Phase 4 refuses an
inventory with these fields, because it rejects unknown fields. No published
release exists yet, so no installation is affected.

To approve a new version, update the digest in
`deploy/managed/release.json` after checking the upstream release notes and
the image signature that the upstream project publishes, and run the
Supervisor integration tests with it. The test fixture
`TestManagedReleaseInputsMatchTheSupervisor` checks the repository and both
platforms.

## Development installations

`tilecast-supervisor init --allow-unverified-images --server-image ...
--postgres-image ... --version ...` names images directly. The optional
`--proxy-image` and `--tunnel-image` name the Caddy and cloudflared images. The generation
records `release.verified: false`, and `tilecast-admin status` reports the
`release-unverified` issue until a verified release replaces it.
`--trust-root`, `--trust-metadata-url`, and `--trust-targets-url` select a
test TUF repository. These flags are hidden and are not an installation
method.

## Open items

- The offline root ceremony, protected environment configuration and first public metadata branch. The configuration is prepared in `deploy/managed/tuf`; the maintainers activate it separately.
- The first coordinated release that carries the image attestation. Until
  then no published Server image verifies.
- Live qualification of the protected publication and administrator recovery path.
