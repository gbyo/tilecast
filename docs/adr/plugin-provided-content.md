# ADR: Plugin-provided content

Status: accepted; in implementation. This decision extends
[Plugin Model V3](plugin-model-v3.md).

| Step                                  | State                                                                                                                    |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 1. Installed feeds and offline expiry | Implemented. See [Plugin feeds](../plugin-feeds.md#installed-packages).                                                  |
| 2. Widget authoring and direct use    | Implemented. See [Widget authoring](../widget-authoring.md#plugin-widgets).                                              |
| 3. Migration and developer tooling    | Implemented. See [Legacy managed presentations](../packages.md#legacy-managed-presentations).                            |
| 4. Fleet Monitor conversion           | Implemented in the Fleet Monitor repository as version 0.3.0. It is published after a Tilecast release that hosts feeds. |
| 5. Studio cleanup                     | Implemented. See [Managed playlist assignment](../packages.md#managed-playlist-assignment).                              |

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
  Widget presets. Installation alone does not create a Playlist, Layout, or
  Widget asset for ordinary signage content.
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
  Recheck the binding under the installation row lock in the same transaction
  as the publication. Use the existing package activation fence and lock order.
- Use the canonical provider identity and contribution collision checks. Extend
  storage to accept validated package identities without changing existing
  bundled identities. A package cannot claim a bundled provider or another
  installed package's provider. `FeedProviderPlugin` currently splits an ID at
  its first dot, and `ValidFeedProviderID` accepts only bundled plugin IDs.
  Resolve package feed ownership from the active contribution registry. Do not
  infer it by splitting a string. Check the complete provider ID length at
  manifest validation.
- Keep the existing feed revision comparison, field validation, transport
  limits, record limits, quotas, and publication transaction. Verify that the
  guest transport and memory budget can carry the permitted request. A stale
  activation cannot publish after an update, rollback, or removal commits.
- Apply package grants and caller context checks through the shared dispatcher.
  Do not require an unattended publisher to have Playlist editing authority.
  Do not expose secrets, raw internal identifiers, arbitrary asset references,
  or arbitrary network access through the feed service.
- Enforce an explicit finite `validUntil` for the initial external feed profile.
  Limit it to 72 hours after publication at most. Bundled feeds can omit
  `validUntil`. An installed package is third-party code, and the limit bounds
  how long a Player that is offline shows its data. Keep empty, pending, stale,
  and failed states distinct. Report late feeds through Content Health. Do not
  extend a failed publication's validity. See the offline expiry requirements
  below.
- Reuse bounded feed validation and retention. The first profile is scalar data
  from the installation or an operator-configured authenticated integration.
  It does not enable participant submissions or public-input moderation.
  Follow the [withdrawal and moderation requirements](plugin-model-v3.md#13a-moderation)
  before enabling those paths or fields that need private asset revocation.

Declare and materialize an organization feed's stable Data Source at
activation, with its schema and an empty, not-yet-published state. This is a
host-managed Data Source, not generated signage content. It allows authoring
before the first job and removes the first-job discovery race. Preserve its ID
on publication, update, and compatible rollback. The generic Data Source
editor links to the owning integration rather than editing upstream records.

Apply this rule to every organization feed, bundled and installed, in the one
feed owner. For a bundled plugin, activation is plugin enablement. Do not keep
a separate first-publication creation path for bundled feeds. Update
[Plugin feeds](../plugin-feeds.md), which now creates the Data Source at the
first publication, in the same change.

Use the existing revision-zero dataset creation logic with a transaction-aware
entry point at activation. Start package jobs only after the installation and
the active contribution catalog are ready. The pending Data Source projects
its declared fields and no records. A first publication with zero records is
a successful publication, distinct from a pending dataset.

The feeds contract now reports a dataset that was never published as
`feed_stale`. A pending dataset is not stale until twice
`expectedRefreshSeconds` after its activation. After that time, Content Health
reports it with the existing `feed_stale` code. A Widget that an operator
creates before the first publication must not cause an incident immediately.

The bundled feed provider registry is built at startup. Package feeds must
join the effective definition catalog through its existing activation path,
including removal and rollback. A package feed must not require a Server
restart or a parallel provider registry. Adoption of a legacy managed Data
Source changes its provider to the feed provider in the adoption transaction.
Never register two owners for one Data Source or provider ID.

An update must validate the existing dependents of a changed feed schema or
Widget definition before activation. Retain a Data Source ID only for a
compatible replacement. A breaking feed contract needs a separate compatible
provider or an explicit migration of all its references. Preserve the old
activation when the compatibility check fails. Adding an optional compatible
field does not require reauthoring existing Widgets.

Widget bindings use the existing typed Data Source fields and mapping rules.
Filter compatible Data Sources by semantic and schema requirements. A default
binding can select the package's organization feed when it is the only
compatible choice. It must not replace a binding that the operator selected.
Generic Widgets can consume a permitted feed without importing the package's
custom renderer.

### Offline expiry

The current Server strips expired records from a new feed projection. This does
not expire a Data Document in a Player's already cached manifest. In particular,
`projectWidgetComponent` presently selects records by date but does not apply
an explicit feed expiration. `staleAt` is not a suitable unconditional expiry
signal: manual Data Sources also set it to their last update time.

Before installed feed data can reach a Player, add or reuse a distinct hard
expiration claim and a negotiated capability for enforcing that claim. Extend
the existing Data Document contract only as necessary. Do not change the
meaning of `staleAt`, the availability of existing manual Data Sources, or the
rendering model. Use the existing corrected clock and local availability
reevaluation in the shared Runtime. At the expiration boundary, remove the
values and set the dataset unavailable before delivery to a Widget, including
one that is already mounted. A cached manifest, renderer restart, or failed
refresh must not restore those expired values.

An external frame already received the old values. Terminate that frame at
expiry and mount the unavailable presentation without the values. Do not
rely on extension code to clear its own state or keep an expired frame as a
fallback. Verify the same boundary for a built-in Widget and the supported
legacy projection path. This is a playback expiration rule, not a guarantee
that previously delivered data is erased from offline device storage.

The Server must derive the required capability from the referenced feed,
including a feed used by a built-in generic Widget or a nested Playlist or
Layout. The external Widget sandbox capability alone does not establish
expiry support. An older or unqualified Player must receive a compatible
unavailable projection without the records, or a clear compatibility refusal
through the existing readiness path. Do not send expiring records to a host
that cannot enforce the claim. Qualify each supported active rendering path
before advertising the capability.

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

The current [access control contract](../access-control.md#known-limitations)
does not apply content or screen scope to Data Sources. The install review must
disclose organization-wide data, including screen and Playlist names that a
feed publishes. Until the host supports narrower data access, publish only
fields suitable for the accounts that can inspect the Data Source or its Widget
preview. Do not imply that a display filter protects private records. A feed
that needs narrower authorization is outside the initial profile.

Use one Widget asset in a Playlist item or a Layout zone. The Playlist controls
item duration and transition; the Layout controls placement. Full-screen
Widgets use the same aspect ratio and compatibility rules as other Widgets.

### Presets

Use Widget definitions, their configuration defaults, and the existing
authoring-only `presetId` metadata
([Widgets and Layouts](../widgets-and-layouts.md)). A package can expose named
Widget presets when it needs more than one starting configuration. A preset
compiles to an ordinary Widget configuration. The Player never dispatches on
it, and a new package version does not change Widgets made from an older
preset.

Fleet Monitor and Repository Status each need one Widget. Do not add
multi-resource content templates in this work. A later consumer that needs a
Playlist or Layout starting point needs its own decision. That decision must
keep creation an explicit Studio action through ordinary content services,
with no template code, arbitrary IDs, new grants, or publication or
assignment as a side effect.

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
unidentified generated content. Retry assignment against that Playlist rather
than creating a second one. Do not replace existing content implicitly.

This gives Studio direct Widget assignment without a new persistent root
content type. A new direct asset assignment wire or storage model is out of
scope unless a separate consumer establishes the need. Quick Present,
schedules, assignments, Takeovers, and active-hours precedence stay unchanged.

## Access, review, and execution

- Package installation and update review, content authorization, and Content
  Review remain separate. Use ordinary role capabilities, scope predicates,
  assignment checks, and the canonical publication workflow for new content.
  The preset or contribution source does not exempt any operation.
- Feed data is live content. Content Review continues to review the Playlist or
  Layout revision, not each subsequent feed record. A feed refresh alone must
  not change the editorial revision. New ordinary Widgets follow the existing
  Widget edit contract: a published Playlist or Layout can reference the same
  mutable Widget asset. Its review does not freeze the asset's configuration.
  Do not claim stronger snapshot semantics for these Widgets or introduce a
  second approval model just for package content.
- A direct **Show now** action must not circumvent a required review of the
  same content. Content Review covers Playlists and Layouts only. The Quick
  Present readiness check for a direct asset
  (`ValidatePresentationNowInTx`) checks readiness and availability, not
  approval. When the review policy requires approval for the actor, the
  Server refuses a direct Widget asset with `content_not_approved`. Studio then
  offers **Show now** with an approved Playlist or Layout that contains the
  Widget. Apply this rule to every direct Widget regardless of contribution
  source. Direct image and video assets keep their current behavior; that is
  outside this decision. Keep the legacy managed dependency gate for legacy
  resources.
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

Do not build a guest-executed migration language. The package declares the
legacy managed provider ID, the replacement feed declaration ID, and any
required version compatibility. The host derives the dataset UUID from the
existing management mapping. A provider or renderer replacement that changes
the appearance or configuration contract is new content, not a migration.
Preserve the old Widget definition and data contract for existing references
when necessary. For example, Fleet Monitor's earlier table must not silently
become its newer wallboard on an approved screen.

Migration moves data ownership only. The legacy Widget and Playlist keep
their IDs, system-managed protection, approvals, assignments, and schedules.
They do not become ordinary content. One old approval can cover several
presentations that reference the same managed Widget. If that Widget became
mutable, an edit would change all of them without a new review. Keeping it
read-only removes the need for a review guard or a guard release step.

Keep adoption opt-in at the package update review. Show the affected content
and the rollback consequences. Validate assigned Players and Display Groups
against the feed expiry and rendering capabilities before activation. If a
required target cannot display the feed, retain the legacy activation until
the operator updates the Player or changes the assignment. Do not migrate a
working presentation into an unavailable one.

Adopt the data in one transaction with the package activation fence and
resource locks:

1. Resolve the managed mapping. Validate the organization, package
   ownership, and all referenced rows. Each legacy field must map to a feed
   field with the same key and a compatible type.
2. Adopt the legacy Data Source ID as the feed dataset ID and change its
   provider to the feed provider. The legacy Widget binding stays valid with
   no edit.
3. Normalize the last legacy records through the feed field schema. Store
   them as the first feed revision, with a `validUntil` within the profile
   limit. If a record does not normalize, refuse the adoption and retain the
   legacy activation with an actionable reason.
4. Mark the managed mapping as adopted. The legacy service refuses every
   write to an adopted mapping and cannot recreate the triplet. Removal
   still finds the triplet through the mapping. Record the adoption for
   idempotency and audit.
5. Invalidate affected manifests after commit through the existing manifest
   and dependency owners.

To edit the presentation, the operator uses **Create editable copy** on the
legacy Widget. It creates an ordinary Widget asset with the same definition
and configuration, bound to the same Data Source. Studio lists where the
legacy Playlist and Widget are used. The operator replaces those references
through ordinary editing, review, and publication. Do not swap references
automatically.

The legacy triplet keeps the existing removal rules. Package removal refuses
with `package_in_use` while content uses it, and deletes it when it is unused.
The operator can also delete an unused legacy triplet directly.

An update or rollback before adoption keeps legacy behavior. After adoption,
compatible feed-based versions keep the adopted Data Source. A rollback to a
legacy artifact that uses `managed-presentations.manage@1` must fail before
activation with an actionable compatibility blocker. Do not silently recreate
the old mapping or reactivate a stale publisher. Test this case explicitly.
Package approval is necessary for changes in grants; removal and
reinstallation are not migration steps.

Package removal must refuse when ordinary content still uses a contribution,
including feed bindings, published and draft dependencies, and existing
playback references. Use the existing `package_in_use` lifecycle and shared
locking. Removing an unused package can remove its host-owned feed state.
It must never delete operator-owned assets, Playlists, or Layouts. Preserve
this rule for package update and rollback that remove a provider. Preserve
backups and restore behavior, including unknown newer package metadata.

Show the managed presentation section and picker only while legacy managed
content remains on the installation. Legacy read-only content remains
selectable where it was previously selectable, with its source and
editability shown. Do not strand an installed legacy package. Retire the
legacy API only after the supported released consumers have a migration and
the deprecation period ends.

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
   status and expiry handling, including Player capability negotiation. Test
   real installed packages through verification, install, grant review, guest
   execution, update, rollback, and removal.
2. **Authoring.** Use existing Widget galleries, configuration defaults, binding,
   preview, authoring and content organization. Add the installed-package entry
   point and direct-use actions. Test more than one instance with the same
   dataset, composed content, review, and scoped users. Do not change the Player
   protocol for the authoring experience.
3. **Migration.** Implement generic data adoption and **Create editable
   copy**. Test an upgrade from the released legacy schema with direct
   assignments, group assignments, schedules, Quick Present, nested and
   published content, and pending review.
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

Specific regression cases for the changed boundaries:

- A feed owned by a dotted or hyphenated package ID, a colliding provider,
  and a stale guest that runs when update or removal commits.
- A package installed before its first publication, an empty first
  publication, and a failed later publication. Create and preview a Widget in
  all three states.
- An active Widget at the exact expiry boundary, offline restart after
  expiry, a mixed-version Display Group, a generic Widget using the feed,
  and a manual Data Source with `staleAt` equal to its last update time.
- A legacy approved Playlist reused by several published roots, an
  unapproved dependency, and a scoped operator. Attempt a direct asset
  presentation and an edit before and after adoption. The legacy approval,
  read-only protection, and assigned playback stay unchanged. An editable copy
  goes through ordinary review before it replaces a reference.
- A legacy table and the newer wallboard with a changed renderer. Test
  explicit adoption, a record that does not normalize, incompatible Player
  targets, interruption and retry, incompatible old package rollback, and
  removal while the legacy triplet is in use.
- A Widget bound to a pending feed before and after twice
  `expectedRefreshSeconds`, for a bundled and an installed feed.
- A direct Widget **Show now** by an actor whose publication needs review.

## Alternatives

- Expand the managed resource triplet to several per package: retains locked
  content and couples publication to the renderer and Playlist lifecycle.
- Add a separate wallboard or app content type: duplicates the Widget authoring,
  rendering, and composition contracts without a different playback need.
- Let packages write arbitrary content: requires a new authorization and
  editorial mutation contract that neither consumer needs.
- Treat every plugin output as a manually configured Data Source: makes
  users set up implementation details and does not reuse the feed lifecycle.
- Convert the legacy Widget and Playlist to ordinary content in place: keeps
  references without operator work, but one old approval can cover several
  presentations. A mutable Widget would let one edit change all of them
  without review, which needs a review guard and a separate release step.
- Replace legacy references automatically with new ordinary content: rewrites
  assignments, schedules, Display Groups, and Layout zones that the operator
  did not edit, and still needs a new review for each changed root.

The chosen approach reuses the existing feed and Widget contracts and keeps
operator content independent of plugin deployment. The internal Takeover
exception remains a domain implementation detail.
