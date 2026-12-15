---
name: tilecast-release
description: Prepare or audit Tilecast coordinated Stable and Beta releases, immutable artifacts, update version codes, signed release metadata, CI workflows and release qualification.
---

# Prepare or verify a release

Read [Release process](../../../docs/release-process.md), `scripts/release/contract.json`, [Player updates](../../../docs/player-updates.md), and the current `.github/workflows/release.yml`. Check the exact requested version and current repo state; main Development images are not releases.

1. Determine allowed version/channel, required platforms and artifacts from the release contract. Do not hard-code a past release's platform list. Trace the shared update-version corpus if code/version handling changes.
2. Confirm source revision, required CI, immutable WPE build reference, platform artifacts, digests and signatures using the owning verification scripts. Use `tilecast-signing` for the pinned Player policy, its ML-DSA-65 bridge and subsequent release requirements, Managed TUF and Sigstore verification, and OS signing identities. Keep build validation separate from OS/device qualification. Check what is actually published, not just built.
3. Respect the coordinated workflow and its resume behavior. Platform workflows build artifacts, and the coordinated workflow publishes the release. An existing published release is immutable; a failed run resumes from verified artifacts rather than rebuilding or resigning them. Preserve channel alias promotion requirements.
4. Check Managed release inventory, metadata freshness, immutable artifact publication and launch gates independently of the coordinated release. Verify that installer pins, download links, channel aliases and public install selection refer to the intended release. Update release documentation for actual available features; distinguish platform qualification and early access when they matter to a reader. Preserve compatibility, downgrade protection, and Server/Player mixed-version behavior.

For release code changes run the release-script suite (`python3 -m unittest discover -s scripts/release -p 'test_*.py'`), `npm run test:ci`, and relevant version-corpus/platform tests. Record required versus observed release evidence. A readiness review is read-only; dispatching, publishing, signing, moving tags/aliases or changing a release requires separate explicit authorization.
