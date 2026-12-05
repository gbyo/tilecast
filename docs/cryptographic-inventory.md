# Cryptographic inventory

Status as of 2026-12-05. Qualification means that a named implementation and
path passed the listed checks. It does not imply that Tilecast has activated
production trust anchors or qualified every platform.

| Trust path                              | Protection and remaining classical dependency                                                                                                                                                                                                                                                                            | Migration gate                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Managed release metadata                | PR #2211 uses ML-DSA-65 for the TUF root, targets, and freshness roles. The production root is embedded in the Supervisor.                                                                                                                                                                                               | Qualify protected publication and host recovery. [Managed release trust](tilecast-managed-release-trust.md)                                                                                                                                                                                                                    |
| Native Player HTTPS and WSS             | PR #2212 prefers hybrid X25519MLKEM768 and tests negotiation and classical compatibility. This protects Tilecast media, control, previews, Watch Live, and updates over the negotiated native connection. Certificates still authenticate endpoints with classical signatures.                                           | Qualify physical devices and real endpoints. Use interoperable public TLS authentication when TLS stacks, CAs, and client trust stores support it. Keep explicit LAN HTTP. [Deployment](deployment.md)                                                                                                                         |
| Browser and third-party media; AirPlay  | Native transport policy cannot set key agreement in browser/WebView connections, direct third-party media, or AirPlay. Edge AirPlay media forwarded from UxPlay to the renderer stays on loopback. Public reverse proxies and tunnel legs negotiate separately.                                                          | Check each actual TLS leg and upstream endpoint. AirPlay and other external protocols depend on their providers; keep trusted presentation networks and do not change protocol compatibility. [Deployment](deployment.md), [Edge AirPlay](tilecast-edge-airplay.md)                                                            |
| Player release metadata                 | PR #2215 implements ML-DSA-65 signing and verification for coordinated release metadata, Server import, Windows and Edge envelopes, and Edge inventories. Historical versions retain Ed25519. Android APK and MSIX package signatures are independent OS trust anchors.                                                  | The separate Player anchor pins 1.6.0 as the classical bridge. Qualify release, update, rollback and recovery on each platform. [Release process](release-process.md)                                                                                                                                                          |
| Managed bootstrap                       | A released installer has useful Sigstore provenance. Its embedded hashes bind the package it runs, which contains the TUF client and anchor. The website convenience script begins with HTTPS trust. OS packages depend on the configured APT repositories.                                                              | Verify the release installer with a trusted verifier before execution. Adopt upstream post-quantum provenance and OS package signing when the complete chain is available.                                                                                                                                                     |
| Container bootstrap and image           | A digest fixes the exact image. Independent verification uses the coordinated GitHub workflow's Sigstore attestation. The convenience script relies on website HTTPS. PostgreSQL and optional Cloudflare images have separate upstream trust.                                                                            | Verify new image digests before changing the pin. Use official upstream provenance with post-quantum roots and signing when supported.                                                                                                                                                                                         |
| Edge bootstrap                          | PR #2215 adds policy-selected ML-DSA-65 verification using Debian 13 system OpenSSL before the migrator runs, with the archive bound by its signed hash and size. An independently installed verifier supports manual bootstrap. The Server-hosted script still requires a trusted copy or secure delivery.              | Qualify full installation and recovery on supported hardware. Obtain the trust anchor and installer independently for an untrusted transport. Preserve manual recovery for earlier signed releases. [Edge packaging](../apps/edge/packaging/README.md)                                                                         |
| Mosaic                                  | Older installations use Ed25519 with trust on first use. Local Go-to-Workers verification and authenticated rotation support ML-DSA-65. Existing retention limits the lifetime of the collector's key binding.                                                                                                           | Qualify Workers CPU and D1 recovery on staging, deploy the collector first, then ship the upgraded Server. [Mosaic operations](mosaic-operations.md)                                                                                                                                                                           |
| Browser Player identity                 | P-256 challenge signatures use a non-extractable Web Crypto private key in IndexedDB. Same-origin storage and possession bind the existing screen.                                                                                                                                                                       | Follow native ML-DSA Web Crypto availability. Qualify supported browser and WebView versions, IndexedDB persistence, and authenticated in-place rotation before enabling it; do not use software polyfills that extract keys. [Chrome status](https://chromestatus.com/release-notes/155), [Browser Player](browser-player.md) |
| Phone setup                             | Version 2 uses draft hybrid HPKE X-Wing (ML-KEM-768 + X25519), HKDF-SHA-256 and AES-256-GCM. The Studio sender and Player receiver use maintained libraries; phone setup is enabled for early rollout.                                                                                                                   | Complete the final specification review, matching library versions, and physical-device qualification. The relay is deployed. [IETF HPKE work](https://datatracker.ietf.org/doc/draft-ietf-hpke-pq/), [Phone setup](phone-setup.md)                                                                                            |
| Passkeys                                | WebAuthn authenticators and credential providers choose the signature algorithms accepted by the relying party. Existing classical credentials continue to authenticate.                                                                                                                                                 | Follow interoperable WebAuthn, COSE and authenticator support. Retain relying-party checks, sign-count handling, and existing credentials. [Passkeys](multi-factor-authentication.md)                                                                                                                                          |
| SSH backup transport and authentication | The Supervisor uses Go SSH for host-key discovery and system OpenSSH for Restic SFTP transfers. Supported Debian 13 OpenSSH offers hybrid ML-KEM/X25519 and sntrup761/X25519 key agreement. The negotiated group also depends on the backup host. The generated Ed25519 client key and pinned host key remain classical. | Verify the real transfer negotiates a hybrid group (OpenSSH `ssh -vv` against the backup host with the same trust settings). Adopt supported post-quantum SSH host and user authentication when interoperable; never weaken host-key pinning or recovery.                                                                      |
| Marketplace and provenance              | Marketplace verifies Sigstore publisher provenance over a pinned package digest. Release attestations also rely on GitHub and Sigstore trust. Classical signing still protects the issuer and logs.                                                                                                                      | Adopt the upstream production roots, attestations, and verifier updates. [Sigstore roadmap](https://blog.sigstore.dev/pqc-sigstore/), [Packages](packages.md)                                                                                                                                                                  |
| OS package and app signing              | Android signing identities, Windows package and timestamp chains, and Apple code and App Store signing are platform trust anchors.                                                                                                                                                                                       | Follow platform signing and distribution support while preserving upgrade identities.                                                                                                                                                                                                                                          |

## Audit disposition (2026-12-05)

- Managed TUF: `apps/supervisor/internal/release/trust/root.json` has five
  ML-DSA-65 keys and two root signatures. The production topology check in
  `scripts/release/managed_readiness.py trust` passes. The publisher's
  `repository.py verify-root` check verifies the root signature threshold.
  The release client imports `go-tuf/v2/metadata/updater` v2.6.0. The v0.7.0
  module is an indirect dependency, not the Managed metadata verifier.
  Production publication and recovery qualification remain separate checks.
- Go TLS: `CurvePreferences` assignments in tracked Go source occur only
  in tests. The Caddy integration test checks both classical and hybrid
  negotiation. Production Go clients leave the group policy unset. The
  network identity probe accepts TLS 1.2 for compatibility with external
  routes. It sends no credentials. The probe regression test checks the
  production HTTP transport against TLS 1.3 hybrid, TLS 1.3 classical, and
  TLS 1.2 classical endpoints. The minimum version is not proof that the
  connection negotiates a hybrid group.
- Rust TLS: the workspace enables `aws_lc_rs` and `prefer-post-quantum` on
  rustls. `player-client` explicitly selects the AWS-LC provider for HTTPS
  and WebSockets. The HPKE library does not select the TLS provider.
- Player signing: the official Player release policy pins a separate
  ML-DSA-65 public key and the 1.6.0 bridge (version code 100600099).
  The production Managed TUF keys do not configure it. Qualify the
  bridge and subsequent release in [Release process](release-process.md).
  Do not delete the legacy key before supported Players have a verified
  migration path. After the bridge is qualified, plan a new trust-policy change that
  rejects historical Ed25519 releases for new installations and deployments.
  Keep historical artifacts immutable. Qualify recovery with authenticated
  local releases and do not permit network downgrades.
- Phone setup: version 2 uses a draft hybrid HPKE envelope and a cross-language
  fixture. The rendezvous ID is additional data, not secret key material. The
  typeable code is a 40-bit locator for a separate public key, with mandatory
  local server-address confirmation, not a cryptographic credential. Version
  1 acceptance is removed. Follow [Phone setup](phone-setup.md) before enabling
  the feature by default.
- JWT and JOSE: the Linux production Go package graphs from
  `CGO_ENABLED=0 go list -deps -json` for the Server and Supervisor entry
  points contain `golang-jwt/jwt/v5`. The standalone modules resolve v5.4.0
  and v5.3.1, respectively. The workspace resolves v5.4.0 for both.
  The Server imports it through WebAuthn attestation and FIDO metadata
  verification. The WebAuthn SafetyNet verifier pins RS256; Tilecast does not
  configure a FIDO Metadata Service provider. The Supervisor imports it
  through the Docker Compose secret detector, which parses tokens without
  using them to authenticate a user. Neither graph contains `go-jose/v4`
  or go-tuf v0.7.0 packages. These module dependencies do not establish a
  Tilecast JWT signing path.
- Android Tink and jose4j: dependency verification metadata lists both
  libraries, but Tilecast does not directly import them in its Kotlin
  source. Confirm the resolved Android release runtime graph before
  classifying the upstream dependency paths.
- Public CA, OS trust, Sigstore and upstream infrastructure remain separate
  authentication dependencies. Hybrid TLS key agreement is not equivalent
  to post-quantum certificate authentication. The Server and Supervisor
  release binaries build with `CGO_ENABLED=0`; their Go TLS implementation
  does not depend on the container OpenSSL version.
- OpenSSL: the Alpine 3.24 and Debian 13 package repositories offer the
  OpenSSL 3.5 series. See the [Alpine package index](https://pkgs.alpinelinux.org/packages?name=libcrypto3&branch=v3.24)
  and [Debian OpenSSL source package](https://packages.debian.org/trixie/source/openssl).
  The Edge bootstrap uses system OpenSSL for signature verification. The
  exact installed libraries in a release image and the actual Cloudflare
  TLS legs still need deployment qualification.

This audit uses general-purpose post-quantum algorithms. It does not claim
CNSA 2.0 compliance.

Argon2id, TOTP, random secrets, symmetric backup encryption, and artifact
digests have separate security roles. The audit leaves these mechanisms in
place. A digest binds bytes to a verified statement. It cannot identify the
publisher of a statement obtained from an untrusted source.

## Rollout order

1. Merge and qualify the hybrid transport and distribution changes without changing
   the accepted local HTTP or classical TLS compatibility policy.
2. Qualify Mosaic collector changes in staging before deploying the Server signer.
3. With the Managed TUF production anchor installed, validate publication
   and recovery using protected release infrastructure.
4. With the separate Player trust anchor installed, qualify and publish the
   1.6.0 Ed25519 bridge. Confirm native Players have reached that bridge
   before publishing the first ML-DSA-65 coordinated Player release.
5. Track platform and ecosystem dependencies in the table. Test negotiated
   protection on each real deployment leg rather than inferring it from the
   presence of an algorithm in a dependency. Explicit local HTTP remains an
   accepted operator risk, not post-quantum protection.
