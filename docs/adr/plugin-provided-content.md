# ADR: Plugin-provided content

Status: accepted direction; implementation pending. The current package and
Player contracts remain in effect until the corresponding implementation
changes ship. This decision extends [Plugin Model V3](plugin-model-v3.md).

## Context

`managed-presentations.manage@1` creates one system-managed Data Source,
Widget, and one-item Playlist for each external package. The package controls
the data and the initial Widget configuration. Studio lists the Playlist
separately and does not permit normal content edits. The first successful
package job creates the resources. Later `ensure` calls keep their original
configuration. Package removal can delete all three resources after usage
checks. See [the current contract](../packages.md#managed-playlist-assignment).

Fleet Monitor uses this service to publish an operations wallboard. Its
upgrade from a table to a wallboard requires removal and reinstallation to
replace the existing Widget. The Repository Status sample uses the same
service to publish a table of repositories. Neither consumer needs ownership
of an operator's Playlist.

The [content extension model](../content-extension-model.md) separates source
and provenance from content type. Plugin V3 already has a publication service
that projects typed datasets as ordinary Data Sources. Use that service for
these consumers instead of extending the managed presentation model.

## Decision

- A package supplies functionality, Data Sources, Widgets, and optional
  content templates. Installation alone does not create a Playlist, Layout,
  or Widget asset for ordinary signage content.
- The host owns plugin feed data and its lifecycle. A plugin publishes data
  for its own declared feeds. It does not own the content that uses that data.
- An operator creates a normal Widget asset with the existing authoring
  flow. The operator owns its name, configuration, organization, and use.
  A Widget can fill the screen or a Layout zone. A wallboard is a use of a
  Widget, not a separate content type or renderer.
- An operator combines Widgets and other assets in normal Playlists and
  Layouts. The normal assignment, schedule, publication, preview, and
  playback rules apply. The package does not select the publication or
  destination unless it uses a separately granted domain service.
- Keep system-managed content for internal automation that needs it. The
  Emergency Alerts plugin keeps its existing managed content and Takeover
  lifecycle. This decision does not change it.

| Resource                                                | Owner                              |
| ------------------------------------------------------- | ---------------------------------- |
| Connections, credentials, acquisition, and refresh      | Plugin and host                    |
| Feed schema, upstream records, and expiration           | Plugin through host service        |
| Widget definition and rendering code                    | Contribution owner                 |
| Widget asset, configuration, name, and folder           | Operator through content services  |
| Playlist, Layout, duration, transition, and publication | Operator through content services  |
| Assignment and schedule                                 | Operator through playback services |

An operator can create more than one Widget from a definition. Each can have
its own settings. A configuration change must not write the shared upstream
dataset. A package update must not overwrite operator settings or content.

## Feed publication for installed packages

Extend the existing [Plugin feeds](../plugin-feeds.md) contract to installed
packages. `feeds.publish@1` is currently bundled-only. The external package
manifest must declare feeds and explicitly request this service. Use a new
package manifest version if a new declaration is necessary. Do not reinterpret
a released manifest, change a bundled grant, or grant an installed package a
new service without its normal install or update review.

The first installed feed implementation supports organization datasets and
typed scalar fields. Fleet Monitor and Repository Status do not need package
instances, image imports, local overrides, or personal data. Multiple declared
feeds can provide different views of one integration. Per-instance feeds use
the existing instance contract when installed instance parity is implemented.
Do not introduce a separate configuration or instance service for this work.

The same feed owner validates publications, stores revisions, projects Data
Documents, reports staleness, and invalidates affected manifests. The external
adapter must:

- Bind the owner, activation digest, and execution epoch from the host call.
  The guest cannot name another owner, Data Source ID, Widget ID, or Playlist ID
  to change it. Validate the feed declaration from the active package.
- Use the canonical provider identity and contribution collision checks. Extend
  storage to accept validated package identities without changing existing
  bundled identities. A package cannot claim a bundled provider or another
  installed package's provider.
- Keep the existing feed revision comparison, field validation, transport
  limits, record limits, quotas, and publication transaction. Verify that the
  guest transport and memory budget can carry the permitted request. A stale
  activation cannot publish after an update, rollback, or removal commits.
- Apply package grants and caller context checks through the shared dispatcher.
  Do not require an unattended publisher to have Playlist editing authority.
  Do not expose secrets, raw internal identifiers, arbitrary asset references,
  or arbitrary network access through the feed service.
- Enforce an explicit finite `validUntil` for the initial external feed profile.
  Limit it to 72 hours after publication at most. A Player must not show expired
  data from its cached manifest when offline. Verify the existing expiry path
  on supported hosts and correct it in shared code if necessary. Keep empty,
  pending, stale, and failed states distinct. Report late feeds through Content
  Health. Do not extend a failed publication's validity.
- Reuse bounded feed validation and retention. The first profile is scalar data
  from the installation or an operator-configured authenticated integration.
  It does not enable participant submissions or public-input moderation.
  Follow the [withdrawal and moderation requirements](plugin-model-v3.md#13a-moderation)
  before enabling those paths or fields that need private asset revocation.

Declare and materialize an organization feed's stable Data Source at package
activation, with its schema and an empty, not-yet-published state. This is a
host-managed Data Source, not generated signage content. It allows authoring
before the first job and removes the first-job discovery race. Preserve its ID
on publication, update, and compatible rollback. The generic Data Source
editor links to the owning integration rather than editing upstream records.

Widget bindings use the existing typed Data Source fields and mapping rules.
Filter compatible Data Sources by semantic and schema requirements. A default
binding can select the package's organization feed when it is the only
compatible choice. It must not replace a binding that the operator selected.
Generic Widgets can consume a permitted feed without importing the package's
custom renderer.

## Studio authoring

The installed package detail page lists available Widget contributions, their
previews, and their Data Sources. The same Widget definitions appear in the
normal Widget gallery. Use the existing editor, definition registry, and
preview. Use an ordinary Widget configuration form with the applicable feed
binding preselected. Show when the feed has no data, is stale, or needs setup.
No background task is necessary to create a Widget asset.

For Fleet Monitor, the operator can create a full-screen fleet wallboard from
the installed package or Widget gallery. A second instance can use a different
theme, density, or supported display filter. If a view uses a selected location
or group as a data access boundary, the Server must project a dataset scoped to
that selection. A filter in the renderer is not an access control. The initial
organization-wide feed must disclose its scope and avoid raw screen IDs,
network addresses, diagnostics, and secret data. Make its intended staff-only
display audience clear when creating content or assigning it.

Use one Widget asset in a Playlist item or a Layout zone. The Playlist controls
item duration and transition; the Layout controls placement. Full-screen
Widgets use the same aspect ratio and compatibility rules as other Widgets.

### Templates

Use Widget definitions, their configuration defaults, and existing preset
support before adding new authoring metadata. A package can expose named
Widget creation presets when it needs more than one starting configuration.
For multi-resource examples, allow bounded declarative content templates only
when a consumer needs more than a single Widget. A template describes normal
Widget assets, Playlist items, or Layout placements and their initial values.
It is an authoring input, not a stored playback resource.

Creation is an explicit Studio action. The host validates the contribution,
all references, parameters, scope, and configuration through ordinary content
services. Do not execute template code, allow arbitrary IDs, acquire new
grants, publish, schedule, or assign content as a side effect of creating a
template. Create the requested draft resources atomically, or create none.
Track optional provenance for discovery and support; a new package version
does not modify content made from an older template. The first implementation
needs only Fleet Monitor's Widget and Repository Status's table setup. Do not
add a complete template language for these two cases.

### Direct use

The existing [Quick Present](../quick-present.md) path already accepts a ready
Widget asset and projects it as a one-item playlist for a temporary session.
Use it for **Show now**. Do not create a persisted hidden Playlist for the
temporary session.

For ongoing playback, offer **Assign to screen** from the Widget detail and
creation result. If the operator selects a suitable published Playlist, assign
it through the normal assignment path. Otherwise offer to create a named,
visible, editable one-item Playlist, then publish and assign it using the
normal workflow. Schedule and Display Group flows use the same pattern. Show
any needed review or publication step before assignment. If assignment fails,
show the created draft or published Playlist and the reason; do not leave
unidentified generated content. Do not replace existing content implicitly.

This gives Studio direct Widget assignment without a new persistent root
content type. A new direct asset assignment wire or storage model is out of
scope unless a separate consumer establishes the need. Quick Present,
schedules, assignments, Takeovers, and active-hours precedence stay unchanged.

## Access, review, and execution

- Package installation and update review, content authorization, and Content
  Review remain separate. Use ordinary role capabilities, scope predicates,
  assignment checks, and the canonical publication workflow for new content.
  The template or contribution source does not exempt any operation.
- Feed data is live content. Approval of a Playlist or Layout is approval of
  the presentation configuration and its live data binding, not approval of
  every subsequent record. Normal publication of a new revision is subject to
  the review policy. A feed refresh alone must not change the editorial revision.
- A direct **Show now** action must not circumvent a required review of the
  same content. If the existing asset path cannot express the required review,
  require an approved Playlist or Layout before that action. Retain the legacy
  managed dependency gate for legacy resources until safe conversion.
- A feed's Studio data, preview, and creation options must respect the
  applicable Data Source, plugin-use, asset, and content permissions. A user's
  access to a Widget never grants access to arbitrary plugin service reads.
  Screen scope controls management, not Player manifest filtering; validate a
  display's intended data audience at authoring and assignment.
- Render external Widgets through the existing isolated frame executor and
  verified bundle delivery. Keep platform capability gates, readiness checks,
  offline activation, and last known playable fallback. An installation cannot
  make an unsupported external Widget executable on an unsupported Player.

## Lifecycle and migration

Keep the released `managed-presentations.manage@1` service, owner mapping,
read routes, and assignment/approval behavior for packages that use it during
the compatibility period. Do not delete its SDK methods or deny an existing
grant only because newer authoring uses feeds. The service does not gain
multiple presentations, arbitrary content writes, or new features. Stop
recommending it for new content-authoring packages when the replacement ships.

A package that migrates must identify its legacy providers and the compatible
feed and Widget definitions in versioned, host-validated migration metadata.
Use a generic migration path; core code must not name Fleet Monitor or another
package. A package can also choose to retain its legacy content if it cannot
provide a compatible migration. Do not infer compatibility from the display
name or a similar schema.

For a compatible migration, use one transaction with the package activation
fence and resource locks:

1. Resolve the actual managed mapping and validate organization, package
   ownership, supported source and Widget schemas, and all referenced rows.
2. Adopt the existing Data Source ID as the feed dataset ID. Validate and
   convert its last records and expiry. Preserve the Widget binding to that
   ID. If the old payload cannot be converted without losing meaning, defer
   the conversion or require a new successful publication before cutover.
3. Preserve the Widget asset, Playlist, item IDs, names, assignments,
   schedules, running overrides, published dependency links, and existing
   revision history. Reconcile normal editable Playlist draft, publication,
   and access metadata. Convert only these external package-owned Widget and
   Playlist rows to ordinary content. Keep the Data Source host-managed.
4. Preserve existing approval restrictions and effective access. When the
   content was not approved or the semantic definition changes, retain its
   prior eligibility restriction until normal review and publication succeed.
   Do not create a synthetic approval or broaden the audience. Reuse the
   existing reference guard until it can be replaced by the normal publication
   gate without changing authorization for dependent content.
5. Detach the legacy mutation and automatic deletion path from converted
   content. Record the conversion for idempotency and audit. Reject an old
   guest write that could overwrite an operator-owned resource or recreate
   the managed triplet. Notify all affected screens after the commit through
   the existing manifest invalidation and dependency owners.

An update or rollback before conversion keeps legacy behavior. Once content
is converted, compatible feed-based versions preserve resource IDs and user
edits. A rollback to a legacy artifact that cannot consume the new ownership
and binding contract must fail before activation, with an actionable
compatibility blocker. Do not silently recreate the old triplet, discard
content, or reactivate a stale publisher. Test this case explicitly. Package
approval is necessary for changes in grants; removal and reinstallation are
not migration steps.

Package removal must refuse when ordinary content still uses a contribution,
including feed bindings, published and draft dependencies, and existing
playback references. Use the existing `package_in_use` lifecycle and shared
locking. Removing an unused package can remove its host-owned feed state.
It must never delete operator-owned assets, Playlists, or Layouts. Preserve
this rule for package update and rollback that remove a provider. Preserve
backups and restore behavior, including unknown newer package metadata.

Remove the separate managed presentation section and picker after migrated
resources are discoverable through normal Studio content flows. During
compatibility, legacy read-only content remains selectable where it was
previously selectable, with its source and editability shown. Do not strand an
installed legacy package. Retire the legacy API only after the supported
released consumers have a migration and the deprecation period ends.

## Emergency Alerts

Emergency Alerts creates internal presentation resources to show an active
emergency through the canonical Takeover service. The plugin controls rule
matching, presentation resources, timing, priority, target resolution,
reconciliation, and cleanup. These resources are not user-authored signage.
Keep their current system-managed ownership, authorization, approval behavior,
manifest entries, and older Player compatibility. Do not convert them to
ordinary content or expose them through the Widget gallery. The external
package migration matches only the external managed ownership table, never
all rows with `system_managed = TRUE`. The internal managed presentation
service remains available to its legitimate domain consumers.

External packages that need automated Takeovers continue to use the separately
reviewed `takeovers.manage@1` contract and its automation priority. Feed
publication does not grant Takeover authority.

## Delivery order and acceptance

Target the next compatible feature release, before broad Marketplace expansion.
Each step keeps the shipped behavior available until its replacement is ready.

1. **Installed feed parity.** Extend the package declaration, registry,
   guest SDK, and shared host owner. Add the activation-time empty Data Source,
   status and expiry handling. Test real installed packages through verification,
   install, grant review, guest execution, update, rollback, and removal.
2. **Authoring.** Use existing Widget galleries, configuration defaults, binding,
   preview, authoring and content organization. Add the installed-package entry
   point and direct-use actions. Test more than one instance with the same
   dataset, composed content, review, and scoped users. Do not change the Player
   protocol for the authoring experience.
3. **Migration.** Implement the generic conversion and test an upgrade from
   the released legacy schema with direct assignments, group assignments,
   schedules, Quick Present, nested and published content, and pending review.
   Migrate the Repository Status sample, then publish a compatible Fleet
   Monitor update from its own repository. Test an installed old Fleet Monitor
   artifact, including its table version and wallboard version. The published
   package can claim a Server range only after real qualification.
4. **Cleanup.** Replace redundant managed-content Studio affordances with
   ordinary content paths. Retain legacy access and the compatibility service
   until migration and deprecation criteria are met. Update developer and
   operator documentation, example packages, generated contracts, and all
   supported locales with each implemented change.

Required evidence includes invalid and cross-owner feed calls, revoked and
stale package activations, revisions and expiry, provider collisions, update
and removal races, dependency blockers, authorization and Content Review,
backup and restore, compatible and incompatible rollback, multiple Widget
instances, and the same feed in a generic Widget. Verify manifest projection,
offline expiry, sandboxed preview, fullscreen playback and Layout zones on
qualified Player hosts, with no new renderer privilege. Run the existing
Emergency Alerts regression and older-Player compatibility suites unchanged.

## Alternatives

- Expand the managed resource triplet to several per package: retains locked
  content and couples publication to the renderer and Playlist lifecycle.
- Add a separate wallboard or app content type: duplicates the Widget authoring,
  rendering, and composition contracts without a different playback need.
- Let packages write arbitrary content: requires a new authorization and
  editorial mutation contract that neither consumer needs.
- Treat every plugin output as a manually configured Data Source: makes
  users set up implementation details and does not reuse the feed lifecycle.

The chosen approach reuses the existing feed and Widget contracts and keeps
operator content independent of plugin deployment. The internal Takeover
exception remains a domain implementation detail.
