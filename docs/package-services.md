# External package service capabilities

Version 3, 4, and 5 external packages call versioned Tilecast services through
one host function, `tilecast.call_v1`. This document is the service
contract: the inventory, the operation shapes, the transport, the
contexts, and the guest SDK. The manifest side lives in [Extension
packages](packages.md).

## External artifact qualification

The Wasm integration suite can read a third-party OCI layout and a scenario
from that package's repository. Set `TILECAST_EXTERNAL_PACKAGE_FIXTURE` to the
layout directory and `TILECAST_EXTERNAL_PACKAGE_SCENARIO` to its JSON scenario.
Run `go test -race ./internal/extensions/wasm -run TestExternalPackageFixture`
from `apps/server` with `TEST_DATABASE_URL` set. The configured database role
must create temporary databases. The test uses the real verifier, catalog,
guest VM, dispatcher, storage, state service, and realtime scheduler. Network
responses come from the scenario. Package-specific parsing stays in the guest.

The original draft compatibility range must refuse installation. A temporary
test artifact uses a local compatible range to exercise execution. This test
variant is never a published artifact or a compatibility claim. Scenario
steps can exercise UI calls, job outcomes, targeting, update, rollback,
removal, and reinstall. `@screen0`, `@screen1`, `@screen2`, `@group`, and
`@location` bind to test records. `@time:<milliseconds>` binds a source time
relative to the current host time. JSON assertions compare requested fields;
target assertions check all three screens.

### Any package through the public install path

`TestPublicInstallPathAcceptsExternalPackageFixture` in
`internal/extensions/pipeline` runs any package layout through the custom
package install path: repository resolution, the latest release, the
release-tag manifest cross-check, OCI resolution, the provenance gate, the
compatibility gate, the install review, a fresh resolution at install, and
removal. Only the network endpoints and the Sigstore check are test
doubles. Set `TILECAST_EXTERNAL_PACKAGE_FIXTURE` to a layout that
`tilecast-package pack` wrote. Without the variable, the test packs and
runs the starter template (`packages/package-template`). The template's
`scripts/host-test.sh` runs this test from a Tilecast checkout.

## Inventory

