# External package service capabilities

Version 3 and 4 external packages call versioned Tilecast services through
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

## Inventory

The service registry (`internal/extensions/services`) owns the supported
service identities and versions. It is the one Server service vocabulary. A
bundled [Plugin Manifest API 3](plugin-api-v3.md#service-client) plugin calls the
same operations through a generated, typed Go client in the plugin SDK. Each
capability lists its callers: `package`, `bundled`, or both. `settings.read@1`,
`secrets.read@1`, `http.fetch@1`, `timers.schedule@1`,
`timers.cancel@1`, `feeds.publish@1`, and `instances.read@1` are for bundled
plugins only. `storage.kv@1` serves packages and bundled plugins. See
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
`managed-presentations.manage@1` owns one data source, one widget, and
one playlist per package: `ensure` creates or updates the set,
`update-data` refreshes the payload, `get` reads the IDs. The guest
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
package operation uses the default, with one exception: `storage.kv@1` carries
the 64 KiB value that the `kv_set` import already accepts. `http.fetch@1/request` holds a 1 MiB body and a 16 MiB body in
base64; see [Plugin connections](plugin-connections.md#transport-limits).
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

The Shared Storage package (`packages/package-samples/shared-storage`) is the
installed parity fixture. The server suite installs it through the real
installer and runs one `storage.kv@1` sequence in its guest and for a bundled
plugin. Both callers must give the same answers. See
[Installed plugin parity](plugin-installed-parity.md).
