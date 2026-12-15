---
name: tilecast-cross-platform
description: Plan or implement a Tilecast Player feature or shared behavior across Edge, Android, Windows, macOS and Browser Player without duplicating platform policy, including migration from retired Players.
---

# Work across Player hosts

Read [Player Core](../../../docs/player-core.md), [Presentation Model](../../../docs/presentation-model.md), [Player Runtime](../../../docs/player-runtime.md), and [Player contracts](../../../docs/player-contracts.md) for the changed layer.

1. Map the requested behavior to its owner: Server authority, pure Presentation Model, shared Runtime, native Core, supporting shared crates, or host integration. Keep platform I/O and credentials in host adapters. Browser Player has its separate session contract; iOS is a Studio host, not a signage Player.
2. Trace inputs, outputs, capability negotiation, version gates, generated schemas, and fixtures. For assignment, takeover, presentation, or display-control interactions, read [cross-feature behavior](../../../docs/feature-integration.md). Do not add Edge framing or OS-specific dependencies to shared crates; use the existing traits and narrow platform seams.
3. Read the affected host contract: [Edge](../../../docs/tilecast-edge.md) and [Edge agent guide](../../../apps/edge/AGENTS.md), [Android](../../../docs/android-development.md), [Windows](../../../docs/tilecast-windows.md), [macOS](../../../docs/tilecast-macos.md), or [Browser Player](../../../docs/browser-player.md). Do not extend the retired Legacy Electron Player; preserve the migration and compatibility paths still needed by installed versions. Windows and macOS share native composition through `crates/webview-host`; keep OS-specific APIs at their adapter seams.
4. Implement once at the natural owner and adapt only the host-specific behavior. Avoid branches on platform names where a negotiated capability or typed service should decide. Keep old Server/new Player and new Server/old Player combinations working as specified.
5. Update the single fixture corpus and each applicable consumer; regenerate Player contracts with `npm run player-contracts:generate` when source contracts change. Run `npm run player-contracts:check`, `python3 scripts/ci/check-player-architecture.py`, and selected conformance and host tests.

For phone setup, transport, updates and telemetry, check [Phone setup](../../../docs/phone-setup.md), [Cryptographic inventory](../../../docs/cryptographic-inventory.md), [Player updates](../../../docs/player-updates.md) and [Mosaic](../../../docs/mosaic.md) as applicable. Preserve installation identity, negotiated capabilities, the signature migration path and Server-mediated, consent-gated reporting. Native transport protections do not automatically cover browser, WebView or third-party connections.

For historical extraction evidence only, see the [Player Core readiness record](../../../docs/records/player-core-readiness.md). Use the current host contracts and current test evidence for qualification.

Provide a per-host matrix of implemented, tested, unsupported, and not qualified behavior. A compiling adapter or simulated fixture is not physical-device qualification.
