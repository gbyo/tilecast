# Extension packages

An extension package is a distribution container, not a fourth extension
API. It carries distribution, version, provenance, and contribution
metadata for Widgets, declarative Data Sources, and external Player
plugins. External Player plugins use the separate API 2 descriptor.
See [External Player plugins](external-player-plugins.md).
Each contribution manifest has its own versioned contract:
`tilecast.widget.json`, `tilecast.datasource.json`, or
`tilecast.plugin.json`. See
[Content extension model](content-extension-model.md) for the architecture.

## Manifest

`tilecast.package.json` is the manifest. Required fields:

- `apiVersion`: `1`, `2`, `3`, `4`, `5`, or `6`. Version 1 carries content
  contributions only. Version 2 adds the external runtime module and
  capability requests below. Version 3 adds versioned Tilecast service
  grants for the runtime module. Version 4 adds one realtime job.
  Version 5 adds organization settings and connections. Version 6 adds
  feeds.
- `packageId`: qualified identity of two or more dot-separated segments,
  for example `acme.athletics`. The `tilecast` namespace is reserved for
  the release.
- `packageVersion`: strict SemVer, for example `2.4.1`.
- `name`, `description`: human-readable text.
- `publisher`: `id` (one namespace segment) and `name`. The package ID
  starts with the publisher namespace.
- `repository`: public https source repository with a host and path.
- `license`: SPDX identifier such as `MIT`.
- `tilecast.version`: compatibility range as space-separated clauses, for
  example `>=1.2.0 <2.0.0`. Every clause must hold. No OR, ranges, or
  wildcards.
- `distribution.oci`: OCI registry and repository without tag or digest,
  for example `ghcr.io/acme/tilecast-athletics`. The installer resolves it
  to an immutable digest at install time.
- `contributions`: 1 to 64 entries of `type` (`plugin`, `widget`, or
  `dataSource`) and `path` (a `./relative` directory inside the package).
  A version 6 package that declares feeds may list none (`[]`).

Optional fields are `documentation` and `issues` (https URLs). Unknown
fields are rejected: a manifest cannot declare a source or name code to
download. Contribution paths point inside the package and cannot escape
it. Each contribution root is unique across the package, even when the
contribution types differ.

A version 2 manifest may add `runtime` and `capabilities`:

- `runtime.module`: `./relative` path of the WebAssembly module inside
  the package. The module holds the external server behavior.
- `capabilities.network.hosts`: explicit HTTPS hosts the module may
  fetch. No host outside the list is reachable.
- `capabilities.background.jobs`: one to four jobs with `id` and
  `intervalMinutes` (5 to 1440). The server runs each job on its
  interval.
- `capabilities.storage`: `true` requests package-owned key/value
  storage.
- `capabilities.studioUI.entry`: `./relative` self-contained HTML page
  for the sandboxed Studio interface.

