# Release process

Tilecast publishes one coordinated release for each version. The release
contains every platform that is available for that version. This document is
the specification of that process. The public contributor guide is
[Releasing Tilecast](../apps/docs/src/content/docs/developers/releasing.mdx).

## Scope

One release covers these products:

| Product                     | Distribution                                             |
| --------------------------- | -------------------------------------------------------- |
| Tilecast Server             | GitHub Packages (GHCR) container image                   |
| Browser Player              | Bundled in the Server image. It has no separate asset.   |
| Tilecast Edge (Linux)       | GitHub Release assets for `x86_64` and `aarch64`         |
| Tilecast Player (Windows)   | GitHub Release assets for x64 and ARM64                  |
| Tilecast Player (Android)   | GitHub Release assets for Android TV, Google TV, Fire TV |
| Tilecast for iOS and iPadOS | Apple App Store. It is not a GitHub asset.               |

The legacy Electron Linux Player is not part of a coordinated release. Its
existing releases stay available and importable. See
[Releases that shipped earlier](#releases-that-shipped-earlier).

## Channels

| Channel     | Version form    | GitHub Release | Server image tags                                                     |
| ----------- | --------------- | -------------- | --------------------------------------------------------------------- |
| Stable      | `vX.Y.Z`        | Release        | `X.Y.Z`, `stable`, `latest`, and `beta` when it is the newest release |
| Beta        | `vX.Y.Z-beta.N` | Pre-release    | `X.Y.Z-beta.N` and `beta`                                             |
| Development | None            | None           | `development` and `sha-<commit>`                                      |

Development is not a release. `server-image.yml` publishes a Development image
for each change to `main`. It never creates a GitHub Release. It never moves
`stable`, `latest`, or `beta`.

A Beta release is a pre-release of the next Stable version. Beta 1 of
`0.26.0` is `v0.26.0-beta.1`. The Stable release of the same version is
`v0.26.0`. Studio maps a GitHub pre-release to the signed `beta` channel and a
GitHub Release to the signed `stable` channel. The server refuses a release
whose signed channel disagrees with its GitHub kind.

## Versions and update ordering

A coordinated version is `X.Y.Z` or `X.Y.Z-beta.N`, from `0.26.0` on. `N` is a
number from 1 to 98 with no leading zero. Any other suffix is refused. `X`,
`Y`, and `Z` also have no leading zero. For example, `0.026.0` is refused,
because it would get the same code as `0.26.0`.

Every platform compares one number, the update version code. The code is:

```text
code = (MAJOR * 1000000 + MINOR * 1000 + PATCH) * 100 + slot
slot = N for a Beta, 99 for Stable
```

The code increases in this order:

| Version         | Code    |
| --------------- | ------- |
| `0.26.0-beta.1` | 2600001 |
| `0.26.0-beta.2` | 2600002 |
| `0.26.0`        | 2600099 |
| `0.26.1-beta.1` | 2600101 |
| `0.26.1`        | 2600199 |
| `0.27.0-beta.1` | 2700001 |

A Beta can update to the next Beta or to Stable. A Stable release can update
to the next Beta or the next Stable release. No code is above `2100000000`,
which is the Android `versionCode` limit. The largest major version is
therefore `20`.

The server, shared native Rust crate `crates/player-release` (used by Edge,
Windows, and macOS), the Android build, and the release scripts each implement
this rule. All of them run one corpus,
`packages/player-contracts/fixtures/release-versions.json`. Change the rule in
all of them and in the corpus in one change.

The channel is part of the version name. The server, Edge, and the Windows
Player refuse an envelope when the signed channel is not the channel the name
implies. A `-beta.N` name must be `beta`. A name without a suffix must be
`stable`.

### The first unified version

The first coordinated version is `0.26.0`. The audit of every version that
shipped before the unified release found these codes:

| Line                  | Highest shipped version               | Code  |
| --------------------- | ------------------------------------- | ----- |
| Android               | `0.25.0` (`versionCode` 46)           | 46    |
| Electron Linux Player | `0.17.0`                              | 17000 |
| Tilecast Edge         | `0.2.1` (tag `edge-v0.2.1-preview.1`) | 2001  |
| Windows Player        | None. It is not published yet.        | None  |
| Server                | None. No Server release exists.       | None  |

The lowest unified code is `2600001`. It is above every shipped code. A
version below `0.26.0` keeps the legacy code `MAJOR * 1000000 + MINOR * 1000 +
PATCH` and the suffix does not count. Every shipped version therefore keeps the
code it shipped with, and every unified release is newer than every shipped
release.

The tags `player-v0.26.0` to `player-v0.29.2` exist in the repository. They
mark commits that were never published as a release, and they are not on `main`.
They use another tag name. They do not collide with `v0.26.0`.

### Windows package versions

An MSIX package version has four parts. For a unified release it is
`MAJOR.MINOR.PATCH.slot`, with the same slot as the version code. Windows
therefore orders packages in the same way as the server orders updates. The old
rule, which used revision 1 for Beta and 2 for Stable, applies below `0.26.0`.

### Where the version is set

Each platform keeps its own development version:

| File                                                                          | Used by        |
| ----------------------------------------------------------------------------- | -------------- |
| `apps/edge/release/VERSION`                                                   | Tilecast Edge  |
| `apps/player-windows/release/VERSION`                                         | Windows Player |
| `versionName` and `versionCode` in `apps/player-android/app/build.gradle.kts` | Android        |

The release tag is the authority for a release. Each release build runs
`scripts/release/stamp_version.py --version X.Y.Z` in its own checkout. The
script writes the release version and the update version code into the three
sources. It commits nothing. A release build then checks that the signed
envelope reports that version and code. The Server image receives the version
through `VERSION_NUMBER`. Internal crate and package versions are not release
versions and do not change.

## Where release data lives

| Place                    | Holds                                                                                                                  | Lifetime                              |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| GitHub Releases          | The downloadable builds, signed update envelopes, signatures, checksums, SBOMs, `tilecast-release.json`, and the notes | Permanent. Releases are immutable.    |
| GitHub Packages (GHCR)   | `ghcr.io/gbyo/tilecast-server` images, and `ghcr.io/gbyo/tilecast-wpe` WPE WebKit prebuilds (OCI artifacts)            | Permanent for versions. Aliases move. |
| GitHub Actions artifacts | Build output that passes between the jobs of one run                                                                   | Temporary. Never a release.           |

An Actions artifact is not a published release. Do not install from one.

The repository has immutable releases enabled. After a release is published,
its assets and its tag cannot change. The process never adds an asset to a
published release and never replaces one. When Managed is required, publishing
checks the effective repository immutability setting immediately before
clearing the draft flag, using the read-only preflight credential in the
main-only `release-publish` environment. If the setting cannot be verified,
the verified draft remains resumable. See the
[Managed signing setup](../deploy/managed/tuf/README.md) for that credential.

## Platform contract

`scripts/release/contract.json` is the contract. It lists each component, the
channels for which it is required, and the exact assets of each component.

| Component      | Stable   | Beta     | Assets                                                          |
| -------------- | -------- | -------- | --------------------------------------------------------------- |
| Server image   | Required | Required | A GHCR image, recorded by digest                                |
| Edge `x86_64`  | Required | Required | Archive, envelope, signature, release manifest, signature, SBOM |
| Edge `aarch64` | Required | Required | The same six files                                              |
| Windows x64    | Required | Optional | MSIX package, envelope, signature                               |
| Windows ARM64  | Required | Optional | MSIX package, envelope, signature                               |
| Android        | Required | Required | `tilecast-player.apk`, `tilecast-player-update.json`, signature |
| iOS and iPadOS | External | External | App Store                                                       |
| Browser Player | Bundled  | Bundled  | In the Server image                                             |

A required component that is missing, incomplete, or not verified fails the
release. An optional component that is missing is listed in the release notes
and in `tilecast-release.json` with the reason. Its files are never published.
The release never describes an unavailable platform as shipped.

The Windows Player is required for Stable and optional for Beta. Change
`required` in `contract.json` to change this. The Windows Player's signing
material is separate from the other platforms.

## Release assets

Every release contains these assets in addition to the platform files:

| Asset                   | Purpose                                                                                                                    |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `SHA256SUMS`            | The SHA-256 of every other asset                                                                                           |
| `tilecast-release.json` | The inventory: version, channel, commit, each component with its status, files, hashes, sizes, and the Server image digest |

The inventory and the notes are deterministic. The same inputs give the same
bytes. The notes group the release by Server, Tilecast Edge, Windows, Android,
and iOS and Browser availability. A resumed run reads the Server image digest
from the `server` component of `tilecast-release.json`, never from the notes.
The digest line in the notes is for readers only.

## The release workflow

`.github/workflows/release.yml` is the only workflow that publishes a
coordinated release. Dispatch it from `main` with the version. A tag push does
not start a release. The workflow takes the global concurrency group
`tilecast-release`. Two releases never run at the same time. GitHub keeps one
pending run for a group, so queue releases one at a time.

| Job                          | Action                                                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prepare`                    | Validates the tag. Checks that the commit is on `main`. Plans the release against the published releases. Resumes what a draft holds.                                     |
| `*_ci`                       | Runs the Server shipping bundle: server, dashboard, container, browser, plugins, widgets, data sources, and CLI                                                           |
| `server_image`               | Builds the Server image once and publishes only the immutable version tag. Pushes a Sigstore build provenance attestation for the digest to the registry.                 |
| `edge`, `windows`, `android` | Build, sign, and attest each platform. They call the platform workflows. They upload Actions artifacts and publish nothing.                                               |
| `assemble`                   | Applies the contract. Verifies every signature and artifact. Writes the inventory, checksums, and notes. Uploads to the draft. Downloads the draft and verifies it again. |
| `publish`                    | Checks the ordering again. Publishes the draft. Resolves the aliases.                                                                                                     |
| `promote`                    | Moves the Server image aliases to the published digest.                                                                                                                   |

`edge-release.yml`, `windows-player-release.yml`, `player-release.yml`, and
`server-release.yml` are building blocks. Each has `workflow_call` and none
publishes a release. The first three also run alone by `workflow_dispatch` as a
build check. They never publish.

### Verification

`apps/server/cmd/tilecast-release-verify` runs the importer of the Tilecast
Server over the directory of release assets. It reads every manifest, checks its
signature against the pinned release policy (Ed25519 uses
`apps/edge/release/tilecast-update-key.pem`), checks the
asset names, the version, and the channel, and checks the size and SHA-256 of
each artifact. For Android it checks the APK signing certificate and the package
metadata. The workflow also pins the Android signing certificate.

A release that this check accepts is a release that the Server discovers and
imports. The check runs twice: on the assembled directory, and on the draft as
GitHub holds it.

### ML-DSA-65 qualification

The Server, Windows Player, and Edge verify a pinned Player release policy.
The qualification policy line has the format
`ML-DSA-65:<last legacy version code>:<base64 raw public key>`. The file
`apps/server/internal/releasesignature/player-release-policy.txt` supplies
the official policy and is empty before the key ceremony. Custom builds can
use `TILECAST_PLAYER_RELEASE_ML_DSA_POLICY` at native build time and at Server
start when the official file is empty. The signing key is independent of
Managed TUF and the OS package signing keys.

The bridge uses the existing Ed25519 detached signature. It carries the new
public key and the bridge's own release code. Each subsequent version above
that code requires one detached signature with the text form
`ML-DSA-65:<base64 signature>`. The signature covers the exact manifest or
envelope bytes. A missing, invalid, or classical signature fails for newer
versions. Historical release versions keep their original signatures and
files. Existing updater version checks still apply before installation.
The Server refreshes the GitHub release listing when its verification keys or
cutoff change. An interrupted or incomplete import does not mark the listing
as verified under the new policy. An Owner can also upload the exact signed Edge
or Windows bridge after importing a newer release; this does not authorize
downgrading a screen.
Studio recommends the compatible bridge before an ML-DSA-65 update.

For disposable qualification, the existing verifier can write a signature
with `--manifest FILE --sign-key KEY.pem --ml-dsa-policy POLICY`. The key
must be a seed-only PEM PKCS#8 private key for the policy and release code
(Go `x509.MarshalPKCS8PrivateKey`, or OpenSSL 3.5+ with
`-provparam ml-dsa.output_formats=seed-only`). The same
tool accepts `--manifest FILE --signature FILE.sig --ml-dsa-policy POLICY`
for independent verification. Obtain the policy from a trusted checkout or
other authenticated source. Use `--dir` to check the complete release assets.

The three platform build workflows use the same Go signer with both key
paths; it selects the algorithm from the pinned policy and re-verifies each
signature. Edge signs both the tree inventory and the archive envelope. The
first release above the cutoff rebuilds all Player components instead of
inheriting a historical Ed25519-signed component. The Debian 13 Edge
bootstrap uses system OpenSSL with the pinned ML-DSA-65 public key before
extracting or executing the migrator. For manual bootstrap, build the verifier
from an independently trusted checkout with the pinned policy.

Before populating the official policy, qualify an ephemeral pair of keys and
run the coordinated bridge and subsequent release on each platform. Choose
the bridge version, record its exact version code and public key in the
policy file, and store the private key only in protected release secrets.
Publish the classical bridge and confirm installed Players have reached it
before publishing or offering a release requiring ML-DSA-65. The release planner
requires fresh Player builds at the cutoff and again when moving past it.
Server deployment preflight blocks Edge and Windows Players below the pinned
bridge code and waits for Edge confirmation. Verify recovery and rollback and
retain the immutable historical artifacts. Existing APK and MSIX platform
signatures stay in place.

### Provision the Player signing key

Use a trusted maintainer checkout, OpenSSL 3.5 or later, and a new private
directory outside the repository. The key must be different from the Managed
TUF keys. Select the next unpublished coordinated Stable as the bridge; do not
change an already published release. For example, for 1.6.0:

```bash
(
  set -euo pipefail
  umask 077
  keydir="$HOME/tilecast-player-signing"
  mkdir -m 700 "$keydir"
  code="$(python3 scripts/release/release_version.py code 1.6.0)"
  openssl genpkey -algorithm ML-DSA-65 \
    -provparam ml-dsa.output_formats=seed-only -aes-256-cbc \
    -out "$keydir/player-release.pem"
  openssl pkey -in "$keydir/player-release.pem" -pubout -out "$keydir/player-public.pem"
  openssl pkey -pubin -in "$keydir/player-public.pem" -outform DER -out "$keydir/player-public.der"
  # The canonical ML-DSA-65 SPKI contains a 1952-byte public key BIT STRING.
  openssl asn1parse -inform DER -in "$keydir/player-public.der" \
    -strparse 17 -out "$keydir/player-public.raw" -noout
  test "$(wc -c < "$keydir/player-public.raw" | tr -d '[:space:]')" = 1952
  printf 'ML-DSA-65:%s:%s\n' "$code" "$(openssl base64 -A -in "$keydir/player-public.raw")" \
    > "$keydir/player-release-policy.txt"
  printf 'Tilecast Player key possession check\n' > "$keydir/challenge"
  openssl pkeyutl -sign -rawin -inkey "$keydir/player-release.pem" \
    -in "$keydir/challenge" -out "$keydir/challenge.sig"
  openssl pkeyutl -verify -rawin -pubin -inkey "$keydir/player-public.pem" \
    -in "$keydir/challenge" -sigfile "$keydir/challenge.sig"
)
```

Keep encrypted, tested offline recovery copies of `player-release.pem` and
its passphrase separately. Only `player-release-policy.txt` goes into the
repository at the official policy path; it contains no private material.

In GitHub repository settings, create the `player-release-signing` environment,
allow deployments from the `main` branch only (no tags), and disable bypass
of configured protection rules. A maintainer can require review of the signing
jobs; a sole maintainer dispatching the coordinated release must be able to
approve their own run if reviews are required. Signed standalone platform
build checks also use this environment and run from `main`. Use disposable
keys in CI qualification instead of exporting the production key to a branch.

Decrypt the seed-only PEM in a subshell. Check that it is nonempty and that
its public key matches the ceremony key before uploading it. A failed
decryption must not start the secret upload. The command does not print the
private key or write a plaintext key to disk:

```bash
(
  set +x
  set +a
  set -euo pipefail
  keydir="$HOME/tilecast-player-signing"
  unset pem
  pem="$(openssl pkey -in "$keydir/player-release.pem" \
    -provparam ml-dsa.output_formats=seed-only)"
  test -n "$pem"
  printf '%s\n' "$pem" |
    openssl pkey -pubout -outform DER |
    cmp -s "$keydir/player-public.der" -
  printf '%s\n' "$pem" |
    gh secret set TILECAST_PLAYER_RELEASE_ML_DSA_PRIVATE_KEY_PEM \
      --repo gbyo/tilecast --env player-release-signing
  unset pem
)
```

If decryption or the public key check fails, correct the problem and run the
command again. Do not generate a different key after you commit the policy.

Review and merge the official public policy before dispatching the bridge.
Keep the existing Ed25519 key and OS package signing identities. Verify the
bridge assets and the next release with the policy-aware verifier; the first
release above the cutoff is not authorized by Ed25519.

### Secrets

| Secret                                                                                                                                  | Used by                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `TILECAST_UPDATE_MANIFEST_PRIVATE_KEY_PEM`, `TILECAST_UPDATE_MANIFEST_PUBLIC_KEY_PEM`                                                   | Edge, Windows, Android                                                      |
| `TILECAST_PLAYER_RELEASE_ML_DSA_PRIVATE_KEY_PEM`                                                                                        | Edge, Windows, Android (after cutoff; `player-release-signing` environment) |
| `TILECAST_ANDROID_KEYSTORE_BASE64`, `TILECAST_ANDROID_KEYSTORE_PASSWORD`, `TILECAST_ANDROID_KEY_ALIAS`, `TILECAST_ANDROID_KEY_PASSWORD` | Android                                                                     |
| `TILECAST_MSIX_PFX_BASE64`, `TILECAST_MSIX_PFX_PASSWORD`, `TILECAST_MSIX_PUBLISHER`                                                     | Windows                                                                     |

A missing required secret fails that platform build. The ML-DSA-65 secret is
only required for releases above the pinned cutoff; the signer refuses to
fall back to Ed25519. The public key must equal the key in
the repository. A build never prints a secret and never writes one outside the
runner temporary directory.

## Resuming a release

Dispatch the same version again to resume. The result depends on the state of
the release:

| State          | Action                                                                                                                                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No release     | Builds everything.                                                                                                                                                           |
| A draft exists | Downloads the draft. Verifies each platform. Reuses a platform whose manifest, signature, and artifact still verify. Builds the rest. The draft must target the same commit. |
| Published      | Builds nothing. Promotes the aliases that the release still owns. The run must start from the tagged commit.                                                                 |

A draft has no tag until it is published. With immutable releases, GitHub
reports the tag of a draft as `untagged-<hash>` unless the latest write named
the tag. `github_release.py` names the tag in every write to a draft and in the
publish request. A listing can trail a write by a second or two, so a lookup
that finds nothing is tried again for a short time. A draft that shows an
`untagged-` tag was changed by another tool. Delete it and dispatch again.

A reused platform is not rebuilt and not signed again. Its bytes stay as they
are. An asset uploaded by an interrupted run is replaced only in a draft. The
Server image resumes from the digest in the draft inventory, or from a version
tag that an interrupted run published for the same commit. In both cases the
existing build attestation must verify for the digest and commit. A version
tag is immutable.

Dispatch with `publish` off to build and verify the draft without publishing.
A later run with `publish` on resumes from that draft.

## Carrying components forward

A fix for one platform does not rebuild the others. If v0.26.0 shipped Server,
Edge, Windows, and Android, and v0.26.1 fixes only Windows, v0.26.1 builds
Windows and records the rest as **inherited** from v0.26.0. An inherited
component keeps the version, version code, signed manifest, hashes, and assets
that v0.26.0 published. Nothing is copied, relabeled, or signed again, and the
files stay in v0.26.0. The notes of v0.26.1 link to them. Studio already holds
those records from v0.26.0, so it shows the same version and offers no update.

Reuse is the conservative path. A component is carried forward only if all of
these are true. If any is false, it is built, and the plan says which:

| Rule                  | Meaning                                                                                                                                                                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reuse is on           | `reuse_unchanged` is on (the default). Turn it off to build everything.                                                                                                                                                                   |
| A baseline exists     | The previous published release: the previous Stable for a Stable, the previous release of either kind for a Beta. Its tag must be at the commit its inventory records.                                                                    |
| Inputs are identical  | The component's build inputs match the ones its earlier build recorded in `tilecast-release.json`. The inputs are the whole repository tree minus the paths `scripts/release/contract.json` says the component is not built from.         |
| Channel is compatible | A Stable build can go into any release. A Beta build only goes into another Beta, because it is stamped Beta.                                                                                                                             |
| Nothing newer exists  | No published release between the baseline and this one holds a newer build of the component. An older build is never carried past a newer one, so no channel or alias moves backwards.                                                    |
| Assets still verify   | The earlier assets verify today with the server's importer (`tilecast-release-verify`) at the version they were built as. The Server image digest must exist in the registry and carry the version and commit annotations of its release. |

The input rule lists exclusions, not inclusions, so an unlisted path counts. A
new directory, a lockfile, a toolchain pin, or a shared crate forces a rebuild.
`scripts/release/test_release_inputs.py` reads the Cargo, Go, npm, Gradle, and
Docker graphs and fails if an exclusion hides a real input. The input check does
not refresh dependencies that a build fetches without a pin. Turn `reuse_unchanged`
off to rebuild.

The plan (`prepare`) runs `release_reuse.py plan`. `assemble` runs
`release_reuse.py reverify` before it writes anything. If the earlier release was
deleted or its assets changed in between, the release stops. Dispatch it again.
A published release is immutable, but an administrator can delete it. Studio
keeps the records it imported, and cleanup never removes the newest record of a
platform and channel for age alone.

`tilecast-release.json` marks each component `origin` `built` or `inherited`, with
the build `inputs` fingerprint and a `reason`. An inherited component also has
`source` (tag, commit, inventory digest, URL) and the real `versionName`,
`versionCode`, `channel`, and asset hashes. `reuse` records the baseline. A
component is in one state: built, inherited, `unavailable` (with a reason), or
external (iOS is distributed by Apple, the Browser Player is bundled with the
Server).

A Server that is carried forward is the earlier image, byte for byte, at its own
tag. This release publishes no tag of its own version for it, because that would
label an image that reports an older version. Its digest is promoted to the
aliases. `promote-server-aliases.sh` refuses to move an alias to an older version
than it names or to name one version with two images.

A resumed draft keeps a component it already built. A component that the draft
does not hold is planned again. A Server that the draft recorded as built is
resumed by its tag. One that was inherited is planned again.

## Server image attestation

`server-release.yml` attests each published Server digest with
`actions/attest-build-provenance` and `push-to-registry`. The attestation is
an OCI referrer of the digest in GHCR. Tilecast Managed installs a Server
image only when this attestation verifies: the certificate must name
`server-release.yml` on `main`, called by `release.yml`. The workflow signs
only the digest that its build step produces in the current job. It checks
that the version tag points to that digest before it signs. If a run stops
after it pushes the image and before the attestation becomes available, a
resume stops at verification. Investigate the unpublished tag and its
provenance before dispatching another run. If the tag cannot be verified,
choose a new version. The Server workflow exports the image digest and
platforms only after successful provenance verification. Assembly requires
that successful job whenever the Server is selected for build or draft
resume; a digest recorded by a draft is not evidence of verification.
An intentionally inherited Server instead follows the re-verified reuse
plan. Development images from `server-image.yml` are not attested.

## Tilecast Managed packages

`supervisor-release.yml` builds the `tilecast-supervisor` Debian packages for
amd64 and arm64, their SBOMs, and the stamped bootstrap installer, and attests
each file. `release.yml` calls it as the `managed` job when
`deploy/managed/readiness.json` says that releases build Tilecast Managed.
`scripts/release/managed_readiness.py` validates that file; the public site also consumes it.

| Stage           | Effect on a coordinated release                                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `development`   | The release does not build Managed.                                                                                                          |
| `qualification` | The release builds, attests, and verifies the packages and the installer. They are optional assets. Nothing lists or offers them.            |
| `release`       | The files are required in every Stable and Beta release. The package build stops when the production trust anchor is not embedded.           |
| `enabled`       | One maintainer-approved release, the launch record, is the public Tilecast Managed installation. The website offers its bootstrap installer. |

The current stage is `enabled`. `scripts/release/contract.json` lists
the files as the `managed-amd64`, `managed-arm64`, and `managed-installer`
components. `release_assemble.py` makes them required only from the `release`
stage. `managed_release.py` verifies the package metadata, the SBOMs, and the
attestations before publication, on the draft, and on the published release. A
resumed release reuses the Managed files of the draft only when all of them
verify. The attestations must identify the coordinated release commit on
`main`.

After a release, the coordinated workflow dispatches the protected Managed
TUF signing workflow. `scripts/release/managed_inventory.py` writes the
proposed targets; the maintainer approves signing, then the distinct
freshness job publishes through the existing Pages deployment. See
[`tilecast-managed-release-trust.md`](tilecast-managed-release-trust.md).

### Launch gates

`managed_readiness.py check` evaluates twelve gates for one published release.
It reads only evidence files: the release inventory, the Managed verification
report, the trust anchor, the Server provenance report, the CI report, the Lima
qualification results, the security review, and the maintainer approval. Each
gate needs positive evidence for the release commit and the artifact digests. A
missing file, a skipped or blocked scenario, or evidence for another commit
fails the gate. The `docs-accessibility` gate needs passing `Documentation`,
`Studio browser validation`, and `Studio accessibility` checks.

Only a maintainer moves the stage. A move to `enabled` also adds the launch
record. A qualified launch requires a passing gate report. An explicit `maintainer-approved` decision records the reason, supported platforms, approving maintainer and qualification record instead; it does not pass or change any qualification gate. The current evidence is in
[`tilecast-managed-phase7-qualification.md`](tilecast-managed-phase7-qualification.md).

In the `release` stage, the optional `earlyAccess` record pins an immutable
Stable installer by version and SHA-256. The website offers that installer
separately at `/install-managed-preview.sh` for test hosts. The production
bootstrap requires an approved launch record. Remove the early-access record when the stage
changes to `enabled`.

## Server image aliases

| Alias    | Names                                                    |
| -------- | -------------------------------------------------------- |
| `stable` | The newest published Stable release                      |
| `latest` | The same image as `stable`. It is a compatibility alias. |
| `beta`   | The newest published release of either kind              |

`scripts/release/release_plan.py` decides these rules. An alias moves only to
the newest release that it tracks, so an alias never moves backwards. The rules
for publication are:

- A Stable release must be newer than every published Stable release.
- A Beta release must be newer than every published release.
- A resumed release moves an alias only when it is still the newest.

A Stable hotfix for an older line moves `stable` and `latest`. It does not move
`beta` while a newer Beta exists.

The aliases move after the release is published. The promotion uses the digest
that the published inventory records, never the version tag, and never a build.
Only `stable`, `latest`, and `beta` can move, and only a Stable release can move
`stable` and `latest`. A failed or incomplete release never moves an alias.

A Stable release can replace the legacy `latest` image with version annotation
`main`. This image came from before coordinated releases.
An alias naming a Development build with no comparable release version can
move to a published release. The image being promoted must itself carry a
coordinated release version, never a Development build version.

If alias promotion failed after publication, run **Promote Server image aliases**
from `main` with the published release version (without the leading `v`). It
resolves the recorded digest and only the aliases still due; it does not rebuild
or republish the release.

## Player update discovery

Tilecast Server reads the published GitHub Releases of `gbyo/tilecast`, and no
other repository. It imports each release in these steps:

1. It lists up to five pages of 100 releases. A Server release or a WPE release
   cannot hide a Player release.
2. It finds each player release a GitHub release carries. These are the Android
   pair, an Edge envelope for each architecture, a Windows envelope for each
   architecture, and the legacy Electron Linux pair. A release with none of them
   is ignored. It is not an error.
3. It verifies each one on its own. The signature, the names, the version, the
   channel, and the artifact size must agree. A problem in one family never
   hides another family.
4. It stores each verified one. The database key is the GitHub release ID, the
   family, and the architecture. The tag and the version code are unique for a
   family and architecture.
5. It records each rejected asset. Studio shows the first reason as the last
   check status, with the prefix `Rejected release asset:`. The server writes
   every reason to its log. A rejection is not a failed check. The server keeps
   the stored ETag, so an unchanged release list is not downloaded and verified
   again. An incomplete download is a plain error, and the next check reads the
   releases again.

A release that is complete in the database is not downloaded again. An optional
family that is absent does not stop the family that is present.

The record ID of an Android release stays `uuid5("github:<release id>")`. A
release that an earlier version imported keeps its row. No migration is
required.

## Releases that shipped earlier

| Release line          | Behavior                                                                                            |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| `player-v*` (Android) | Import as before. Their `versionCode` values (46 and lower) are below every unified code.           |
| `player-linux-v*`     | Import as before for recovery. Legacy Linux is retired; no new releases are published on this line. |
| `edge-v0.*-preview.*` | Import as before. The legacy code rule applies to them.                                             |
| `server-v*`           | None exists. The tag trigger is removed.                                                            |
| `wpe-*` releases      | Replaced by GHCR. See [WPE WebKit prebuilds](#wpe-webkit-prebuilds).                                |

The old tag triggers for `player-v*` and `server-v*` are removed. A new tag with
those names does nothing. Download links to existing release assets continue to
work.

### Edge 0.2.1 and older need the bridge

The shipped Edge versions are `0.1.0`, `0.2.0`, and `0.2.1` (the tags are
`edge-v0.1.0-preview.1`, `edge-v0.2.0-preview.2`, and `edge-v0.2.1-preview.1`).
The update helper that is installed on such a screen runs the whole update: it
verifies the envelope, stages the archive, and activates the release. In
`edge-release::envelope`, it requires `version_code(versionName) ==
versionCode` with the legacy formula. A unified release has `core * 100 + slot`,
so the helper refuses every one of them with `release_manifest_invalid`. The
screen keeps running its release. No version of the unified scheme can pass that
check, because the legacy code of `0.26.0-beta.1`, `0.26.0-beta.2`, and `0.26.0`
is the same number. **Every Edge screen that runs `0.2.1` or older needs the
bridge. None can update directly.**

The bridge is an Edge-only release with a name those helpers accept, `0.2.2`
(code 2002, Beta channel, tag `edge-v0.2.2-preview.1`), built from a commit that
carries the new helper. It uses the layout of every Edge preview. The shipped
helper installs it. The helper inside it knows both rules and installs
`0.26.0-beta.1` and `0.26.0`.

`edge-bridge-release.yml` builds it. It publishes nothing unless `publish` is on:

1. `edge_bridge.py identity` accepts only a valid version below `0.26.0` that is
   newer than every Edge preview, with a new tag.
2. `edge-release.yml` builds both architectures with `bridge` on. This stamps
   only Edge (`stamp_version.py --edge-only`).
3. `tilecast-release-verify --bridge` checks both architectures as the server
   imports them. `edge_bridge.py verify` checks that the release is exactly the
   Edge assets and checksums.
4. `legacy_oracle.py assets` checks out the shipped `edge-v0.2.1-preview.1` tag,
   adds one test module to its update helper, and runs the **shipped helper's own
   state machine** over the real published preview and the real bridge: stage,
   activate, confirm. If it refuses, nothing is published.
5. The draft is created as a pre-release, read back, and verified again. Publishing
   is a separate job and is never "latest".

`legacy_oracle.py path` runs the whole cross-version path on synthetic releases
in about half a minute: the shipped helper refuses every unified release,
installs the bridge, and confirms it. Then this branch's helper reads the layout
and the transaction record the shipped helper left, installs the unified Beta,
and then the unified Stable. `bridge_path_tests.rs` also covers a failing
candidate (safe mode, no server, no evidence, silent daemon) which rolls back to
the bridge, an interruption at every activation point, a forged or altered
envelope, and a Beta of a version that is already Stable.

What an operator does, with several screens:

1. Publish the bridge (see [First release after this change](#first-release-after-this-change)).
2. In Studio, deploy the bridge to one screen that runs `0.2.1` or older. Wait
   until it confirms and plays. A failed update rolls back by itself.
3. Deploy the bridge to the rest of those screens in groups.
4. Wait at least a minute after a screen confirms the bridge. The old helper
   process exits after a minute without a request. A unified deployment sent
   sooner can reach it and fail with a `release_manifest_invalid` refusal. The
   screen keeps the bridge. Send the deployment again.
5. Deploy `v0.26.0-beta.1` (or Stable) to the screens that run the bridge. A
   screen that runs `0.2.2` or later needs nothing more for future unified
   releases.

A failed bridge does not strand a screen. The old helper arms its guard before it
changes anything, so a candidate that does not confirm in ten minutes, or does not
start after a power loss, is rolled back to the installed release. Signatures are
always verified with the Tilecast update key. Pairing and configuration live in
the state directory, which the helper does not change. A newer state schema is
migrated by the new daemon and refused by an old one, and the helper reports that
refusal.

Not verified in this change: the shipped helper on real systemd (`legacy_oracle.py`
uses the helper's in-memory host), the bridge on real hardware, and the aarch64
build against the shipped helper. The workflow runs the oracle for x86_64.
Android screens need no bridge: Android compares only the `versionCode` integer,
and every unified code is larger.

### Edge system unit bootstrap

The updater that starts a transaction controls activation. A release with the
fixed-list updater cannot install an unfamiliar unit during that activation.

1. Build and publish a normal coordinated release with
   `apps/edge/release/updater-compatibility.txt` set to `bootstrap`. Choose a
   version newer than every published release with a fixed-list updater. This
   release installs the manifest-driven updater and uses the update format the
   older helper can read. Confirm it on a canary before rollout.
2. Record that published Edge version in `updater-compatibility.txt` before
   the next coordinated release. The build signs it as
   `minimumUpdaterVersion` in the release manifest and update envelope. The
   version must be lower than the candidate's version. The legacy version-code
   bridge keeps its legacy format.
3. Run the Server from the bootstrap release or later before you import a
   follow-up Edge release. Deploy it to screens after they confirm the bootstrap.
   Studio reports the prerequisite in deployment preview and creation. Edge
   checks it again before download, staging, and activation. It retries briefly
   if the socket still has the helper that confirmed the bootstrap running.

See the [Edge update threat review](tilecast-edge-update-threat-review.md#45-system-files)
for the signed system file rules and rollback behavior.

## WPE WebKit prebuilds

The private WPE WebKit build takes about two hours. `wpe-prebuild.yml` builds
it once for each combination of the pinned WPE version, the normalized builder
inputs, and the architecture. It publishes the result to GHCR.

| Property    | Value                                                                                 |
| ----------- | ------------------------------------------------------------------------------------- |
| Repository  | `ghcr.io/gbyo/tilecast-wpe`                                                           |
| Tag         | `<wpe version>-<inputs key>-<arch>`, for example `2.54.0-7560c6d0974d040b-x86_64`     |
| Type        | OCI artifact, `application/vnd.tilecast.wpe-prebuild.v1`. It is not a runnable image. |
| Content     | One `application/x-tar` layer                                                         |
| Annotations | Architecture, inputs key, tar SHA-256, WPE version, source commit, creation time      |
| Provenance  | A build provenance attestation for the tar, and one stored beside the registry object |

A tag is published once. `publish-wpe-prebuild.sh` never replaces a tag. The
inputs key ignores comments and whitespace in the builder files, so a comment
edit does not invalidate a prebuild.

The Edge release build gets WebKit in three tiers and falls back from one to
the next:

1. The GHCR prebuild. `fetch-wpe-prebuild.sh` pulls it and checks that the
   manifest is this build's prebuild, that the layer hashes to its digest, and
   that the tar has a build provenance attestation from `wpe-prebuild.yml`.
2. The Actions cache.
3. A compile from source.

A missing prebuild or a prebuild that fails a check slows a release. It never
changes what ships.

The jobs that publish need `packages: write`. The jobs that pull need
`packages: read`. A package that is linked to a public repository is public.
After the first publication, confirm in the package settings that
`tilecast-wpe` is linked to this repository.

### Backfill and cleanup

The WPE prebuilds were published as GitHub Releases named `wpe-<version>-<key>-
<arch>`. They move to GHCR in two reviewed steps. Neither step runs
automatically.

1. Run `wpe-backfill.yml`. It starts with `dry_run` on. For each old release it
   checks the SHA-256 that GitHub records, the SHA-256 in the notes, and the
   attestation. It publishes the tar to GHCR under the old build's own inputs.
   It never replaces a tag. Run it again with `dry_run` off.
2. Run `wpe-release-cleanup.yml`. It starts with `dry_run` on. It checks that no
   file in the repository reads an old release URL. For each old release it runs
   `migrate-wpe-prebuild.sh check`, which requires GHCR to hold exactly that tar.
   It deletes a release and its tag only when `dry_run` is off and `confirm` is
   `delete-wpe-releases`.

## Removed automation

`publish-linux-player-package.yml` published `@gibsonmb71/tilecast-player-linux`
to the npm registry of GitHub Packages. It ran by manual dispatch. One run
exists, on 2026-07-20. No document, script, or workflow in the repository
installs the package, and the Player ships as an AppImage. The workflow is
removed. The versions that are already published stay in the registry. The
package is still the name of the workspace in `package.json`. Restore the
workflow only if a consumer appears.

## Procedures

### Cut a Beta

1. Merge the changes to `main` and wait for the checks to pass.
2. Dispatch `Tilecast Release` from `main` with `version` set to `0.26.0-beta.1`.
3. Read the job summary. It shows the draft notes.
4. Check the draft in the GitHub Releases page. It is published when the run
   ends, unless `publish` is off.

### Promote to Stable

Dispatch with `version` set to `0.26.0`. The release is a new build from the
commit that you dispatch from. It is not a rename of the Beta.

### Release a hotfix for one platform

Dispatch the next version, for example `0.26.1`, from the commit with the fix.
Read the plan in the `prepare` job: it lists, for every component, whether it is
built or inherited, and why. Turn `reuse_unchanged` off to build everything. See
[Carrying components forward](#carrying-components-forward).

### Promote the aliases of a published release

If the `promote` job of a published release failed, a resume of `release.yml`
must start from the tagged commit. That commit has the promotion script as it
was at release time, so it cannot use a fix that main has since received. Run
`promote-server-aliases.yml` from main instead, with the release version. It
reads the published release, decides the due aliases with `release_plan.py`,
and runs the same promotion script from main. It builds nothing and publishes
nothing. An alias never moves backwards. A second run moves nothing.

### Resume or recover

Dispatch the same version. Use the table in [Resuming a release](#resuming-a-release).
If a draft is wrong, delete the draft in GitHub and dispatch again. Never delete
a published release. A published release is immutable. Publish a new version.

### Verify a release you downloaded

```sh
gh release download v0.26.0 --repo gbyo/tilecast --pattern SHA256SUMS --pattern 'tilecast-*'
sha256sum -c SHA256SUMS --ignore-missing
```

### First release after this change

Do these steps in order:

1. Run `wpe-backfill.yml` with `dry_run` on, then off.
2. Pull one prebuild, for example `oras manifest fetch ghcr.io/gbyo/tilecast-wpe:2.54.0-7560c6d0974d040b-x86_64`.
3. Confirm that the `tilecast-wpe` and `tilecast-server` packages are public and
   linked to `gbyo/tilecast`.
4. Run `wpe-release-cleanup.yml` with `dry_run` on and read the result. Then run
   it with `dry_run` off and `confirm` set.
5. If Edge screens that run `0.2.1` or older are deployed, dispatch
   `Tilecast Edge Bridge Release` with `0.2.2`, then publish it, and move those
   screens through it. See [Edge 0.2.1 and older need the bridge](#edge-021-and-older-need-the-bridge).
6. Dispatch `Tilecast Release` with `0.26.0-beta.1`.
7. After a Beta period, dispatch `0.26.0`.

## Failure modes

| Symptom                                              | Cause and action                                                                                                  |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `must be newer than the newest published`            | The version is not newer. Choose a higher version.                                                                |
| `a release tag is never reused`                      | The tag exists and has no release. Resolve the tag by hand.                                                       |
| `Resume it by dispatching from that commit`          | The release is published at another commit. Dispatch from that commit.                                            |
| `a stable release requires every required component` | A required build failed. Read the build job. Dispatch again. The platforms that passed are reused from the draft. |
| `already exists from another build`                  | A Server image with that version tag is from another commit. Choose a new version.                                |
| `unexpected asset` or `does not match the inventory` | The draft changed after assembly. Delete the draft and dispatch again.                                            |
| `no usable prebuilt WPE WebKit`                      | The GHCR prebuild is missing or failed a check. The build falls back to the cache or the compile.                 |


## iOS and iPadOS: Xcode Cloud

The release workflow starts a separate Apple-hosted archive after the GitHub
release is published. Draft-only releases do not start an Apple build. The
App Store remains independent: Apple approval and availability are not release
asset requirements, and a failed Apple job does not undo publication or stop
Server alias promotion.

One-time configuration:

1. In App Store Connect, configure an enabled Tilecast Xcode Cloud workflow with
   a manual tag start condition covering coordinated release tags, an iOS
   archive action with App Store Connect distribution, and the desired internal
   TestFlight post-action. Leave automatic tag triggers off for this workflow
   so GitHub is the sole dispatcher. Keep the installed Xcode Cloud GitHub App
   connected for Apple's commit checks. App Review submission stays manual.
2. Create a team App Store Connect API key with the least role that can manage
   Xcode Cloud build runs. Add its key ID, issuer ID and raw .p8 contents as
   `ASC_API_KEY_ID`, `ASC_API_ISSUER_ID` and `ASC_API_PRIVATE_KEY` secrets in the
   GitHub `release-ios` environment. Restrict that environment to main.
3. Set `XCODE_CLOUD_WORKFLOW_ID` and `XCODE_CLOUD_REPOSITORY_ID` in that
   environment to the App Store Connect API resource IDs (not GitHub IDs).
   Discover them using Apple's /v1/ciProducts, /v1/ciProducts/{id}/workflows
   and /v1/ciProducts/{id}/primaryRepositories endpoints. Confirm the workflow
   belongs to Tilecast and has the intended archive/distribution settings.
4. Set the repository variable `XCODE_CLOUD_ENABLED=true` once the configuration
   is ready. Until then the coordinated release skips the iOS job.

The dispatcher resolves the exact published tag in Apple's SCM index, verifies
the build commit against GitHub, reuses an existing matching build and polls
its status. The post-clone script sets the marketing version from the release
tag (v1.7.0 or v1.7.0-beta.1 becomes 1.7; v1.7.1 becomes 1.7.1); Xcode Cloud
still supplies build numbers. Stable and Beta builds use the same numeric
marketing version for a release line. Configure internal TestFlight delivery
in Apple; this integration never submits for review or publishes an App Store
version.

For an independent retry, run **iOS and iPadOS release** on main and enter the
published tag. Existing pending or successful builds are reused. To retry a
terminal failed build, enable `retry_failed`. If a POST request had an ambiguous
network failure, check Apple's build list before retrying; no POST is replayed
automatically. An old tag must already contain the post-clone version-stamping
script; otherwise verify the archive's marketing version manually.

## Tests

| Test                                                                                           | Covers                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `go test ./internal/updates ./internal/version ./cmd/tilecast-release-verify` in `apps/server` | The version rule, discovery of every family, independent failure, repeat imports, duplicate detection, channel mapping, pagination, the verify command                   |
| `cargo test -p edge-release -p tilecast-windows`                                               | The version rule and the channel agreement on a screen                                                                                                                   |
| `python3 -m unittest discover -s scripts/release`                                              | The version rule, stamping, planning, aliases, contract, assembly, resume, carrying components forward, the build-input rules, the bridge tooling, and the GitHub client |
| `python3 apps/edge/release/legacy_oracle.py path`                                              | The shipped 0.2.1 helper and this branch's helper on the whole preview, bridge, Beta, Stable path (needs the tag and cargo)                                              |
| `cargo test -p tilecast-edge-update bridge_path`                                               | This branch's helper on the same path, failures, and rollbacks                                                                                                           |
| `python3 -m unittest discover -s release` in `apps/edge`                                       | The WPE publish, fetch, and migration scripts                                                                                                                            |
| `node --test scripts/ci/contracts/*.test.mjs`                                                  | The structure of the release workflows                                                                                                                                   |
