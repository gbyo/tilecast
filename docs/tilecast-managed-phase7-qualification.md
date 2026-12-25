# Managed Phase 7 qualification

This record tracks the Phase 7 requirements in the
[Managed ADR](adr/tilecast-managed.md#phases): release readiness. Source
inspection is not qualification. A row is `passed` only when the check ran on
the commit that it names. `failed` means that the check ran and did not pass.
`blocked` means that the check could not run here, with the reason. `not run`
means that the harness or this record does not cover it yet.

**Public availability decision (2026-12-11):** The maintainer approved the signed 1.6.0 release for public installation on the eight supported Debian and Ubuntu targets before full qualification. The readiness model is `enabled`. This is acceptance of the outstanding qualification risk, not a passing gate report. No VM, update, adoption, or security test result below was changed. The release installer remains pinned and all existing cryptographic verification stays required.

**Public release change (2026-12-24):** The maintainer approved the signed 1.7.0 release as the public installation on the same eight targets. It replaces 1.6.0. No qualification scenario ran on the 1.7.0 artifacts, and the outstanding qualification risk stays accepted.

The original Phase 7 run below predated the published 1.6.0 release and did not dispatch a release, publish TUF metadata, move image aliases, change the default installer, or submit a catalog package.

## Commits and artifacts

| Item                   | Value                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Code commit            | `42928bf9d` for the VM runs. `7824e7a86` for the Studio and website checks.                                        |
| Artifact build commit  | `7824e7a86`. The Server, Supervisor, and Docker files are identical in the code commit.                            |
| Server image           | `ghcr.io/gbyo/tilecast-server` built locally for arm64, image ID `sha256:14560e44…f3c7a`. It is not in a registry. |
| Supervisor package     | `tilecast-supervisor_0.28.0_arm64.deb`, built with `apps/supervisor/packaging/build-deb.sh`, without SBOM.         |
| Release version in VMs | `0.28.0`, signed by a disposable loopback TUF repository in each VM                                                |
| Qualification host     | Apple Silicon (arm64) macOS with Lima. No amd64 virtualization.                                                    |

## Evidence matrix

### VM qualification

`scripts/qualification/managed/qualify.py matrix` ran every platform in
`deploy/managed/readiness.json` on a clean tree at `42928bf9d`. The results
are in `docs/qualification/managed-phase7/vm/`. Each arm64 guest is a Lima VM
(Apple Virtualization) with a real kernel boot and the distribution's cloud
image: Debian 12 (6.1), Debian 13 (6.12), Ubuntu 22.04 (5.15), and Ubuntu
24.04 (6.8). The results record `release.verified: false`, because the
package and the image are local builds and not a published release. The
launch gates do not accept them as release evidence.

| Platform                                               | Passed | Failed | Blocked | Not run |
| ------------------------------------------------------ | ------ | ------ | ------- | ------- |
| Debian 12 arm64                                        | 25     | 0      | 10      | 5       |
| Debian 13 arm64                                        | 25     | 0      | 10      | 5       |
| Ubuntu 22.04 arm64                                     | 25     | 0      | 10      | 5       |
| Ubuntu 24.04 arm64                                     | 25     | 0      | 10      | 5       |
| Debian 12, Debian 13, Ubuntu 22.04, Ubuntu 24.04 amd64 | 0      | 0      | 40      | 0       |

The amd64 rows are blocked: Lima runs only native guests on this arm64 host,
and QEMU is not installed.

The scenario results are the same on the four arm64 platforms:

| Scenarios                                                                                                                                                                                                                                                                                                         | Result  | Reason                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------- |
| All 13 `install.*` scenarios: clean host without Docker, existing Docker Engine, unrelated containers kept, unsupported host and port conflict refused, unavailable release metadata, noninteractive, interrupted and rerun, setup code, no manual configuration, Studio onboarding, sockets and watchdog, reboot | passed  |                                                                                       |
| `network.local-access`, `network.avahi-discovery`, `network.change-confirmed`, `network.change-rolled-back`, `network.guest-reboot`                                                                                                                                                                               | passed  |                                                                                       |
| All six `trust.*` scenarios: unattested Server image, root rotation, refresh after publish, rollback, tampered target, expired metadata                                                                                                                                                                           | passed  | Against a disposable loopback TUF repository, not the production one.                 |
| `updates.offline-restore`                                                                                                                                                                                                                                                                                         | passed  |                                                                                       |
| `updates.server-update-verified`, `updates.pre-update-backup`, `updates.failed-migration-rolls-back`                                                                                                                                                                                                              | blocked | Needs a published Server image with build provenance and the production trust anchor. |
| `updates.supervisor-package-update`                                                                                                                                                                                                                                                                               | blocked | Needs a signed inventory that lists a newer package.                                  |
| `adoption.container-adopted`, `adoption.player-credentials-kept`, `adoption.detach-and-attach`                                                                                                                                                                                                                    | blocked | Adoption resolves its target from signed release metadata.                            |
| `network.managed-https-public-acme`, `network.cloudflare-tunnel`, `network.mixed-local-players-remote-studio`                                                                                                                                                                                                     | blocked | Needs a public DNS name and ports, a Cloudflare account, or both.                     |
| `adoption.disaster-recovery-fresh-host`, `adoption.ordinary-restore-refuses-other-installation`, `network.external-proxy`, `network.internet-outage-local-players`, `updates.restic-local-repository`                                                                                                             | not run | The harness does not provide a second host, a proxy, a Player, or off-site setup.     |

Earlier runs on this branch found product defects, which are fixed: a failed
first `init` left its state file, so a rerun resumed an installation that
never started; every restore failed on rows that migrations seed; an image
missing from the registry was not reported as missing provenance; and a
resumed installation could finish without a setup code. The runs of this
record found three harness defects, which are fixed: the restore check read
the playlist page as an array, the reboot check did not wait for systemd, and
the watchdog check depended on `NRestarts`.

One finding stays open. The two socket units have
`PartOf=tilecast-supervisor.service`. On Debian 13 (systemd 257), a watchdog
restart of the Supervisor also stops and starts the sockets, and
`RemoveOnStop=yes` removes their paths for that moment. Connections queued
during the restart delay are dropped. The Supervisor returns within ten
seconds of the timeout on every platform.

### App platform definitions

`scripts/qualification/catalog/run.mjs` renders each definition, starts it
with Docker Compose, and checks it. The results are in
`docs/qualification/managed-phase7/catalog/`. The Server image of Tilecast
1.5.0 is amd64 only, so it ran under emulation on the arm64 host.

| Definition | Commit      | Result  | Scenarios                                                                                                                                                                                             |
| ---------- | ----------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CasaOS     | `fcb7aad7c` | passed  | Renders, no Docker socket, no published database, starts healthy, Server answers, data owned by the Server user, generated credential (mode 0440, 64 hex characters), restart keeps the installation. |
| Runtipi    | `fcb7aad7c` | passed  | The same, except the generated credential, which Runtipi creates from its `random` form field.                                                                                                        |
| Umbrel     | `fcb7aad7c` | passed  | The same, except the generated credential, which umbrelOS derives with `derive_entropy`. The `app_proxy` service is removed, because it exists only on umbrelOS.                                      |
| Portainer  | none        | not run | Not provided. A Portainer template cannot generate a credential for each installation. See `deploy/catalog/README.md`.                                                                                |

The definitions did not run on CasaOS, Runtipi, or umbrelOS. Installation,
updates, and removal through those platforms are not qualified. These
historical smoke results do not qualify the current definitions: the pinned
1.5.0 Server lacks setup-code support. All catalogs remain blocked and their
Server listeners are container-local. Umbrel also needs arm64. The harness
now uses a unique project and data directory and publishes no ports; the new
isolation and protected setup requirements must pass before submitting.
`scripts/ci/contracts/catalog-packages.test.mjs` checks the
definitions against `deploy/catalog/release.json` and
`deploy/docker/compose.yml` in CI.

### Accessibility

Both suites use `@axe-core/playwright` 4.14.0 with the WCAG 2.2 A and AA rules.

| Suite                                  | Commit      | Result | Coverage                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------- | ----------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Studio (`e2e/accessibility`), Chromium | `7824e7a86` | passed | 18 tests. First-run setup with a setup code, a wrong code, and a password mismatch; restore during setup to the typed confirmation; System overview, network, updates, backup and restore, email, and diagnostics in light and dark themes and at 375 px; the network change wizard; the update review dialog; a running adoption and update; a Supervisor that does not answer; all nine languages without raw keys. |
| Website (`e2e/docs-site`)              | `7824e7a86` | passed | 24 tests with the site tests, in Chromium, WebKit, and a mobile profile. Installation pages, the app platform page, and the Managed guide in light and dark themes; the Setup Advisor with the keyboard.                                                                                                                                                                                                              |
| Locale parity (`locales.test.ts`)      | `7824e7a86` | passed | 195 tests: every Studio language has the keys of English.                                                                                                                                                                                                                                                                                                                                                             |

The Studio suite uses a real Server, PostgreSQL migrations, and a setup code
file. Only the Supervisor routes are replaced, with values typed by the API
contract. It did not run on a Managed host, with a screen reader, or in
Firefox or WebKit. The checks found these defects, which are fixed:

- light `muted-foreground` text was below 4.5:1 on muted, sidebar, and
  selected surfaces;
- destructive buttons were below 4.5:1 at rest and on hover;
- the breadcrumb list contained `span` elements;
- the sidebar account button had a name without its visible text;
- Settings pages had a second `main` landmark;
- the network change wizard left focus on the page body when it opened and
  when it closed.

Other Studio pages outside these journeys still nest a second `main`
landmark.

### Other checks

These ran on `59a3cef01` or on `7824e7a86`. Neither commit changes the code
that these checks cover after that commit.

| Check                                                                      | Result                                                                                                                     |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Supervisor `go test ./...`                                                 | passed (21 packages)                                                                                                       |
| Server `cmd`, `backup`, `auth`, and `httpapi` tests with PostgreSQL 18     | passed                                                                                                                     |
| Release scripts: readiness, release, inventory, installer, assemble, reuse | passed (151 tests)                                                                                                         |
| CI contracts and `affected.mjs`                                            | passed (116 and 52 tests)                                                                                                  |
| Studio lint, typecheck, and build                                          | passed                                                                                                                     |
| Studio Vitest                                                              | passed (323 files, 3675 tests)                                                                                             |
| Studio i18n and architecture scans of the changed files                    | passed, no new findings. The full i18n scan lists 22 strings in 9 files outside this branch.                               |
| `make docs-check`                                                          | The changed documents pass. It fails on `apps/ios/branding/app-store-header/README.md`, which `main` fixed in `ea43d84f2`. |

## Launch gates

`scripts/release/managed_readiness.py check` evaluates the gates for a
published release. No release exists for this commit, so no gate report
exists. This table gives the state of the evidence that each gate needs.

| Gate                 | State                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `ci`                 | Not run: needs the CI report of a release commit.                                                                         |
| `artifacts`          | Not run: needs a coordinated release that builds the Managed components.                                                  |
| `trust`              | Blocked: the TUF repository, its keys, and the trust anchor do not exist. The anchor in the Supervisor is empty.          |
| `server-provenance`  | Blocked: no published Server image has the Sigstore build provenance attestation yet.                                     |
| `digests`            | Not run: needs a release inventory.                                                                                       |
| `platforms`          | Failed: the VM results are for local builds, not a verified release, and amd64 did not run.                               |
| `install`            | All install scenarios pass on four arm64 platforms with local builds. Needs a rerun on a verified release and on amd64.   |
| `updates`            | Blocked: verified Server and Supervisor updates need a signed release with an attested image. The offline restore passes. |
| `adoption`           | Blocked: adoption needs signed release metadata. Disaster recovery on a second host did not run.                          |
| `docs-accessibility` | The checks pass on this commit. The gate needs them on the release commit.                                                |
| `security-review`    | Not run: needs the maintainers' security review.                                                                          |
| `approval`           | Not run: needs a maintainer approval.                                                                                     |

## Maintainer steps

These steps are outside this repository or need maintainer authorization:

1. Configure the protected main-repository signing environments, immutable
   releases, and the public metadata branch as
   `deploy/managed/tuf/README.md` describes. Hold the offline root ceremony.
2. Embed the production trust anchor in the Supervisor.
3. Publish a coordinated release that attests the Server image. Publish an
   arm64 Server image, or keep arm64 out of the launch.
4. Run the Lima harness against that release on amd64 hosts and on the
   arm64 VMs, plus the scenarios that need a second host, a public ACME
   authority, a Cloudflare tunnel, and an external proxy.
5. Complete the security review.
6. Move `deploy/managed/readiness.json` to `release`, then to `enabled` with
   a launch record, and approve the launch. Decide whether
   `https://tilecast.org/install.sh` changes its default method.
7. Qualify a pinned Server release with protected first-run setup on each
   catalog platform, then submit the CasaOS definition and publish the
   Runtipi custom store if the maintainers approve.
