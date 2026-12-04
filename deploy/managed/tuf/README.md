# Tilecast Managed signing and recovery

**Production root initialized; first signed release pending.** All public release state, policy, tooling, and
workflows live in `gbyo/tilecast`. The public `managed-tuf` branch contains
only signed TUF metadata and content-addressed JSON targets. The existing
docs workflow includes it at `https://tilecast.org/managed-tuf/`; it does
not create another Pages site. No separate repository, custom App,
separate DNS record, KMS, or paid signing service is needed.

The reference libraries are pinned in `uv.lock`: python-tuf 7.0.1,
securesystemslib 1.6.0 and cryptography 50.0.1. They implement the metadata
format, signatures and hashes. The Tilecast script implements release
policy and static publishing; it is tested against the actual Go client.
This replaces tuf-on-ci's separate-repository/offline-release ceremony
before a production root is distributed.

All five keys use ML-DSA-65 (NIST FIPS 204), with the TUF
[TAP 21](https://github.com/theupdateframework/taps/blob/master/tap21.md)
scheme `ml-dsa-65/1`. The number of keys, passphrases, environments and
approval steps is unchanged. We use the upstream signature implementations,
not a Tilecast-specific signature format. Do not reuse earlier experimental
Ed25519 keys for the production anchor. The production trust policy rejects
other schemes. Existing test repositories need to be regenerated if they use
the old signing tools; an active repository must never be reset.

## One-time setup (historical procedure)

The production root is initialized. Do not run this procedure again for the
active repository. Use the recovery and rotation procedures below instead.

Use a trusted computer, an up-to-date GitHub CLI, Git, jq and uv (Python
3.12). Run at the root of a fresh checkout of main. **Do not generate or
upload production keys on an Actions runner, in chat, or in the checkout.**

1. Generate three encrypted offline root keys and two CI keys. Root keys
   may be generated separately on trusted offline computers; collect only
   their public PEM files for root creation. The example stores the copies
   in one directory temporarily for a solo maintainer. Save each root
   private key with its unlock information in a separate recoverable
   offline backup, e.g. an encrypted removable drive and a password
   manager with an emergency kit. Test that you can unlock at least two
   backups on a clean device.

   ```bash
   KEYDIR="$HOME/tilecast-managed-keys"
   for key in root-1 root-2 root-3 release online; do
     uv run --directory deploy/managed/tuf --locked python repository.py keygen "$KEYDIR" "$key"
   done
   uv run --directory deploy/managed/tuf --locked python repository.py root "$KEYDIR" "$KEYDIR/1.root.json"
   # Review the public keys and role policy against roles.json before signing.
   for key in root-1 root-2; do
     uv run --directory deploy/managed/tuf --locked python repository.py sign-root "$KEYDIR/1.root.json" "$KEYDIR/$key.pem"
   done
   uv run --directory deploy/managed/tuf --locked python repository.py verify-root "$KEYDIR/1.root.json"
   ```

   There are only three offline passphrases. Use long password-manager
   generated values and separate recoverable copies; do not rely on memory.
   The release and freshness PEMs are **unencrypted** solely so GitHub can
   use them without a second secret. GitHub encrypts its environment
   secrets at rest. Keep an offline encrypted recovery copy or replace
   either key using the root threshold if it is lost.

2. Configure the two signing **environment** secrets in the main repository, not
   repository-level secrets. The setup script creates main-only branch
   policies, disables admin bypass, enables immutable releases and checks
   the protections before setting secrets. Its first argument is a
   trusted GitHub username with repository read access who can approve
   signing (prefer someone other than the release initiator). To use
   `gbyo` as the reviewer, normal coordinated releases dispatch the
   signing workflow with the built-in GitHub Actions token. A human
   manual dispatch cannot be approved by that same human when
   self-review prevention is on. For a retry or rotation use the
   **Managed TUF freshness renewal** workflow with `request_signing`
   checked; it dispatches a signing request using the native token. A
   second trusted reviewer is stronger protection. A single GitHub administrator is **not** an
   independent security boundary.

   ```bash
   bash deploy/managed/tuf/configure-github.sh gbyo "$KEYDIR"
   ```

   Verify [environment settings](https://github.com/gbyo/tilecast/settings/environments):
   - `tuf-release`: main only, required reviewer, prevent self-review,
     no administrator bypass; `TUF_RELEASE_PRIVATE_KEY`.
   - `tuf-online`: main only, no reviewer (unattended renewal),
     no administrator bypass; `TUF_ONLINE_PRIVATE_KEY`.
   - `release-publish`: main only, no reviewer, no administrator bypass;
     `RELEASE_IMMUTABILITY_READ_TOKEN` for the pre-publication settings check.
     Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new)
     scoped to **only** `gbyo/tilecast`, repository **Administration: read**
     and mandatory Metadata: read, with an expiry you can monitor. No write
     permissions or signing access. Save it interactively:

     ```bash
     gh secret set RELEASE_IMMUTABILITY_READ_TOKEN --repo gbyo/tilecast --env release-publish
     ```

     If this token expires or is revoked, the next Managed release stays a
     verified draft until you replace it. Existing installations and
     unattended metadata renewal are unaffected. No custom App is needed.

   - `github-pages`: retain the existing main-only production
     deployment, no second Pages deployment.
   - [Rulesets](https://github.com/gbyo/tilecast/settings/rules): require
     review and passing checks on main, explicitly review workflow and trust-policy
     changes (the generated CODEOWNERS currently covers plugins only); forbid deletion and force pushes of
     `managed-tuf`. **Do not require PRs or signed commits on
     `managed-tuf`** unless you provide an appropriate automation rule:
     the native token makes ordinary fast-forward commits there. Do not
     grant the token administration privileges.
   - Enable immutable releases before building 1.6.0. The workflow checks
     the effective setting immediately before publishing, checks the actual
     published release again, and independently refuses to sign a mutable
     release. Do not change the repository setting during publication.
   - Keep two account recovery methods and an offline GitHub recovery-code
     backup. For meaningful independent approval, add a trusted second
     maintainer. Do not disable self-review protection to get a run unstuck.

3. Initialize the orphan branch, which contains **only** the signed public
   root; then open a PR embedding that exact root and the URLs. This is
   deliberately a separate, reviewed activation. The helper refuses to
   overwrite or recreate an existing branch.

   ```bash
   gh auth setup-git
   bash deploy/managed/tuf/bootstrap-branch.sh "$KEYDIR/1.root.json"
   git switch -c managed-trust-anchor
   cp "$KEYDIR/1.root.json" apps/supervisor/internal/release/trust/root.json
   jq '.repository | {metadataUrl,targetsUrl}' deploy/managed/tuf/roles.json \
     > apps/supervisor/internal/release/trust/repository.json
   python3 scripts/release/managed_readiness.py trust
   ```

   Set `status` in roles.json to `active`, move Managed readiness to
   `release` only in the reviewed activation PR (which requires the
   production anchor). Never set `enabled` without a passing launch
   report. Commit **only public metadata and configuration**, review and
   merge. Back up the public initial root and branch history. Do not
   commit either private CI or root key, and remove unencrypted local CI
   key copies after confirming GitHub secret setup and encrypted backup.

## Normal releases

- Run the existing coordinated release workflow from main. When Managed is
  required, it publishes a verified, immutable release then dispatches
  `managed-tuf-release.yml` with the version.
- The preparation job is read-only. It verifies the immutable release,
  tag ancestry, actual Server OCI index and provenance, both Supervisor
  packages, installer and SBOMs with their provenance. It creates inventory
  and channel proposals using the release's approved service pins and
  existing version planner. Review the proposal and release assets, then
  approve the environment deployment.
- The protected job signs targets; the separate unattended freshness job
  signs snapshot and timestamp, checks the result with the actual
  Supervisor client, and pushes a fast-forward public state commit.
  Both writers use the same max-queue concurrency group so scheduled
  freshness runs cannot replace a pending publisher. Stale signed
  candidates still fail safely and need a new signing request.
  It explicitly dispatches the existing Pages workflow, which exports only
  authenticated roots, current metadata and referenced targets. Historical
  snapshot/targets revisions remain in the Git archive for recovery; a
  client interrupted by a deployment can retry with the new timestamp.
  The monitor verifies the served metadata; a GitHub Release alone is not installable.
- Retry a failed signing or Pages run after investigating. Rerunning a
  signing job preserves existing inventory bytes and never moves a channel
  backwards. Never force-push or reset metadata versions.
- Every six hours the freshness job checks and renews snapshot/timestamp
  when due. Weekly it requests protected renewal of targets (30 days
  remaining). The monitor fails well before root, targets or timestamp
  expiry. Enable GitHub Actions failure notifications.

## Recovery (no automatic trust bypass)

| Problem                                   | Recovery                                                                                                                                                                                                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GitHub/Pages/DNS outage, expired metadata | Existing verified deployments remain running; new updates fail closed. Restore the host or Pages workflow. Renew the signed metadata, preserving root history, inventories and versions.                                                                                                   |
| Missing or compromised CI key             | Keep current public metadata. Generate a replacement ML-DSA-65 key outside the checkout. Use two offline root keys to authorize the replacement (below). Replace the relevant environment secret, approve the root/targets signing job, and verify the served result.                      |
| One offline root key is lost              | The other two authorize a fresh replacement root key. Replace only the lost key and keep separate backups.                                                                                                                                                                                 |
| Metadata branch accidentally damaged      | Recover its last intact state from Git history or an offline Git bundle, as a new fast-forward commit; never restart versions at one.                                                                                                                                                      |
| Fewer than two offline keys remain        | Threshold signing is deliberately impossible. Publish a new, independently verified Supervisor package with a new trust epoch and explicitly guide administrators through the recovery below.                                                                                              |
| GitHub account or CI compromised          | Suspend updates, recover the account, audit workflow and release history, revoke exposed credentials, rotate TUF keys offline, and publish a reviewed recovery release. A compromised authorized build can still produce valid attestations; valid provenance does not prove code is safe. |

### Routine or emergency root rotation

Retain the old public keys, including the old root PEMs that still exist.
Use a new private directory for each replacement, then collect the new
public keys together with the unchanged public keys into a second public
key directory with the same five filenames. Read the **latest published**
`N.root.json` from the metadata branch, not merely the embedded initial
root. On the offline computer use:

```bash
# PUBLIC_DIR contains the five intended public keys; OLD_ROOT is N.root.json.
uv run --directory deploy/managed/tuf --locked python repository.py root "$PUBLIC_DIR" "$NEXT_ROOT" --previous "$OLD_ROOT"
# Inspect NEXT_ROOT. Sign with enough OLD and NEW encrypted root keys:
uv run --directory deploy/managed/tuf --locked python repository.py sign-root "$NEXT_ROOT" "$FIRST_ROOT_KEY"
uv run --directory deploy/managed/tuf --locked python repository.py sign-root "$NEXT_ROOT" "$SECOND_ROOT_KEY"
# Add additional signatures if the old and new threshold sets do not overlap.
uv run --directory deploy/managed/tuf --locked python repository.py verify-root "$NEXT_ROOT"
```

Name it `N+1.root.json` (actual integer version) and open a reviewed PR
adding only that file to `deploy/managed/tuf/roots/`. After merge, set only
the replacement CI secrets in their original environments. Dispatch **Managed TUF freshness renewal** with `request_signing`
checked and a blank release version. Review the resulting signing job. The publisher verifies
both old and new thresholds, retains every old root, signs fresh targets,
and publishes new snapshot and timestamp in one commit. Never replace the
embedded initial anchor in a normal rotation. This also renews an
expired root if the old threshold remains available.

### Last-resort administrator recovery

If the root threshold is permanently lost or untrustworthy, there is no
safe automatic replacement. A maintainer makes a reviewed new trust epoch
(new root, new metadata URL namespace, policy and anchor PR; **leave the
old epoch and metadata intact**), publishes an immutable coordinated
Supervisor recovery release, and communicates the reviewed release commit
and package SHA-256 through an independently trusted channel. This
requires an explicit maintainer decision and a new host qualification.
Never repoint old clients to unsigned metadata or automatically clear
their rollback cache.

On each affected host, the **local administrator** independently verifies
the recovery release and build before installing it. The standard Ubuntu/
Debian package upgrade preserves deployments; do not uninstall or purge
Tilecast. On a trusted admin computer with modern GitHub CLI, obtain the
package and bundle from the immutable release:

```bash
# VERSION, ARCH, COMMIT and EXPECTED_SHA256 must come from the reviewed
# incident recovery advisory, not from untrusted metadata or the bundle.
DEB="tilecast-supervisor_${VERSION}_${ARCH}.deb"
gh release download "v$VERSION" --repo gbyo/tilecast --pattern "$DEB" --pattern "$DEB.sigstore.json"
printf '%s  %s\n' "$EXPECTED_SHA256" "$DEB" | sha256sum -c -
gh attestation verify "$DEB" --bundle "$DEB.sigstore.json" --repo gbyo/tilecast \
  --cert-identity 'https://github.com/gbyo/tilecast/.github/workflows/supervisor-release.yml@refs/heads/main' \
  --source-ref refs/heads/main --source-digest "$COMMIT" \
  --deny-self-hosted-runners --predicate-type https://slsa.dev/provenance/v1 --format json \
  | jq -e --arg commit "$COMMIT" 'any(.[]; .verificationResult.signature.certificate |
       .sourceRepositoryIdentifier == "1298598207" and .sourceRepositoryDigest == $commit and
       .buildConfigURI == "https://github.com/gbyo/tilecast/.github/workflows/release.yml@refs/heads/main")'
```

Transfer the verified package to the target host; recheck its SHA-256.
Read the package info and confirm it is a newer `tilecast-supervisor`
package for the host architecture. Make a current data/host backup;
confirm there is no maintenance or package update in progress.
For a normal key outage **do not** move the TUF cache. Only for a
deliberate, independently verified new trust epoch, with the
administrator's consent, stop the Supervisor sockets and service (not
the running containers), move the old
`/var/lib/tilecast/release/tuf` directory to a unique root-only backup,
then run `sudo dpkg -i "$DEB"`. The package starts the Supervisor,
which reconciles the existing installation and uses the new embedded root.
Inspect `tilecast-admin status` and perform a verified update check.
Preserve the old cache, data, and package for incident analysis. If the
new root or package cannot be independently authenticated, stop;
maintain the existing local deployment rather than disable verification.

## Verification

```bash
TILECAST_TUF_GO_TEST=1 uv run --directory deploy/managed/tuf --locked python -m unittest -v test_repository
```

This suite uses disposable local keys, not a rehearsal GitHub repository.
It exercises the exact Supervisor TUF client against the publisher's
static files, verifies tamper rejection, loss and replacement of both CI
keys plus one root key, immutable inventories, channel monotonicity,
thresholds, and freshness/approval concurrency.
