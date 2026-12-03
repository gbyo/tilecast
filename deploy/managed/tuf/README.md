# Tilecast Managed TUF repository: prepared configuration

This folder prepares the zero-recurring-cost TUF repository that signs
Tilecast Managed releases. Nothing here creates or activates a production
root. The contract is in
[`docs/tilecast-managed-release-trust.md`](../../../docs/tilecast-managed-release-trust.md).

| File         | Content                                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `roles.json` | The signing method, role key counts, thresholds, expiry periods and repository URLs. The readiness gate checks this policy. |
| `failure.md` | The workflow failure issue text for the TUF repository.                                                                     |

The [TUF repository](https://github.com/gbyo/tilecast-tuf) contains the
maintainer instructions, local signing tool, and workflows. Its copy of
`roles.json` must match this file.

## Decisions

- **Tooling:** [tuf-on-ci](https://github.com/theupdateframework/tuf-on-ci)
  v0.21.0, commit `662382a8295b89a9d538390ce8b9bb85b207a93d`. Use its
  signing-event, renewal, and publishing workflows. The adapted online-sign
  workflow uses securesystemslib's `file2` signer. The offline tool uses the
  reference Python TUF and securesystemslib APIs; it does not implement
  cryptography. When updating upstream, keep the main-only environment and
  file-backed signer integration and rerun the integration tests.
- **Repository:** `gbyo/tilecast-tuf`, public, with GitHub Pages as the
  publication host. `tuf.tilecast.org` is the existing Tilecast domain's
  repository host name. A custom domain lets the repository move to another
  host without a new trust anchor.
- **Online signing:** one Ed25519 key in the `tuf-online` GitHub Actions
  environment secret `TUF_ONLINE_PRIVATE_KEY`. The workflow can renew
  snapshot and timestamp but cannot authorize releases. It materializes the
  key in a mode-0600 runner temporary file, outside the checkout, only for
  signing. No cloud KMS, OIDC federation, or paid service is necessary.
- **Offline signing:** three encrypted root key files with a threshold of
  two, two encrypted targets keys with a threshold of one, and two
  encrypted release keys with a threshold of one. Keep keys and backups
  separate and use an offline trusted signing computer. For a solo
  maintainer this protects against individual key loss; it does not
  provide independent human approval or non-extractable hardware custody.
- **Release targets:** `channels/*` and `releases/*` are separate
  delegated roles with the same release keys. This follows the directory
  naming requirement of the pinned signing-event tool. The Supervisor
  reads both paths through normal TUF delegations.
- **Expiry:** timestamp seven days, renew with five days remaining;
  snapshot fourteen days, renew with seven days remaining. The online
  workflow runs every six hours. The longer timestamp window allows
  more time to recover from outages, but increases the freeze-attack window.

## Setup (maintainer approval required)

1. In the public TUF repository, finish the GitHub App configuration
   with `TUF_ON_CI_APP_ID` and `TUF_ON_CI_APP_PRIVATE_KEY`. Install it
   only on that repository. Protect main with pull requests and block
   force pushes; permit the App to bypass the pull request rule for
   online signing. Disable PR creation/approval by the default Actions
   token.
2. Create the GitHub Actions environment `tuf-online`, restrict
   deployment branches to only `main`, and use its environment secret
   `TUF_ONLINE_PRIVATE_KEY` for the generated online PEM. No Google
   Cloud account is required. Never store an offline key in this
   environment or any other CI secret.
3. Configure Pages with source GitHub Actions. The `github-pages`
   environment must allow the `publish` branch. Set
   `tuf.tilecast.org CNAME gbyo.github.io`, configure the Pages custom
   domain and enforce HTTPS.
4. **Rehearsal.** Follow the TUF repository's README with disposable keys
   in a throwaway repository. Publish a test release and check it with
   the actual Supervisor client:

   ```sh
   go run ./cmd/tilecast-tuf-check --trust-root 1.root.json \
     --metadata-url https://OWNER.github.io/REPO/metadata/ \
     --targets-url https://OWNER.github.io/REPO/targets/ \
     --version 0.0.1 --channel stable
   ```

   Run from `apps/supervisor`. Continue only when it passes. Test
   renewal and online key rotation. Never embed a rehearsal root.

5. **Ceremony.** On a trusted offline computer, use the local
   `scripts/signing.py` tool from the TUF repository to generate
   separate encrypted offline keys, verify the key IDs and policy,
   sign the initial roles, and create a signing event. Keep recoverable
   backups of at least two root keys. Only the public keys go into
   metadata. Review the initial signing event and merge only when
   TUF-on-CI verifies it. Online signing publishes the first snapshot
   and timestamp.
6. **Anchor.** In a pull request to this repository:
   - copy `metadata/root_history/1.root.json` from the TUF repository to
     `apps/supervisor/internal/release/trust/root.json`;
   - set `apps/supervisor/internal/release/trust/repository.json` to the
     `metadataUrl` and `targetsUrl` of `roles.json`;
   - set `status` in `roles.json` to `active`.

   `python3 scripts/release/managed_readiness.py trust` must pass. Review
   the key IDs against the ceremony record.

## Publish a release

1. `release.yml` publishes the coordinated release. Nothing is
   installable yet.
2. Write the targets with `scripts/release/managed_inventory.py` from
   the published `tilecast-release.json`, as in the release-trust contract.
3. In the TUF repository create a `sign/release-X.Y.Z` signing event.
   Add `targets/releases/X.Y.Z.json` and replace the channel pointer
   files. Never change a previously published release inventory.
4. Fetch the updated unsigned metadata from the signing event branch.
   Verify the inventory against the published assets and sign each
   changed `channels` or `releases` role locally with a release key.
5. Merge only the verified signing event. The online workflow signs
   snapshot and timestamp. Pages publishes the static repository.
6. Dispatch the Tilecast Managed TUF Monitor with the version and channel.
   Its `tuf.json` artifact is the publication evidence of the release.

## Routine operations and recovery

TUF-on-CI opens offline renewal events before expiry. Review, sign and
merge them using the required role keys. The Tilecast monitor verifies the
published repository with the Supervisor client every six hours and fails
when a role expires within 72 hours. Investigate failure issues immediately.

| Event                                 | Action                                                                                                                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Online signing or publishing stops    | Fix the failure and dispatch online signing on main. Installations continue to run but refuse expired metadata.                                                                                   |
| Online key stolen or lost             | Generate a fresh online key, prepare a root rotation, sign with two root keys, and replace the environment secret just before merging. Dispatch online signing.                                   |
| Targets or release key stolen or lost | Prepare a replacement in the TUF repository, sign the delegating role and affected roles with authorized keys, and publish.                                                                       |
| Root key lost                         | With two remaining keys, replace it in a root signing event and sign with the old and new thresholds. With fewer than two recoverable keys, distribute a new Supervisor package and trust anchor. |
| Hosting or DNS unavailable            | Installations continue to run and refuse new updates. Restore the same host name or move it to another static host.                                                                               |

See the TUF repository's README for the exact local signing and rotation
commands. Do not bypass signature, threshold, expiry, or release
qualification checks to restore service.
