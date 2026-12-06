---
name: tilecast-playback-debug
description: Trace Tilecast playback failures, black screens, stale content, synchronization errors, media downloads, layout and playlist previews, manifest activation, or renderer crashes.
---

# Diagnose playback

Read the relevant parts of [Player protocol](../../../docs/player-protocol.md), [Player Core](../../../docs/player-core.md), [Player Runtime](../../../docs/player-runtime.md), and [Troubleshooting](../../../docs/troubleshooting.md). Use the user's device, host version, Server version, and error reason rather than assuming every Player uses Edge.

Trace one affected screen or fixture across this chain:

1. **Server selection:** assignment, effective schedule or takeover, revision, manifest identity, entries, requirements, and asset variants.
2. **Delivery:** authenticated request and response, declared size/digest, range validators and partial offsets, storage availability, and CAS verification.
3. **Activation:** staged target, durable committed target, pins, capability checks, renderer generation, activation evidence, and rollback decisions.
4. **Presentation:** shared model selection, Runtime entry boundaries, layout zones, media lifecycle, alpha/background, timing, and host-specific rendering surfaces. Compare Studio preview, Runtime fixture, and actual host before deciding where the defect belongs.
5. **Reporting:** distinguish a successful manifest fetch from committed playback, a stale capture from a live frame, and presence from proof of play. Correlate renderer generation, failure reason, recovery state and restart history; distinguish a renderer crash from a host crash, unsupported entry or network failure. See [Activity contract](../../../docs/activity-event-contract.md), [Live previews](../../../docs/live-previews.md) and [Mosaic](../../../docs/mosaic.md) for consent-gated aggregate reporting. Never include screen content or raw diagnostics in telemetry, and do not make telemetry a prerequisite for playback or local diagnosis.

Use read-only diagnostics first. Redact credentials, private URLs, and screen content; inspect a copy of a state database, not a live writable database. Do not clear caches, discard the last playable manifest, force a reset, or change operator configuration as a diagnostic shortcut.

For a fix, preserve offline playback and the previous committed target when a candidate fails. Add a focused fixture or regression test for the failing transition, including an unrelated playable entry when one bad variant blocks progress. Test shared owners and affected host adapters. Use [Testing and CI](../../../docs/testing.md) for conformance and real-device qualification; report the last verified stage and any missing device evidence.
