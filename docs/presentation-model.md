# Presentation Model

`packages/presentation-model` owns pure presentation decisions. Studio and
Player Runtime use this package. The package does not depend on either
consumer. It has no production dependencies.

## Current decisions

- `isAvailableAt()` evaluates an availability window at an explicit instant.
- `nextAvailabilityTransition()` finds the next future window boundary.
- `defaultImageDurationMsForPlayback()` reads the effective image default.
- `fallbackDurationMsFor()` selects the existing per-kind duration fallback.
- `resolvePlaybackItemSettings()` resolves duration, fit, transition, audio,
  and volume from an item and effective Player settings.
- `isPlaylistZoneMediaItem()` accepts image and video items without a nested Layout.
- `isPlaylistZoneItem()` accepts image, video, and Widget categories without
  a nested Layout. The Server checks each Widget's negotiated capabilities.
- `resolveMediaEligibility()` checks the item window, item kind, exact asset
  reference, asset window, and media type in that order.
- `resolvePlaylistAdvance()` advances or holds a zero-based zone occurrence.
- `resolveNativeVideoLoop()` checks item loop policy and video trim offsets.
- `resolveZoneFallback()` selects current media, previous media, background,
  or a hidden zone from failure state and the presence of previous media.
- `resolveHitTarget()` selects the placement that receives input at a point.
- `interactionControlBounds()` gives the area of a control, also for a group.
- `isTap()` separates a tap from a scroll.
- `resolveInteractionLimits()` applies the defaults and limits of a session.
- `interactionPhase()`, `applyInteractionAction()`, and the related functions
  own the page history, the idle time, and the maximum length of a session.
- `interactionHoldsChange()` decides if an ordinary content change waits for a
  visitor.

The Player Runtime and the Studio preview use the interaction rules. The
[interactive presentations record](adr/interactive-presentations.md) defines them.

Availability starts are inclusive. Expiration is exclusive. Bounds contain
instants with timezone offsets. Malformed or inverted windows are unavailable.
The model does not read the current clock. Callers supply the evaluation time.
Date conversion for authoring controls stays with the authoring surface.

Videos have no invented fallback duration. An explicit image item overrides
the Player duration unless the item selects Player defaults. The model uses
the existing Player configuration field names. Studio converts its settings
document in `src/content/playbackDefaults.ts`.

## Ownership and builds

Player Runtime compatibility modules re-export the model functions. They do
not retain separate implementations. DOM mounting, video events, timers,
storage, host bridges, and telemetry stay with the runtime and device hosts.
The Server scheduling service retains schedule precedence.

Browser consumers import the TypeScript source. Node consumers load the
compiled CommonJS entry. `player-runtime` builds that entry before its Node
entry points. The Linux package includes the compiled dependency. The Studio
container copies the model workspace for browser builds.

## Verification

`fixtures/foundation.json` contains expected availability and settings
results. Model, Studio, and runtime tests consume the same fixtures. They
cover future and expired assets and items, half-open bounds, DST offsets,
duration defaults, explicit overrides, fade and crossfade, and value limits.
The Studio tests also exercise the existing static-item preview duration.
Layout zone filtering applies the same window fixtures to both items and
assets. Studio owns the preview clock and bounded availability timers.

`fixtures/media-eligibility.json` covers supported media, unsupported item
kinds, missing assets, reference mismatches, and item and asset windows.
Studio tests exercise its zone filter. Runtime tests exercise Layout projection.
The media predicate applies only to exact image and video references.
Widget occurrences use the same Widget projection as direct placements.

The popup Playlist preview resolves its item settings with the same fixtures.
It uses installation settings for generic preview. A specific Screen can have
a different effective policy. Studio waits for settings before it shows media.
The Studio availability clock reevaluates at window boundaries and on tab
visibility changes. Long waits are bounded to the browser timer limit. A fixed
preview instant does not follow the live clock. Unmount clears the timer.

`fixtures/zone-policy.json` covers empty zones, single-item and multi-item
loops, final-item holds, video trim offsets, and each fallback. Runtime tests
exercise the zone actor and actual surface. Studio uses the same Runtime
zone actor through `@tilecast/player-runtime/zone-playback`. Its adapter
supplies timing metadata and reports readiness from the shared Widget
preview or media elements. The actor owns timing, epochs, and retry policy.
Each surface retains and releases its own resources.

`packages/player-contracts/fixtures/interaction.json` covers the interaction
rules. The model tests run each section. Player Core runs the `holds` section
against `interaction_holds_change`.

The source compiler has no DOM library. A purity test rejects host imports,
browser globals, ambient clock reads, randomness, and runtime dependencies.
The affected-area graph selects Studio and production runtime consumers for
model changes.

```sh
npm run typecheck --workspace @tilecast/presentation-model
npm test --workspace @tilecast/presentation-model
npm test --workspace @tilecast/player-runtime
npm test -- --run src/content/presentationModelConformance.test.ts
```