The service registry (`internal/extensions/services`) owns the supported
service identities and versions. It is the one Server service vocabulary. A
bundled [Plugin Manifest API 3](plugin-api-v3.md#service-client) plugin calls the
same operations through a generated, typed Go client in the plugin SDK. Each
capability lists its callers: `package`, `bundled`, or both.
`secrets.read@1`, `timers.schedule@1`, `timers.cancel@1`, and
`instances.read@1` are for bundled plugins only.
`storage.kv@1`, `settings.read@1`, `http.fetch@1`, and `feeds.publish@1`
serve packages and bundled plugins. See [Settings and connections](#settings-and-connections). See
[Plugin storage and timers](plugin-storage.md),
[Plugin feeds](plugin-feeds.md), and
[Installed plugin parity](plugin-installed-parity.md) for the reason of each
exception. The old
package `http_fetch` import keeps its own contract. A package grant for a
bundled-only service fails closed, like an unknown one. The `system` context
now has a producer: a bundled plugin's Player projection. A grant for an unknown version fails
closed. The install review resolves every grant against
the registry and shows the operations it unlocks. An unknown service
fails the review, the install, and the activation.

Read services answer domain facts. `organization.read@1/get` takes no
arguments and answers the installation organization. `instance.read@1`
answers installation facts. `screens.read@1/list` takes paging input
and answers non-secret screen facts with reported player
capabilities; `screens.read@1/get` takes an ID. `targets.resolve@1`
validates display targets and resolves them to screen IDs.
`content.read@1` lists and gets playlists, layouts, data sources,
schedules, and screen groups as JSON documents. It is frozen: its
operations, its `page` and `pageSize` pagination, its answers, and its
contexts do not change. `content.read@2` and `activity.read@1` are the
shared read services for packages and bundled plugins, with cursor
pagination and models that the service owns. A `content.read@1` grant does
not reach a `content.read@2` operation. See
[Plugin read services](plugin-read-services.md).
`users.read-basic@1` answers the basic user directory: identifiers,
names, roles, and activity only.

`targets.resolve@2` adds explicit all, a selected screen/group/location union,
and a bounded Studio target picker. Scoped directory selections require a
direct matching account scope. Version 1 keeps its original contract.
See [External Player plugins](external-player-plugins.md#targets).

Manage services mutate through canonical domain services.
`feeds.publish@1` publishes the records of a feed that the package manifest
declares. `publish` replaces every record and names the revision it replaces;
`revision` reads the current one. Operators show the feed in their own Widgets.
Use it for new packages. See [Plugin feeds](plugin-feeds.md#installed-packages).
`managed-presentations.manage@1` owns one data source, one widget, and
one playlist per package: `ensure` creates the set or returns the
existing set unchanged,
`update-data` refreshes the payload, `get` reads the IDs. An operator
assigns the managed playlist to screens and Display Groups and approves
it under Content Review, but cannot change it. See [Managed playlist assignment](packages.md#managed-playlist-assignment).
The service is kept for installed packages only: a new package publishes a
feed. When a later version of the package hands the presentation to a feed,
`ensure` and `update-data` answer a conflict and `get` still reads the IDs.
See [Legacy managed presentations](packages.md#legacy-managed-presentations). For a manual
Data Source (`manual_records` or `manual_object`), the Server projects the
written configuration into the typed payload that the Player reads. It
replaces the `cachedPayload` of the guest. A changed `update-data` write
gives each screen that plays the playlist a new manifest. The guest
never names another package's rows. `takeovers.manage@1` activates and
cancels takeovers under canonical takeover validation; it
refuses paths a package cannot confirm, such as re-authentication. A
package Takeover has the `automation` class, so an operator or an
emergency Takeover on the same screen is shown before it. See
[ADR: Takeover priority classes](adr/takeover-priority.md).
`players.display-control@1` exposes one method per Player Capability
operation (`display.power`, `display.input`, `display.volume`,
`display.mute`, `display.brightness`). A call carries the target
`screenId` and the operation `input`; the server maps the operation
through the Player Capability registry to one persistent command, and
only for screens that report the matching capability. See [Player
capabilities](player-capabilities.md).

`plugin-runtime.state@1` owns configuration and expiring Player state for a
package's own external API 2 plugin contributions. Its operations are `get`,
`configure`, `publish`, and `clear`. Configuration requires an operator.
Publication checks the configuration revision and package execution epoch.
See [External Player plugins](external-player-plugins.md#state-service).

The audit service writes bounded package audit events.
`audit.write@1/write` accepts only actions under the `package.`
namespace with bounded metadata, attributed to the package.

## Transport

`tilecast.call_v1(op_ptr, op_len, in_ptr, in_len, out_ptr, out_cap)`
carries one operation token, one JSON input, and one JSON answer. An
operation token joins service and method: `capability@version/method`,
for example `screens.read@1/list`. Tokens cap at 128 bytes.

Each operation has its own transport bounds in the registry
(`Operation.Limits`). The default is 32 KiB of input and 64 KiB of answer.
A bundled-only operation asks for more only when its domain needs it. A
package operation uses the default, with three exceptions: `storage.kv@1` carries
the 64 KiB value that the `kv_set` import already accepts,
`http.fetch@1/request` uses its own bounds, and `feeds.publish@1/publish`
carries one publication. `http.fetch@1/request` holds a 1 MiB body and a 16 MiB body in
base64; see [Plugin connections](plugin-connections.md#transport-limits). A
package connection limits a response to 1 MiB, so a package answer is
smaller.
`storage.kv@1/set` and `get` hold one 64 KiB value in base64, and
`compareAndSet` holds two; see
[Plugin storage and timers](plugin-storage.md#transport-limits).
`feeds.publish@1/publish` holds a 512 KiB publication plus 128 KiB. No
operation asks for more than 24 MiB. The dispatcher resolves the operation,
decides the caller, the grant, the context, and the actor, and then applies
the operation's input bound. A call that is not granted is denied before its
size matters. The generated plugin SDK catalog and client carry each
operation's bounds.

An executed call answers an envelope: `{ok: true, data}` or `{ok:
false, error}` with a typed domain failure: `invalid_input`,
`not_found`, `forbidden`, `conflict`, `too_large`, or `unavailable`.
Most `unavailable` failures carry a generic message. The cause goes to
the server log and never to the guest. When `playerCommand` reaches a
screen's pending-command limit, it instead returns a specific message
without logging a cause. A transport refusal never reaches the envelope: the import answers a
stable negative code for an unknown operation (-7), a missing grant
(-5), an oversized call (-3), or a host failure (-2). A clipped buffer
writes nothing.

## Contexts

Three contexts bound every call: `studio`, `background`, and `system`.
[Plugin read services](plugin-read-services.md#one-rule-for-unattended-calls)
owns the one rule for packages and bundled plugins. Background jobs and
system callbacks run unattended with no user actor; writes attribute NULL
like every other system write. Studio interface calls run as the signed-in
account. Each Studio call
takes the same capability check and the same `authz` decision as the
matching dashboard route: `screens.read@1/get` and
`players.display-control@1` decide the screen, `content.read@1` decides
the group or schedule as a container, `takeovers.manage@1` decides the
selection or the takeover, and the lists keep the objects that the
single-object decision allows. An object outside the account's screen
access answers `not_found`, like the dashboard's `404`. A missing grant,
a forbidden context, or an invalid actor denies the call before any
domain code runs.

The call context alone decides which rule applies. An unattended call
runs only when the registry lists its context for the operation. It keeps
the install-time grant of the package, sees the installation-wide view of
the operation, and takes no user's screen access or content access. It
never acts as the person who installed or configured the package. A Studio
call without an actor is refused; it never runs as an unattended call. An
unknown context is refused. See [Screen access](screen-scopes.md).

Reads reuse the domain and shared-host services.
Mutations run through the canonical domain services with
same-transaction audit and after-commit fan-out, so package writes
obey the same rules as dashboard writes. No operation runs its own SQL
against domain tables except dispatcher-owned package rows.

## Settings and connections

A version 5 package declares organization settings and connections in its
manifest. See [Extension packages](packages.md#settings-and-connections).
Tilecast stores the settings, the secrets, and the connection records in
the same host records as a [Plugin Manifest API 3](plugin-api-v3.md)
plugin. The package ID is the owner.

`settings.read@1/get` answers the package's organization settings: the
values, the state of each secret (`set` or `not_set`), and the revision. A
package has no screen settings; a request for another scope is refused. A
secret value is never in the answer.

`http.fetch@1/request` sends one request through a connection record of the
package. The guest names the record by its ID, usually the value of a
`connection` setting, and a path or an absolute URL on a declared host. A
header can name a secret setting with a prefix, for example `Authorization`
with the prefix `Bearer `; the host adds the value. The host refuses these
requests before it sends them:

- a record of another package
- a method that the connection does not declare, or a request body
- a host, a port, or a scheme that the connection does not declare
- a forbidden request header, such as `Host` or `Cookie`

The shared outbound engine then sends the request. It checks every
address, follows no redirect to an undeclared host, and applies the
response and time limits of the connection. See
[Plugin connections](plugin-connections.md#package-connections).

Each call also checks the package lifecycle fence. A guest of an earlier
activation cannot send a request after an update, a rollback, or a removal.

## Guest SDK and sample

The reference guest SDK (`packages/package-guest-sdk`) owns the
unsafe boundary, the host-code mapping, the envelope parsing, and the
typed shapes for the small stable responses. Large domain documents
cross as JSON values: guests read the fields they need without the SDK
shadowing every domain type. The SDK builds for
`wasm32-unknown-unknown` and runs its pure logic under host unit
tests.

The Hello Services sample (`packages/package-samples/hello-services`)
shows the full path: a v3 manifest with three service grants, a Rust
guest on the SDK, a real Data Source contribution, and a scheduled job
that reads screens and writes one audit event. The server suite runs
its committed module through the real host: validation,
instantiation, the `run_job` entry, and all three `tilecast.call_v1`
round trips.

The SDK's `settings` module reads the organization settings, and its `http`
module builds and sends `http.fetch@1` requests with secret headers. The
Repository Status sample (`packages/package-samples/repository-status`)
uses both: it reads three GitHub REST API resources for each selected
repository with an access token that it never reads, keeps each answer with
its ETag in `storage.kv@1`, and publishes the rows to its feed through
`feeds.publish@1`. Its version 1.0.0 wrote them through
`managed-presentations.manage@1`; the Server suite keeps that release in
`apps/server/internal/extensions/wasm/testdata/repository-status-1.0.0`.
`TestRepositoryStatusPackageEndToEnd` installs 1.0.0 through the real
verifier and installer, runs its job against a test GitHub endpoint, and
then updates, rolls back, and removes it.
`TestRepositoryStatusUpdateAdoptsTheManagedTable` updates 1.0.0 to the
current sample, which takes over the managed table, and runs the feed job.

The starter template (`packages/package-template`) is the smallest
complete package to copy into a new repository. Its guest publishes the
notices of its settings to a feed through `feeds.publish@1`. See its README.
Official external package repositories commit source, manifests, and
lockfiles. Their CI builds the runtime files and includes them in the
published OCI artifact. The committed modules in this repository are test
fixtures.

`scripts/package-samples/build.sh` builds every committed sample module and
the template module on Linux x86-64, the CI build host. Use the pinned Rust
toolchain and lockfile. The build gives identical bytes across checkout
paths on this host. Other host triples can produce different module bytes.
Use a Linux x86-64 VM or container on other hosts. CI fails when a committed
module differs from its source.

The Shared Storage package (`packages/package-samples/shared-storage`) is the
installed parity fixture. The server suite installs it through the real
installer and runs one `storage.kv@1` sequence in its guest and for a bundled
plugin. Both callers must give the same answers. See
[Installed plugin parity](plugin-installed-parity.md).
