---
name: tilecast-docs
description: Write or revise Tilecast documentation, engineering contracts, setup and hardware guides, release announcements, troubleshooting, and the Astro/Starlight public docs site.
---

# Write Tilecast docs

Use [Engineering writing rules](../../../docs/documentation-style.md) for `docs/`, wiki and README files. Use [Public documentation style](../../../apps/docs/STYLE.md) for `apps/docs/src/content/docs/` and [News publishing](../../../apps/docs/NEWS.md) for articles. They serve different audiences.

1. Identify the reader's task and owning contract via [the engineering index](../../../docs/README.md). Check current source, CLI help, settings, supported platforms, current release evidence and tests. Do not present a planned, experimental, historical, or hardware-specific feature as generally available.
2. For engineering docs, describe exact guarantees, identifiers, units, failure and recovery behavior, and version/compatibility constraints. Update the contract with the implementation.
3. For public docs, put actionable steps first. Write natural, direct prose. Remove defensive qualifiers, internal PR/phase/CI terminology, redundant caveats, and summaries that repeat the heading or preceding paragraph. Keep actual compatibility, security and data-loss warnings next to the action they affect. Use the existing Starlight page patterns, product names, frontmatter, and navigation. Prefer useful examples, prerequisites, verification and a troubleshooting path over marketing copy. Link to the technical contract rather than copying it.
4. When adding a public page, register it in `apps/docs/astro.config.mjs` when required and link from the relevant existing page. Preserve working URLs or implement the established redirect convention.
5. For announcements, lead with what changed and why it matters to readers, not an implementation inventory or a defensive release disclaimer. Verify dates and released artifacts against actual release history; distinguish Stable, Beta, Development and platform qualification where the distinction affects availability. Follow the News editorial metadata, artwork, archive and related-story conventions. Do not invent release notes, cover art credits or publication dates.
6. For installation docs and the Setup Advisor, keep the Managed and Container selection, buttons, installer availability and supported hosts aligned with the current release and launch gates. Do not copy an old early-access or retirement notice into a new page without checking whether it still applies.

Run `make docs-check`, format changed Markdown/MDX with the repository formatter, and run `npm run docs:check` and `npm run docs:build` for public site changes. Check commands and links; report any unverified install or hardware claim.
