---
name: tilecast-extension
description: Add or modify Tilecast plugins, Widgets V2, data-source modules, marketplace packages, extension SDK contracts, generated registries, or Player extension services.
---

# Work on Tilecast extensions

1. Classify the need before scaffolding: [bundled plugin](../../../docs/plugin-api.md) (see [v2](../../../docs/plugin-api-v2.md)), [Widget V2](../../../docs/widgets-v2.md) for presentation, [data-source module](../../../docs/data-source-modules.md) for structured data, or [external package](../../../docs/packages.md) with its [Marketplace](../../../docs/marketplace.md) trust model. Check the branch's active contract; do not implement a planned API from an ADR as if shipped.
2. Inspect comparable first-party modules and the relevant SDK. Use `npm run plugins:new`, `npm run widgets:new`, or `npm run data-sources:new` with the tool's documented arguments for new modules, not hand-written registry wiring.
3. Keep extension-specific operations, translations, tests, state, assets and migrations inside its directory. Add a general SDK contribution or narrow versioned service only when the existing interfaces cannot express it. Reserve migration versions through `npm run plugins:migration -- <plugin_id|core> <name>`.
4. Trace Server permissions and lifecycle, Studio host boundaries, Player requirements, runtime projections, and compatibility/fallback for earlier Players. Keep install identity and permissions in the manifest, not Store metadata. Keep external package grants explicit and respect SDK licensing.
5. Use `npm run extensions:generate` for generated registries, schemas and catalogs (or the narrower owning generator). Follow the native registry lockfile instructions in AGENTS.md when required. Never hand-edit generated files.

Run `npm run extensions:check` and the relevant Go, Studio, Runtime, native host, package, and Widget conformance tests. For a visible Widget change, check authored settings, fixtures, actual layout-zone rendering, and visual tests. Update the authoring contracts and public docs when capabilities or user workflows change.
