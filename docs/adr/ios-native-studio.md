# ADR: native-first Tilecast for iOS and iPadOS

Status: accepted. It replaces architecture rules 1, 2, 5, and 6 of [Tilecast for iOS and iPadOS](../ios-app.md) as they stood before this decision.

## Context

The iOS app was a native host for Studio. SwiftUI owned the shell and the system integrations, and the React Studio frontend owned every product surface, including navigation. Two consequences followed:

- The app could show nothing useful until a full Studio frontend loaded, signed in, negotiated the bridge, and sent its navigation catalog.
- Everyday surfaces, such as Overview, Fleet, a Screen, and the Media library, used web menus, web lists, and web search inside native chrome. They did not behave like Apple-platform software.

The app already has the parts that a native product surface needs: the generated API client, `NativeAuthSession`, the operations projections in `TilecastOperations`, the screen preview viewer, Quick Look, native media intake, and the resource context. The Watch app uses the same operations projections for its own native surfaces.

## Decision

The app becomes native-first. SwiftUI owns application navigation and the everyday product surfaces. Embedded Studio stays the interface for complex editors, advanced administration, plugin interfaces, new features, and older Servers.

### Three layers

| Layer | Owns |
| --- | --- |
| Tilecast Server | Business logic, resource state, permissions, capability decisions, validation, commands, events, auditing, and the navigation catalog document |
| Native SwiftUI app | Application routing, adaptive navigation, resource browsing, everyday management, operational workflows, native menus, search, and presentations |
| Embedded Studio | Complex authoring, advanced administration, plugin interfaces, unsupported or new functionality, and compatibility with older Servers |

The app does not have a second API client, authentication implementation, playback resolver, permission model, or domain state machine. Native surfaces use the generated client, `NativeAuthSession`, and `TilecastOperations`. When a native surface needs data that no contract supplies, the Server contract changes first.

### Navigation catalog from the Server

`GET /api/v1/navigation` returns the navigation catalog for the caller. The app reads it with the native credential, so native navigation does not need a Studio page.

- Studio route metadata stays the one source of destinations. A Studio test writes the manifest `apps/server/internal/studionav/manifest.json` from the route tree, the plugin secondary-navigation contributions, and the navigation translations of every supported language. The test fails when the committed manifest differs. No person edits the manifest.
- The Server filters the manifest with the caller's live capabilities and the same requirement rule as Studio: each requirement group needs one of its capabilities. The Server includes a plugin item only when the plugin is enabled and the caller holds `plugins.use`.
- The Server localizes labels from the manifest with the request's `Accept-Language` header. An unsupported language falls back to English.
- A plugin item whose visibility Studio decides with a query is not in the Server document. It appears when an embedded Studio page sends its live catalog, which then replaces the Server document for that page. Both documents use the same destination identifiers.
- The document reports `features`: tokens for the native contracts that this Server supports, for example `operations`. The app shows a native surface only when the Server reports the feature that the surface needs.
- The document schema is open. A newer Server can add properties, groups, icons, and features without breaking an installed app.

An older Server answers `404`. The app then uses the earlier behavior: it loads Studio at once, and Studio's live catalog drives the navigation. No Server upgrade is necessary to use the app.

### Destination resolution

A destination identifier is opaque to every layer except one native registry, `NativeDestinations` in the app target. The registry maps an identifier to a native surface and names the Server feature that the surface needs. Every other destination opens its catalog path in embedded Studio. A new Studio route or plugin page therefore needs no app release.

The app never builds a Studio path. Studio paths come from the navigation document, from a projection field such as `studioPath`, or from Studio's own navigation state. Each one must pass the deep-link path validation before the app opens it.

A place inside a native destination is typed: `NativeRoute` names a screen, a Display Group, or a Studio path. A route belongs to the native stack of one connection, and the shell discards the stacks when the page changes. Deep links, Handoff, and Spotlight results still open their path in Studio. When Studio then reports a native destination as active, the model makes a `NativeHandoff`, and the native destination opens the resource that Studio's authorized read named. A resource type that has no native view stays in a Studio workspace.

### Embedded Studio

- The host keeps one main `StudioPage` for the active Server. It starts the page only when a Studio destination, a deep link, a presentation, or sign-in needs it. When the app has a native credential, native surfaces are usable before the page loads.
- The page stays loaded after first use, so editor state survives tab changes. The app discards it on sign-out and on a Server switch.
- A Studio workspace has a bounded viewport: the web view ends above the floating tab bar, so web menus, dialogs, and focused fields are never under native chrome.
- SwiftUI owns movement between destinations. React Router owns movement inside a Studio workspace. A native request to open a Studio destination still goes through `navigation/request`, so the unsaved-change blockers apply.
- Every existing guarantee stays: per-installation data stores, cookie establishment, origin restrictions, installation identity checks, bridge validation, native presentations, content process recovery, and the presentation page.

### Native actions and menus

Each resource feature defines its actions once, as Swift values: identifier, localized title, SF Symbol, role, availability, selection rule, placement, optional keyboard shortcut, confirmation, and a typed handler. Context menus, toolbar menus, swipe actions, and keyboard commands render the same values and call the same handler. Native surfaces use the system context menu. They never use `presentationPath("action-menu")` for a native resource. Studio keeps its web menus and the action-menu presentation for web workflows.

### Data

The Server stays the authority for resource state. Native surfaces read the operations projections, keep the answers in memory for one connection only, and show their age. A surface reads again when it appears with an answer older than 15 seconds, every 30 seconds while it is visible, on pull to refresh, and after a native command finishes. A change made in a Studio workspace shows at the next read. The app purges the answers on sign-out, on a lost credential, and on a Server switch. A mutation always uses the current credential. An ambiguous failure of a non-idempotent mutation, such as a bulk apply, is not repeated.

## Consequences

- The app can show Overview and Fleet before any web content process starts.
- The navigation catalog has one source, Studio route metadata, and a generated, checked copy in the Server.
- The architecture check changes. Swift may name destination identifiers only in `NativeDestinations`. Swift still never names a Studio route or a presentation child route, and the bridge rules do not change.
- Native surfaces add Swift UI code for each resource type. The rules about editors, plugins, and domain state machines limit that code to browsing, inspection, and simple supported mutations.
- Browser Studio does not change. The Server document is additive, and Studio continues to send its live catalog to the app.

## Delivery

The migration is incremental. Each phase builds, passes its tests, and keeps every Studio function available:

1. This decision, native routing, and the Server navigation catalog.
2. The native action model and system menus.
3. Native Overview, Fleet, Screen detail, and Display Groups.
4. The native Media library and integrated media intake.
5. Native content browsers and editor transitions.
6. Native Activity, Marketplace, search, and administration refinements.
7. iPad interactions, performance, and accessibility qualification.

The full Studio fallback stays until each native surface shows equivalent access.