A version 3 or 4 manifest may also add `capabilities.services`: one to
sixteen grants of `{id, version}` naming a versioned Tilecast service,
for example `{id: "screens.read", version: 1}`. Each grant names a
service the registry knows; unknown services fail the install review.
Grants are unique within the manifest. Service grants require a
runtime module. See [Package services](#package-services).

A version 4 manifest may add `capabilities.realtime.jobs`:
exactly one job with a stable `id` and `intervalSeconds` (5 to 60).
Its ID must differ from each ordinary job ID.
The install review shows this request as high-frequency background activity.
The request requires a runtime module with the `run_job` export.
Versions 1 to 3 reject this field.

A version 5 manifest may add `settings` and `capabilities.connections`.
See [Settings and connections](#settings-and-connections). Versions 1 to 4
reject these fields.

A version 6 manifest may add `feeds`. See [Feeds](#feeds). Versions 1 to 5
reject this field.

Capabilities are requests, not grants. The install review shows every
request before anything installs. Network, background, storage, and
service and realtime requests require a runtime module. The Studio interface may
stand alone. A version 1 manifest requests no capabilities.

Two validators enforce the same rules: the TypeScript validator in
`@tilecast/package-sdk` for authoring time, and the server-authoritative Go
parser in `packages/package-sdk/go`. The fixtures in
`packages/package-sdk/testdata/manifests/` run through both. The portable
JSON Schema is generated from the Zod source with
`npm run packages:generate`.

## Settings and connections

A version 5 package declares host-owned configuration. Tilecast stores,
validates, audits, and edits it. The guest reads it through services and
never holds a secret value.

- `settings.organization`: 1 to 64 fields in the `package` profile of
  [the configuration schema](config-schema.md). The profile has the event
  controls and two more: `secret` (a write-only value) and `connection` (a
  connection record of the same package). A `connection` field names only
  declared connections. A package has no screen settings. Settings need a
  runtime module.
- `capabilities.connections`: one to eight connections. Each has an `id`,
  a `title`, an optional `description`, one to eight `hosts`, the
  `methods` (`GET`, `HEAD`, or both), `maxResponseBytes` (1 KiB to 1 MiB),
  and `timeoutSeconds` (1 to 10). A host is an exact public DNS name. The
  request goes to that host over HTTPS on the default port.
- A connection needs the `http.fetch@1` grant, and that grant needs a
  connection. The guest reads the settings through the `settings.read@1`
  grant.

The install review shows each connection with its hosts, methods, and
bounds, and says that Tilecast adds the credentials from the package's
settings. An account with `plugins.manage` edits the settings at
`PUT /api/v1/packages/{packageId}/settings/organization` and the connection
records at `/api/v1/plugins/{packageId}/connections`, the routes of a
Plugin Manifest API 3 plugin. Studio shows **Settings** and
**Connections** on the package page and reuses the generated plugin pages.
An account with `plugins.use` reads the settings document.

An update can retire a settings field. The host keeps the stored value for
a rollback, but no reader gets it, so Studio never sends it back. A save
that races an update or rollback of its package answers `409` with the code
`package_changed`. A request from a guest that an update replaced answers
`connection_unavailable`: the host prepares each request with the
declarations of the activation that the guest runs under.

Update and rollback keep the settings, the secrets, and the connection
records. Removal deletes them in the removal transaction. A reinstall
starts with none. Migration `00161` lets the host tables hold a package
ID. No stored package data changes.

See [Package services](package-services.md#settings-and-connections) for
the service contract and [Installed plugin parity](plugin-installed-parity.md)
for the shared owner.

## Feeds

A version 6 package publishes data that operators show in their own Widgets
and Layouts.

```json
{
  "apiVersion": 6,
  "feeds": [
    {
      "id": "screens",
      "version": 1,
      "title": "Screen status",
      "expectedRefreshSeconds": 300,
      "fields": [
        {
          "key": "name",
          "label": "Screen",
          "control": "text",
          "required": true,
          "maxLength": 120
        }
      ]
    }
  ],
  "capabilities": {
    "services": [{ "id": "feeds.publish", "version": 1 }]
  }
}
```

- `feeds`: one to eight feeds. A feed needs a runtime module and the
  `feeds.publish@1` grant. That grant needs a feed.
- `id`: `^[a-z][a-z0-9_]{0,39}$`. `<package id>.<feed id>` is the Data Source
  provider. It has at most 80 characters and never changes.
- `version`: 1 to 999.
- `title` and `description`: at most 80 and 280 characters.
- `expectedRefreshSeconds`: 60 to 604,800.
- `fields`: one to sixteen [configuration schema](config-schema.md) fields.
  The `control` is `text`, `multiline_text`, `select`, `number`, `integer`,
  `boolean`, `date`, `datetime`, or `url`. A text field has a `maxLength` of
  at most 4,096. A field has no default.

The host creates the Data Source at activation. Installation creates no
Widget, Playlist, or Layout. See [Plugin feeds](plugin-feeds.md#installed-packages)
for publication, updates, removal, and offline expiry.

## Namespaces

Every contribution ID equals its package ID or lives beneath it:
`acme.athletics.scoreboard` belongs to `acme.athletics`, while
`acme.athletics2` does not. One identity has one supplier: the installer
refuses a contribution that another package or the release already
supplies. Registry location is not identity; moving a package between
registries never changes what it is.

## OCI artifact layout

A package travels as a standard OCI image, version 1:

- Artifact type: `application/vnd.tilecast.package.v1+json`.
- Config blob: `application/vnd.tilecast.package.config.v1+json`, carrying
  the manifest JSON.
- Content blobs: `application/vnd.tilecast.package.content.v1.tar+gzip`,
  carrying gzip tar archives of package files.

The package SDK writes this layout. `tilecast-package pack`
(`packages/package-sdk/go/cmd/tilecast-package`) archives the runtime
module, the Studio interface entry, and every file below each contribution
path, and writes the layout with the manifest as the config blob. The
archive holds regular files only, sorted, with fixed modes, owners, and
times, so the same package gives the same digest on every machine with the
same Go toolchain. The image has the reference name `package`, so
`oras cp --from-oci-layout <dir>:package <reference>` pushes it.
`tilecast-package validate` parses the manifest with the Server's parser
and checks every named file. The Server's `WriteLayout` uses the same
writer. `TestSDKPackedPackagesVerify` runs each packed sample and the
starter template through the verifier.

`VerifyLayout` in `internal/extensions/packages` opens an OCI image layout,
verifies every digest it follows, and returns the validated manifest with
the artifact digest the installer pins. A missing file, digest mismatch,
wrong media type, invalid manifest, or oversized blob fails closed with no
partial result. `WriteLayout` likewise propagates every filesystem write
failure instead of returning a usable artifact digest. Limits are 1 MiB
for layout documents and the manifest, 256 MiB per content blob.

Package content is retained only after the package pipeline validates the
container, manifest, provenance, and contribution paths. Runtime modules and
Widget bundles are then handled by their own bounded execution or delivery
contracts; package activation never turns an arbitrary archive path into code.

Remote registry transport resolves tags to digests, pulls the layout,
and feeds this same verifier, so local layouts, offline imports, and
registry pulls share one digest-pinned activation path. Retained package
bytes are re-verified before every reuse. The installer records the
resolved digest; a floating tag is never executed or persisted as the
active address. Retained bytes have no collector: content stays on disk
after removal, and the operator reclaims it by deleting the package
directory under `TILECAST_PACKAGES_ROOT`.

## Installer lifecycle

`internal/extensions/installer` records activations in `installed_packages`
and contribution ownership in `installed_package_contributions`
(migration `00116`). Activation is atomic and revalidates everything:

1. The manifest parses against the package contract.
2. The digest is a `sha256:` digest, never a tag.
3. The source kind, references, signer identity, and trust state are
   internally consistent. Verified packages require a signer identity;
   unsigned development packages cannot carry one.
4. Unsigned installs are refused unless the service allows development
   installs. That allowance is a constructor choice, never a request flag.
5. The Tilecast compatibility range holds for the running Stable or Beta release.
   Development builds (`0.0.0-dev`) permit tests with any valid release range.
   This does not change the other validation or trust checks.
6. Every derived contribution exactly matches one declared manifest
   `(type, path)`, sits inside the package namespace, and every declared
   contribution is accounted for.
7. Nothing else supplies the same contribution identity.

An update snapshots the replaced activation — digest, version, source,
registry, signer/trust provenance, manifest document, and contribution rows —
as the rollback target. Rollback restores the complete prior activation and
revalidates it like a fresh activation, so
a server upgrade that moved past its compatibility range refuses rather
than reviving an incompatible package. Rollback is single-level and clears
the snapshot. Removal deletes the row; contribution rows cascade.

Install, update, rollback, and removal each write one audit record with
resource type `package` and the version, digest, and trust state in the
metadata.

## External content contributions

Activation makes a package's declarative `widget` and `data_source`
contributions effective. The contributions service
(`internal/extensions/contributions`) reads the installed manifests after
every install, update, rollback, and removal, decodes the contributed
definitions through the same validators as built-in definitions, and swaps
the result into the services as one immutable snapshot. There is no partial
read: every request sees the definitions from one complete rebuild. A
package whose contribution fails to decode is skipped and logged; the
remaining packages still compose. Boot warns on skips and fails fast on a
rebuild that is not skip-only.

A rebuild after a lifecycle mutation runs after the activation commits, so a
failure cannot undo the mutation. If that rebuild fails and is not skip-only
(for example, the Server cannot read the installed packages), the Server logs
the error and retries the rebuild in the background. The first retry runs
after one second. The delay doubles up to one minute. The retry stops after
the first rebuild that is skip-only, or after a later lifecycle rebuild
succeeds. Until then, the previous snapshot stays active.

Each nested definition ID is qualified under its package ID, so a Data
Source provider reads `<package-id>.<nested-id>` (migration `00121` widens
the provider checks to accept dots). Qualification keeps provenance inside
the provider string: refresh states, error codes, and audit records name
the supplying package without a further lookup. External definitions use
the definition-keyed adapters only (`http_records`, `manual_object`,
`manual_records`); provider-keyed native adapters stay unavailable to
packages. External plugin behavior runs in the Wasm host below. It never
joins the content catalog.

## Player bundle delivery

Reviews of plugin contributions read their descriptors from the verified
artifact. Studio shows the allowed Player surfaces and priority tier. The
extracted descriptor must match its authenticated layer bytes. Custom package
activation also checks the reviewed runtime, capability requests, and
contribution list against the published manifest. A changed permission fails
the cross-check. Marketplace listings provide identity only; their verified
artifact supplies execution permissions before review.

A Widget contribution may ship an execution bundle at the fixed path
`runtime/index.js` inside the package. The pipeline records the bundle SHA-256
and size in the contribution snapshot at install time; a Widget presentation
that names a bundle without one compiles to no component and never reaches a
manifest.

Device-authenticated Players fetch the bundle from
`GET /api/v1/player/packages/{packageId}/widgets/{widgetId}`, with `HEAD`
for inspection. The server serves only the installed, verified bundle bytes
for an active credential; disabled screens and revoked credentials are
rejected before file access. The manifest `package` block carries the same
SHA-256 and size, so the Player verifies the download before activation.
Bundle bytes are content-addressed and pinned like media; removal of the
package invalidates the route.

Frame-capable Players fetch the executable document from
`GET /api/v1/player/packages/{packageId}/widgets/{widgetId}/frame`, with
`HEAD` for inspection. The server assembles the document deterministically
from the same retained verified bundle through the generated sandbox
assembler, so manifest compilation and the endpoint agree on the exact
bytes, SHA-256, and size. No second package copy is stored for the frame;
the bundle stays the one authoritative artifact and the frame metadata is
snapshotted beside it. The response carries the Player frame `sandbox`
policy.

Studio previews the same contribution through
`GET /api/v1/packages/{packageId}/widgets/{widgetId}/frame`, readable by
any signed-in account. The endpoint interpolates the verified bundle
into the generated sandbox frame template and serves the document with
a `sandbox` response policy, so the external code runs at an opaque
origin even when opened top-level. Unknown packages and missing
bundles share one `package_widget_unavailable` 404, mirroring the
player endpoint.

## Widget gallery images

A Widget contribution may ship one gallery image at the fixed path
`gallery/preview.webp` in its contribution directory. Studio shows it in the
Widget Explorer. The manifest does not name it, so the manifest cannot steer the
Server at another file.

The image must pass these checks:

- It is a still WebP image that decodes completely.
- It is at most 256 KiB.
- Each side is from 64 to 1920 pixels. Use the shape of the Widget: the
  Explorer shows the image whole.
- It is a regular file inside the contribution directory. A link is not
  accepted.

The checks run when the package is installed or updated, and installation fails
for an unusable image. A package that was installed before the checks, and then
fails them when the catalog is rebuilt, stays installed. Its Widget shows its
icon.

The Server reads the image from the verified content of the package and sets
`galleryPreview` on the Widget definition of the catalog. The address of the
image is `GET /api/v1/packages/{packageId}/widgets/{widgetId}/preview`, which
needs the same capabilities as the preview frame. The address carries the hash
of the image, so a new image has a new address. The image is tied to the package
and version that supply it. Studio does not load an image from any other
address, and a package manifest cannot declare `galleryPreview`.

Browsing never runs package code. In the **By Data Source** view, the Explorer
shows the image of a package Widget, not a live render.

## External runtime

A version 2, 3, or 4 package runs server behavior in a capability-based
WebAssembly host (`internal/extensions/wasm`, engine wazero). The host
imports one module, `tilecast`, with no WASI. The guest calls six host
functions: key read, key write, approved HTTPS fetch, log line, clock
read, and service call. Nothing else is reachable. The call input window is 16 KiB. The
output window is 16 KiB. A job call times out after 30 seconds. A
Studio interface call times out after 5 seconds.

Package API 1 through 3 retain their input address of zero.
Package API 4 places input at address 32768. Its input window ends at 49152.
The output address stays 16384, with a 16384-byte capacity.
Guests reserve these windows and use the addresses supplied to their exports.
The non-null input address lets a Rust guest read a valid slice.
The exports and host import signatures do not change.

Install validation inspects the module bytes before anything is
retained or executed. The module must carry the Wasm magic and
version, import only the `tilecast` host functions with the exact ABI
signatures, declare bounded non-shared memory, define no start
function, and export the entries its capabilities need: `run_job`
for background jobs, `handle_ui_request` for Studio interface calls.
Anything else fails closed. The Studio entry page must hold 1 byte to
1 MiB.

Grants derive from the install review. Key storage scopes to the
package: 128-byte keys, 64 KiB values, 1 MiB total per package. A
package that also declares the `storage.kv@1` service grant reads and
writes the same namespace through `tilecast.call_v1`, and can also
compare and write, and delete a key. See
[Plugin storage and timers](plugin-storage.md).
Approved fetch allows one GET over HTTPS only, to listed hosts only, on
port 443. The host refuses a URL outside the list before it resolves a
name. The request then goes through the shared outbound engine
(`internal/outbound`), the same engine as `http.fetch@1`. The engine
resolves the host once, refuses loopback, link-local, private, carrier
NAT, and other special-use addresses, and dials only an address that it
checked. It follows no redirects and uses no environment proxy. One
response body caps at 1 MiB. One request times out after 10 seconds. A
response status outside 200 to 299 is a failure. Log lines cap at a bounded length and carry the
package ID. The clock is wall time in milliseconds.

The scheduler runs declared jobs on their intervals
(`external_plugin_jobs`, migration `00122`). It claims due rows with
one atomic update under `SELECT ... FOR UPDATE SKIP LOCKED`, so two
server processes never run the same job twice. A claim holds a
five-minute lease. Execution is at-least-once: a crash mid-run
re-runs the job after the lease expires. A guest failure records
`last_status = error` with the message and reschedules on the same
interval. The scheduler reads the interval from the stored job row when
a run ends. A package update that changes the interval while the job runs
therefore sets the next run time. The first overdue pass runs at startup,
then the scheduler polls every minute.

The realtime scheduler uses a separate one-second due scan.
It claims at most four jobs per pass and runs at most four guests at once.
A realtime claim holds a fifteen-second lease.
The host limits the complete invocation to four seconds.
An approved fetch within this invocation has a three-second limit.
The scheduler skips missed intervals after a delayed run.
It does not run a queue of missed polls.
The ordinary scheduler keeps its minute-based intervals and thirty-second
invocation limit.

Each claim carries an application-generated claim token and an activation
epoch. Completion updates only that claim and epoch.
Update, rollback, and reinstall create a new execution epoch.
The host checks the epoch before execution.
It checks running guests once per second and cancels a stale guest.
Guest service calls and storage mutations check the epoch under the package
lifecycle fence. A stale guest cannot publish data during cancellation delay.
Package storage survives update and rollback.
Reinstall creates a new storage epoch and starts with empty storage.
A delayed cleanup cannot delete the storage of a new installation.
The host caches at most eight verified module byte sets in memory.
A cache miss reads the retained verified artifact again.

The Studio interface serves the entry page from
`GET /api/v1/packages/{packageId}/studio/frame`, readable by any
signed-in account. The response carries an opaque-origin `sandbox`
policy with `allow-scripts` only: no network, no workers, no forms,
no subresource loads. The page must be self-contained. Unknown
packages and packages without the capability share one
`package_studio_unavailable` 404.

The frame holds no credentials. It sends calls over a `MessageChannel`
bound to its document, and the parent relays them with the dashboard
session and CSRF token over
`POST /api/v1/packages/{packageId}/studio/bridge`. Owner and
Administrator only, like every package operation. The request carries
base64 input over the 16 KiB call window. A successful invocation
always answers 200 with the guest status code and base64 output.
Negative status codes are guest errors. Transport and host failures
become errors.

The bridge frame protocol starts with a hello: the page posts
`{source: "tilecast-studio-ui", kind: "studio-hello"}` to the Studio
parent, which answers once with `{source, kind: "studio-handshake"}`
and the frame's port. The hello must come from the frame's own window
at the opaque origin. Calls then cross the port as `{source, id,
input}` with answers as `{source, id, status, output}` back. A failed
relay answers `status: -1` with `error: "bridge_failed"`.

The page can tell the parent how tall its content wants to be. It posts
`{source, kind: "studio-resize", height}` over the same port, where
`height` is a finite number of CSS pixels greater than 0 and at most 100000. The message has exactly those three fields. The parent ignores
any other shape, and it ignores anything that arrives on the window bus
instead of the port. The parent rounds the height and clamps it to 200
through 680 pixels. A frame starts at 280 pixels. A page taller than the
maximum scrolls inside the frame. The parent animates the change only
when the person has not asked for reduced motion.

A reload or navigation destroys the document's port, and the parent never sends
the channel to a newly loaded document: the connection dies with the
original document, and the host reports the interface unavailable.

`GET /api/v1/packages/{packageId}/jobs` reports the declared jobs
with the scheduler cursor: next run, last outcome, and consecutive
failures. Any signed-in account may read it.

Lifecycle keeps execution state aligned with activation. Install and
update reconcile the job rows. Update and rollback evict the replaced
digest from the compile cache and keep storage. Removal evicts the
digest, deletes the package keys, and deletes the job rows, so a
reinstall starts clean. Package bytes stay retained like any
activation.

The installer commit is the durability boundary: execution state
reconciles after it, and a reconciliation failure logs loudly without
failing the API. The job sync is idempotent and reruns on every
lifecycle mutation, and stale rows cannot execute, because the
scheduler re-validates each job against the installed manifest before
it invokes the guest.

## Package services

A version 3 package calls versioned Tilecast services through one
host function, `tilecast.call_v1`. The service registry
(`internal/extensions/services`) owns the service inventory. Each
service has a version, fixed operations, allowed contexts, and a
category. The install review resolves every grant against the
registry and shows the operations it unlocks. An unknown service or
version fails the review, the install, and the activation. The table
lists the version 1 services that packages most often use; the
[service contract](package-services.md#inventory) has the full
inventory.

| Service                          | Category  | Operations                                                                                                                                                              |
| -------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `organization.read@1`            | read      | `get`                                                                                                                                                                   |
| `instance.read@1`                | read      | `get`                                                                                                                                                                   |
| `screens.read@1`                 | read      | `list`, `get`                                                                                                                                                           |
| `targets.resolve@1`              | read      | `resolve`                                                                                                                                                               |
| `content.read@1`                 | read      | `playlists.list`, `playlists.get`, `layouts.list`, `layouts.get`, `datasources.list`, `datasources.get`, `schedules.list`, `schedules.get`, `groups.list`, `groups.get` |
| `managed-presentations.manage@1` | manage    | `ensure`, `update-data`, `get`                                                                                                                                          |
| `takeovers.manage@1`             | manage    | `activate`, `cancel`                                                                                                                                                    |
| `users.read-basic@1`             | directory | `get`, `search`, `list-by-role`                                                                                                                                         |
| `audit.write@1`                  | audit     | `write`                                                                                                                                                                 |
| `players.display-control@1`      | manage    | `display.power`, `display.input`, `display.volume`, `display.mute`, `display.brightness`                                                                                |
| `settings.read@1`                | read      | `get` (version 5)                                                                                                                                                       |
| `feeds.publish@1`                | manage    | `publish`, `revision` (version 6, for a declared feed)                                                                                                                  |
| `http.fetch@1`                   | read      | `request` (version 5, through a declared connection)                                                                                                                    |

An operation token joins service and method:
`capability@version/method`, for example
`screens.read@1/list`. Tokens cap at 128 bytes. Inputs and answers are
JSON: at most 32 KiB in, at most 64 KiB out. An executed call answers
an envelope: `{ok: true, data}` or `{ok: false, error}` with a typed
domain failure (`invalid_input`, `not_found`, `forbidden`,
`conflict`, `too_large`, `unavailable`). A transport refusal never
reaches the envelope: the import answers a stable negative code for an
unknown operation (-7), a missing grant (-5), an oversized call (-3),
or a host failure (-2).

Two contexts bound every call. Background jobs run as the system with
no user actor. Studio interface calls run as the signed-in account
with the dashboard role and scope policy of the operation. A missing
grant, a forbidden context, or an invalid actor denies the call. Reads
reuse the domain and shared-host services with Studio scoping.
Mutations run through the canonical domain services with
same-transaction audit and after-commit fan-out, so package writes
obey the same rules as dashboard writes.

Four services carry extra rules. The managed service owns one data
source, one widget, and one playlist per package; the guest never
names another package's rows. The takeover service applies canonical
takeover validation and refuses paths a package cannot confirm, such
as re-authentication. The audit service accepts only actions under the
`package.` namespace with bounded metadata, attributed to the package.
The player service maps each operation through the Player Capability
registry to one persistent command, and only for screens that report
the matching capability. See [Player
capabilities](player-capabilities.md).

The reference guest SDK (`packages/package-guest-sdk`) owns the unsafe
boundary, the envelope parsing, and the typed shapes for the small
stable responses. Large domain documents cross as JSON values. The
Hello Services sample (`packages/package-samples/hello-services`)
shows the full path: a scheduled job that reads screens and writes one
audit event. The server suite runs its committed module through the
real host. The full contract lives in [External package service
capabilities](package-services.md).

## Managed playlist assignment

This section describes the released compatibility contract. A package moves
off it by handing its data to a feed; see
[Legacy managed presentations](#legacy-managed-presentations). The service and
the assignment routes stay for packages that have not moved.

A package that uses `managed-presentations.manage@1` has one managed
playlist. Studio shows it separately from editable playlists in **Content
→ Playlists** and on the installed package detail page. Operators can preview,
assign, or schedule it without changing the package's content.

`GET /api/v1/package-playlists` lists the managed playlist of each
installed package: the playlist ID, the playlist name, the package ID, the
package name, and the package version. The route requires the
`playlist.read` capability and the `read` scope. It returns no screen data,
so it has no screen access rule.

Studio offers managed presentations in screen and Display Group assignment,
bulk assignment, schedules, Layout playlist zones, and Quick Present. In
an editable playlist, **Add → Managed presentation** references the same
live Widget rather than copying content or nesting playlists. Editors control
the item's duration and transition, while the package controls its data
and Widget configuration. Asset access and Widget read permission still
apply when adding that reference.

Studio shows these choices only while `GET /api/v1/package-playlists`
returns a managed playlist. Without one, the playlist editor has no
**Add → Managed presentation** action, the playlist library has no managed
section, and Display Group assignment has no package group. The installed
package page shows the managed presentation when the package requests
`managed-presentations.manage@1` or when the presentation exists. After a
feed adoption, that page keeps the presentation and its **Create editable
copy** action. Studio shows that action only to an account with
`widget.edit` and access to the whole content library.

The assignment uses the ordinary routes:
`PUT /api/v1/screens/{id}/playlist-assignment` and
`PUT /api/v1/screen-groups/{id}/playlist-assignment`. These routes apply
screen access, the Content Review gate, the readiness checks, and the
Player version check. An inaccessible screen or Display Group answers
`404`. The audit log records `screen.playlist_assigned` or
`sync_group.playlist_assigned` with the account that made the assignment.

Content access does not apply to selecting the managed playlist itself.
It does apply to reusing the backing Widget in an editable playlist.
The managed playlist remains separate from editable library content. See
[Access control](access-control.md#known-limitations).

### Protection

Every playlist change route answers `409` `playlist_managed` for a
system-managed playlist. These routes rename, edit items, reorder,
change the tag rule, duplicate, publish, restore a revision, and delete.
A managed playlist has no draft. Thus the submission route
(`POST /api/v1/content-submissions/playlist/{id}`) and the publication
history routes (`restore-draft` and `rollback`) also answer `409`
`playlist_managed`. A published submission writes a new playlist
revision, and only the package may change the playlist. Reads continue
to work. Only the package changes the playlist, through
`managed-presentations.manage@1`. Only package removal deletes it. The backing Widget also refuses operator
mutation with `409 asset_managed`.

### Removal and the assignment race

Package removal locks the managed playlist row `FOR UPDATE`. Then it
locks the backing Widget asset and counts uses of the playlist and Widget,
including editable playlist drafts and published content. A use blocks removal
with the kind `managed_playlist`. Composition takes a matching shared asset
lock before saving the reference.

A screen or Display Group assignment takes a `FOR SHARE` lock on the live
playlist row before it writes the assignment row. The lock and the
removal lock conflict:

- If the assignment locks first, removal waits for the assignment to
  commit. Then removal counts the assignment and refuses.
- If removal locks first, the assignment waits for removal to commit.
  Then the assignment reads the row again, finds the playlist deleted,
  and answers `404` `playlist_not_found`. It writes nothing.

The same lock applies to every playlist assignment. Playlist deletion
uses the same `FOR UPDATE` lock, so it has the same guarantee.

### Lifecycle

- Before the first package job creates the managed presentation, the
  package has no managed playlist. The list does not show the package.
- An update or a rollback keeps the managed playlist. Assignments stay.
  The list shows the new package version.
- Removal deletes the managed playlist. The list does not show it, and
  an assignment that names it answers `404`.

### Content Review

The Content Review gate applies to a managed playlist. There is no
package exemption and no separate approval policy. When the installation
requires review, a screen or Display Group assignment answers `409`
`content_not_approved` until a reviewer approves the current playlist
revision. Readiness also checks the source approval when a managed playlist
or its Widget is reused in another presentation or schedule. Publication
checks the visible managed dependencies of the submitted snapshot.
Hidden Layout placements stay in the dependency index for removal checks,
but do not reach the Player.

If a policy change blocks a previously assigned presentation, the manifest
and current Playback Plan omit that presentation. Other schedules and
Takeovers retain their precedence. A failed scheduled publication keeps the
last published revision.

A reviewer approves a managed playlist in the current-revision review
queue:

1. `GET /api/v1/content-reviews` lists the managed playlist like other
   playlists. The item also has `packageId` and `packageName`.
2. `POST /api/v1/content-reviews/playlist/{id}` records the decision for
   the current revision. The route requires the `content.review`
   capability. The audit log records `content.review_approved` or
   `content.review_rejected`.

Studio shows the package name in the queue and in the review sheet. When
an assignment answers `content_not_approved`, Studio shows the reason and
a link to **Content review** on the screen page and on the Display Group
**Playback** tab. An account that cannot open Content review sees who can
approve the playlist.

Approval follows the playlist revision. A data refresh does not change
the revision:

- The `update-data` operation of `managed-presentations.manage@1` writes
  only the managed Data Source and its cached payload. It bumps the manifests of the screens
  that show the playlist. It does not change `playlists.revision`. An
  approval stays valid after a data refresh.
- The package does not change the playlist structure in place. A later
  `ensure` call returns the existing playlist and ignores a changed
  Widget configuration. If the managed rows are gone,
  the call creates a new playlist with a new ID at revision 1. That
  playlist has no approval and needs review.
- A new revision of a managed playlist needs a new approval, the same as
  for library content.

Installation, update, and rollback of the package keep their own review:
the operator approves the package and its grants on the install review.

## Legacy managed presentations

A version 6 package can declare that one of its feeds takes over the data of
the managed presentation that an earlier version created through
`managed-presentations.manage@1`:

```json
{
  "apiVersion": 6,
  "migrations": {
    "managedPresentation": {
      "dataSource": "acme.fleet-monitor.fleet",
      "feed": "screens",
      "fromVersions": "<2.0.0"
    }
  }
}
```

- `dataSource` is the Data Source provider that the legacy managed Data
  Source uses, an identity of the package.
- `feed` is a declared feed of the same manifest.
- `fromVersions` limits the installed versions it applies to, in the syntax of
  the `tilecast.version` range. Omit it for every earlier version.
- A manifest with `migrations` cannot request `managed-presentations.manage`.

The package runs no migration code. The host does the move in the update's
own transaction, with the activation fence and the installation row locked:

1. It checks the managed Data Source, its provider, and its fields. The legacy
   data must be records. Each legacy field must be a feed field with the same
   key and type.
2. It checks every screen that shows the Data Source through assignments,
   Display Groups, schedules, Takeovers, and overrides, including a Quick
   Present of the Widget. It follows only the Widgets, Playlists, and
   published Layouts that contain the Data Source. Each Player must report
   `data.expiry@1`.
3. The Data Source keeps its ID and becomes the feed's dataset. Its provider
   changes to `<package id>.<feed id>`. The legacy Widget binds it as before.
4. The last legacy records, normalized through the feed's fields, are the first
   revision. They are valid for twice `expectedRefreshSeconds`, at most 72
   hours and never past the expiry of the legacy data. Expired legacy data
   becomes an empty first revision.
5. The managed row is marked adopted, the audit log records
   `package.feed.adopted`, and the affected manifests change after the commit.

The legacy Widget and Playlist keep their IDs, `system_managed` protection,
approvals, assignments, and schedules. Only the data changes owner.

### Update review

`POST /api/v1/packages/{packageId}/update-check` adds `adoption` when the
available version declares a migration that applies and no feed has taken over
yet: the feed, the legacy Data Source, Widget, and Playlist, how many places
use them (`uses`), and the screens that cannot show the feed (`blocked`).

`POST /api/v1/packages/{packageId}/update` needs `"adoptLegacy": true` for such
an update. Without it the update answers `409 adoption_confirmation_required`
with the same plan and changes nothing. A move the host cannot make answers
`409 adoption_refused` with a reason and keeps the installed version:

- a legacy record that does not fit the feed's fields, or a field the feed
  lacks or types differently;
- a screen whose Player cannot remove expired data;
- an installed version outside `fromVersions`;
- a legacy Data Source with another provider;
- content that already shows the feed's own, earlier dataset.

### After the move

- `managed-presentations.manage@1` answers `conflict` to `ensure` and
  `update-data` for the package. It never recreates the presentation.
- A rollback or update to a version that requests
  `managed-presentations.manage` answers `409 legacy_version_incompatible`.
  The installation stays at its current version.
- `POST /api/v1/widgets/{id}/editable-copy` makes an ordinary Widget with the
  legacy Widget's definition and configuration, bound to the same Data Source.
  It needs `widget.edit`, read access to the legacy Widget, and the whole
  library. Before the move it answers `409 managed_not_adopted`. Replace
  references to the legacy Playlist or Widget through ordinary editing and
  review; nothing changes them automatically.
- Removal keeps the legacy rules: it refuses with `package_in_use` while
  content uses the legacy Playlist or Widget, and otherwise deletes them with
  the feed and its Data Source.

`TestExternalPackageUpdateAdoptsLegacyFixture` in
`apps/server/internal/extensions/wasm` tests this update for a built package.
Set `TILECAST_LEGACY_PACKAGE_FIXTURE` to the directory of the legacy version
and `TILECAST_FEED_PACKAGE_FIXTURE` to the directory of the feed version. The
test runs the legacy jobs once, assigns the managed Playlist to a screen,
updates with the adoption confirmed, and runs the new jobs. It checks the
adopted records, the legacy Widget provider, the new publication, and the
refused rollback. Without the two variables, the test is skipped.

## Sources

A package installs from exactly one source kind:

- `marketplace`: a listing in the official Tilecast catalog. See
  [Marketplace](marketplace.md). The listing pins identity, version, and
  digest; the pipeline resolves the pinned digest through the same
  registry and provenance path as a custom install.
- `custom`: a public GitHub repository the operator added. The binding
  persists in `custom_package_sources` (migration `00120`): one
  repository supplies one package, enforced in both directions, and the
  binding carries the last verified manifest and digest. Removing the
  installation keeps the binding for reinstall.

## GitHub resolution

`POST /api/v1/plugin-store/resolve-github` resolves a repository URL to
an install review and persists nothing:

1. The URL parses as a public GitHub repository. Anything else answers
   `invalid_repository`; private or missing repositories answer
   `repository_private` or `repository_not_found`.
2. The latest published release names the artifact: its tag must be a
   usable OCI tag (`release_tag_unusable` otherwise).
3. `tilecast.package.json` is read at that tag. A missing or invalid
   manifest answers `manifest_not_found` or `manifest_invalid`.
   When this server cannot run the latest release, the resolution uses the
   newest earlier release that it can run. It looks at up to 10 earlier
   releases. If it finds none, the review shows the latest release as
   incompatible.
4. The registry resolves the manifest's OCI reference at the release tag
   to an immutable digest (`no_published_package` when the tag carries
   no artifact).
5. Sigstore provenance for the digest is verified against the
   repository's GitHub Actions identity. No verifying provenance answers
   `package_unsigned`. Unreachable trust infrastructure fails closed
   with `trust_unavailable`.

The review shows identity, version, compatibility with the running
release, contributions, the runtime module and capability requests of
a version 2 package, digest, release, and provenance. Installing
re-resolves fresh and cross-checks package ID, version, OCI reference,
and Tilecast range between the review and the published artifact; a
drift answers `package_mismatch` and installs nothing.

`POST /api/v1/plugin-store/{packageId}/resolve` gives a marketplace
listing the same review step before activation. The digest of the offered
release is already recorded, so no tag resolves; the artifact still verifies
provenance, pulls by digest, and reads the published manifest. The
manifest — not the listing — is authoritative for capabilities, and
Studio shows the same review and requires confirmation before the
install activates. Unknown listings answer `plugin_not_found`.

Only GitHub repositories install in this release
(`repository_not_supported` otherwise).

## Update, rollback, and removal

`POST /api/v1/packages/{packageId}/update-check` resolves the latest
artifact without activating anything: a custom package re-resolves its
repository, and a marketplace package reads the catalog and the
[releases](marketplace.md#releases) of its repository first. The
check answers the installed package plus the latest review when an
update is available. When the check can read the artifact, each review
contribution also carries its package-qualified `id`, so Studio shows an
ID change even when the contribution path stays the same. A review that
could not read the artifact omits `id`, and Studio then compares by type
and path only.

`POST /api/v1/plugin-store/{packageId}/install` can carry the `digest` that
the review showed. If the server now resolves a different artifact, it answers
`install_review_expired` and installs nothing.

`POST /api/v1/packages/{packageId}/update` takes the digest the check
approved, re-resolves fresh, and activates only when the digest still
matches. A stale digest answers `update_check_expired`: check again and
confirm the new digest. Rollback restores the previous activation
(`no_rollback` when there is none). Removal deletes the installation
and its contribution rows; the custom binding, when any, survives.

Removal also deletes the package's managed presentation, the data
source, widget, and playlist that `managed-presentations.manage@1`
created, and its settings, secrets, and connection records. The system
owns these rows, so their own use does not block removal. Removal is
refused while a screen, a Display Group, a schedule, a Layout, a
takeover, or a running override still uses the managed playlist, or a
library Playlist, a Layout, or a running Quick Present uses its Widget: the
blocker has the kind `managed_playlist`. Remove those uses first. See
[Managed playlist assignment](#managed-playlist-assignment).

Removal, update, and rollback are refused with `package_in_use` (HTTP 409) while content still uses a contribution the operation would drop.
The error names the package, the action, and each blocking resource with
its count, so the operator deletes the listed Widgets or Data Sources
first. Removal is therefore never a way to delete a site's content:
delete the content, then remove the package. Update answers the same
error when the new version drops a contribution that content still
uses; rollback answers it when the restored version would.

Creation of a package Widget or Data Source takes part in the same
serialization. The create transaction takes a share lock on the
installation row, then checks again that the package is installed at the
activation digest of the definition it resolved and that it still
contributes that Widget or Data Source. Removal, update, and rollback
take the same row `FOR UPDATE` before they count content. If the
lifecycle change commits first, creation answers `409 plugin_not_installed`
and inserts nothing. If creation commits first, the lifecycle change
counts the new row and answers `package_in_use`.

An update activates only the installation that its check observed.
`Activate` receives that installation digest and compares it again after
it locks the installation row. If a removal or another update ran while
the update prepared its artifact, the update answers `update_check_expired`
and changes nothing. A removed package stays removed.

Reads (`GET /api/v1/packages`, `GET /api/v1/packages/{packageId}`)
answer any signed-in role. Resolution, install, update, rollback, and
removal require Owner or Administrator with a CSRF token. The store
serves custom entries with source kind `custom` and the repository URL
as provenance; they carry no curated listing metadata and no update
flag, since freshness needs a live re-resolution.

## Configuration

- `TILECAST_PACKAGES_ROOT` (default `/data/packages`): retained package
  bytes. Back this directory up with the database.
- `TILECAST_ALLOW_UNSIGNED_EXTENSIONS` (default `false`): development
  builds only. Stable releases refuse unsigned packages even when this
  is set.
- `TILECAST_GITHUB_TOKEN` (optional): raises GitHub API rate limits for
  resolution. Never required for public repositories.

## Backup and restore

The database snapshot carries the package tables like any other table, so
a restore brings activations back exactly. The backup manifest also pins a
per-package summary — exact IDs, versions, digests, sources, and signer
identities — so an operator names what a backup holds without restoring
it. The summary is additive: older archives decode without it and remain
valid.

## Boundaries

The current package system includes format validation, installed state, OCI
layout verification, registry fetching, Sigstore provenance verification,
activation with rollback, effective external content contributions,
removal/update/rollback blockers, backup metadata, package HTTP endpoints,
custom repository bindings, Studio package management, Player bundle delivery,
the Widget sandbox preview, and the external Wasm runtime with background jobs
and the Studio interface. Private registry authentication and a package-bytes
collector are not part of the current contract.
