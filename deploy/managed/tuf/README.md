# Tilecast Managed TUF repository: prepared configuration

This folder prepares the TUF repository that signs Tilecast Managed releases.
Nothing here is applied. The repository, the cloud KMS key, the DNS record,
and the root key ceremony need maintainer approval and are done by
maintainers, outside this repository. The contract is in
[`docs/tilecast-managed-release-trust.md`](../../../docs/tilecast-managed-release-trust.md).

| File         | Content                                                                                                                                                                                                                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `roles.json` | The repository, the online signing method, and every role with its signers, threshold, expiry, and signing period. `scripts/release/managed_readiness.py` reads it: a production anchor must have this topology and these URLs, and the file itself must keep the rules of the contract. |
| `failure.md` | The text that tuf-on-ci puts in the issue of a failed workflow. Copy it to `.github/TUF_ON_CI_TEMPLATE/failure.md` in the TUF repository.                                                                                                                                                |

`.github/workflows/managed-tuf-monitor.yml` in this repository checks the
published repository with the Supervisor's own client
(`apps/supervisor/cmd/tilecast-tuf-check`) and the anchor compiled into
`main`.

## Decisions

- **Tooling:** [tuf-on-ci](https://github.com/theupdateframework/tuf-on-ci)
  v0.21.0, from the `tuf-on-ci-template` repository. Its workflows pin the
  actions to commit `662382a8295b89a9d538390ce8b9bb85b207a93d`. Keep the
  template workflows unchanged; upgrade by copying the workflows of a newer
  template release.
- **Repository:** `gbyo/tilecast-tuf`, public, with GitHub Pages as the
  publication host.
- **Host name:** `tuf.tilecast.org`, a CNAME to the Pages site. The
  Supervisor compiles the URLs into every package, so a host name that
  Tilecast controls lets the repository move to another host without a new
  anchor.
- **Online signing:** a Google Cloud KMS key, `EC_SIGN_P256_SHA256`,
  protection level HSM, used only by the online-sign workflow through
  workload identity federation. There is no service account key file.
  Sigstore online signing is experimental in tuf-on-ci and go-tuf does not
  verify it, so do not choose it.
- **Offline keys:** YubiKey PIV keys (`ecdsa-sha2-nistp256`) held by
  maintainers. The signer tool is `tuf-on-ci-sign`.
- **Release targets:** `channels/*` and `releases/*` are in the delegated
  role `releases`. tuf-on-ci signs only top-level files in the `targets`
  role, and the Supervisor reads `channels/stable.json` and
  `releases/<version>.json`. The go-tuf client follows the delegation.
  `TestTufOnCILayoutResolves` in `apps/supervisor/internal/release` builds a
  repository in the published tuf-on-ci layout (versioned metadata,
  hash-prefixed targets, ECDSA P-256 keys, tuf-on-ci custom fields, and this
  delegation) and resolves a release from it.
- **Expiry:** timestamp 2 days, re-signed when 1 day remains; snapshot
  7 days. The online-sign workflow runs every 6 hours, so one day of failed
  runs is tolerated. tuf-on-ci periods are whole days.

## Setup (maintainer approval required)

Do these steps in order. Each one is an external production change.

1. Create `gbyo/tilecast-tuf` from `theupdateframework/tuf-on-ci-template`.
   - _Settings → Pages → Source_: GitHub Actions.
   - _Settings → Environments → github-pages_: deployment branch `publish`.
   - Configure a GitHub App as in tuf-on-ci `docs/GITHUB-APP-SETUP.md`, so
     `main` can require pull requests and `GITHUB_TOKEN` cannot approve
     them. Set `TUF_ON_CI_APP_ID` and `TUF_ON_CI_APP_PRIVATE_KEY`, and
     destroy the local copy of the App key.
   - Copy `failure.md` to `.github/TUF_ON_CI_TEMPLATE/failure.md`.
2. Create the KMS key in a Google Cloud project that only release
   maintainers administer:
   - Key ring `tilecast-tuf`, key `online`, purpose asymmetric sign,
     algorithm `EC_SIGN_P256_SHA256`, protection level HSM.
   - A workload identity pool and provider that accept only the
     `gbyo/tilecast-tuf` repository on `refs/heads/main`.
   - A service account with `roles/cloudkms.signerVerifier` and
     `roles/cloudkms.publicKeyViewer` on that one key.
   - Repository variables `GCP_WORKLOAD_IDENTITY_PROVIDER` and
     `GCP_SERVICE_ACCOUNT`.
3. Add the DNS record `tuf.tilecast.org CNAME gbyo.github.io`, set the
   custom domain in the Pages settings, and enforce HTTPS.
4. Each signer sets up `tuf-on-ci-sign` with a YubiKey as in tuf-on-ci
   `docs/SIGNER-SETUP.md` and `docs/YUBIKEY-PIV-SETUP.md`.
5. **Rehearsal.** Do steps 1 to 4 once more with a throwaway repository and
   a throwaway KMS key. Publish one test release there and run:

   ```sh
   go run ./cmd/tilecast-tuf-check --trust-root 1.root.json \
     --metadata-url https://OWNER.github.io/REPO/metadata/ \
     --targets-url https://OWNER.github.io/REPO/targets/ \
     --version 0.0.1 --channel stable
   ```

   from `apps/supervisor`. Continue only when it passes. Delete the
   throwaway repository and key afterwards. A test root is never an anchor.

6. **Ceremony.** In `gbyo/tilecast-tuf`, run `tuf-on-ci-delegate sign/init`
   and enter the values of `roles.json`: root signers and threshold 2 of 3,
   targets signers and threshold, the online key URI
   (`gcpkms:projects/…/cryptoKeyVersions/1`), and the expiry and signing
   periods of each role. Then run `tuf-on-ci-delegate sign/releases releases`
   to create the delegated role with the paths `channels/*` and
   `releases/*`. Every signer signs with `tuf-on-ci-sign`. Merge the
   signing event pull request. The first snapshot and timestamp are signed
   and published.
7. **Anchor.** In a pull request to this repository:
   - copy `metadata/root_history/1.root.json` of the TUF repository to
     `apps/supervisor/internal/release/trust/root.json`;
   - set `apps/supervisor/internal/release/trust/repository.json` to the
     `metadataUrl` and `targetsUrl` of `roles.json`;
   - set `status` in `roles.json` to `active`.

   `python3 scripts/release/managed_readiness.py trust` must pass. Review
   the key IDs against the ceremony record.

## Publish a release

1. `release.yml` publishes the coordinated release. Nothing is installable
   yet.
2. Write the targets with `scripts/release/managed_inventory.py` from the
   published `tilecast-release.json`, as in the release-trust contract.
3. In `gbyo/tilecast-tuf`, create a signing event branch
   `sign/release-X.Y.Z`. Add `targets/releases/X.Y.Z.json`, and replace
   `targets/channels/stable.json` (and `targets/channels/beta.json` when
   the release moves that channel). Never change an existing
   `releases/*.json`.
4. The signing event pull request lists the changed targets. A `releases`
   signer compares each target with the published release (versions,
   digests, package SHA-256 values) and signs with `tuf-on-ci-sign`.
5. Merge the pull request. The online-sign workflow signs snapshot and
   timestamp, and the publish workflow deploys the repository.
6. Dispatch the _Tilecast Managed TUF Monitor_ workflow with the version and
   channel. Its `tuf.json` artifact is the publication evidence of the
   release.

## Routine operations

- **Re-signing.** `create-signing-events` opens a signing event when an
  offline role enters its signing period (60 days for root, 30 days for
  targets and releases). Sign it before the role expires.
- **Monitoring.** The tuf-on-ci `test` workflow and the Tilecast monitor
  run every 6 hours. The Tilecast monitor fails when a role expires within
  24 hours. A failure issue in the TUF repository or a failed monitor run
  needs action the same day.
- **Adding or removing a signer.** `tuf-on-ci-delegate sign/<event> <role>`,
  then the signers of the delegating role sign. A root change needs the
  threshold of the old and of the new root.

## Recovery

| Event                                       | Action                                                                                                                                                                                                                                   |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The online-sign workflow stopped            | Fix the workflow or the KMS permission and dispatch online-sign. Installations refuse new metadata after the timestamp expires, but keep running the installed release.                                                                  |
| The online key is compromised               | Disable the KMS key version. Create a new version, then run a root signing event that replaces the snapshot and timestamp key. Clients follow the new root.                                                                              |
| A targets or releases key is lost or stolen | Run a signing event of the delegating role (root for `targets`, `targets` for `releases`) that removes the key and adds a new one. A stolen key can sign only until that event is published.                                             |
| A root key is lost                          | The two other root signers sign a new root without it and add a replacement. With fewer than two root keys, no new root can be signed: every installation must install a new Supervisor package with a new anchor. Keep root keys apart. |
| Pages or DNS is unavailable                 | Installations keep running and refuse updates until the repository answers. Restore the host name. A new host behind the same name needs no anchor change.                                                                               |
