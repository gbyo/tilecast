# Installed plugin parity

This document records the installed parity audit of
[ADR: Plugin Model V3](adr/plugin-model-v3.md). It lists each Server service
and each callback as shared, bundled-only, package-only, or host-specific. It
gives the reason for each exception and the test that proves each shared
capability.

A bundled plugin is a Plugin Manifest API 3 plugin below `plugins/`. A package
is an installed extension package with a WebAssembly runtime module. See
[Extension packages](packages.md) and
[External package service capabilities](package-services.md).

## Rules

- The service registry (`internal/extensions/services`) is the one service
  vocabulary. Each capability lists its callers. The dispatcher decides the
  caller, the grant, the context, and the actor for both kinds of caller.
- A package receives a service only through an explicit
  `capabilities.services` grant. The install review shows the grant. This
  audit does not add a grant to an installed package.
- The guest ABI does not change. The package imports stay `kv_get`, `kv_set`,
  `http_fetch`, `log`, `now_ms`, and `call_v1`. The exports stay `run_job` and
  `handle_ui_request`.
- Where two implementations do the same work, one owner does the work and
  each caller keeps a thin adapter. The adapter keeps the namespace, the
  stored data, the limits, the errors, and the security policy of its caller.
- An untrusted guest never reads a raw secret.

## Shared owners

### Storage

Before this audit, packages and bundled plugins had the same bounds through
`internal/extensions/kvstore`, but a package could only read and write a key.
It could not delete a key or compare and write. Now:

- `storage.kv@1` serves packages and bundled plugins. The dispatcher binds the
  namespace from the caller identity. A package uses its
  `external_plugin_kv` namespace, the same namespace that `kv_get` and `kv_set`
  use. A bundled plugin uses its `plugin_kv` namespace. No input names a
  namespace.
- `kvstore` owns the bounds, the validation, the comparison rule, the write
  lock, and the quota arithmetic. `wasm.PostgresKV` and the bundled store are
  adapters over their own tables.
- A package write keeps the package lifecycle fence and the storage epoch. A
  stale guest cannot write. A reinstalled package does not see the values of
  the previous installation. The package store applies the fence in its own
  transaction, so the dispatcher does not open a second one. A call then
  needs one pool connection.
- `storage.kv@1` holds a 64 KiB value in base64, so `get`, `set`, and
  `compareAndSet` have larger transport bounds than the default package call
  window. These are the only package operations with larger bounds. The
  legacy `kv_set` import already accepts a 64 KiB value. The reference guest
  SDK (`packages/package-guest-sdk`) has a typed `storage` module with these
  bounds.

No stored data changes. No migration is necessary.

### Outbound HTTPS

Before this audit, the package `http_fetch` import had its own dialer and its
own address list. `http.fetch@1`, OAuth token requests, and feed image imports
used `internal/outbound`. Now the import is an adapter over the same engine:

- The adapter keeps the import contract: one GET, HTTPS only, an exact host
  from `capabilities.network.hosts`, the default port, no redirects, a 1 MiB
  body, a 10-second limit, and a non-2xx status as a failure. The adapter
  refuses a URL outside the list before it resolves a name.
- The engine resolves the host one time for each socket, checks every
  address, and dials only an address that it checked. It refuses loopback,
  link-local, private, carrier NAT, and other special-use addresses, and it
  never uses an environment proxy.

The engine refuses more addresses than the earlier dialer. It closes the DNS
rebinding gap that the earlier dialer recorded.

### Settings, secrets, and connections

A version 5 package declares organization settings and connections. The
consumer is the Repository Status sample
(`packages/package-samples/repository-status`), which reads the GitHub REST
API with an access token. The `http_fetch` import cannot serve it: the
import sends no headers, so the guest would have to hold the token. Now:

- `settings.read@1` and `http.fetch@1` serve packages and bundled plugins.
  The dispatcher selects the owner from the caller identity. A package owner
  is its package ID; a bundled owner is its plugin ID. No input names an
  owner.
- `internal/plugins` owns the records for both callers: `plugin_settings`,
  `plugin_secrets`, `plugin_connections`, and
  `plugin_connection_references`. Migration `00161` lets these tables hold
  a dotted package ID. No stored data changes.
- `plugins/package_hosts.go` maps the package declarations onto the same
  host. A package has organization settings only. A package connection has
  fixed HTTPS hosts on the default port, `GET` or `HEAD` only, a response
  limit of at most 1 MiB, and a time limit of at most 10 seconds. The host
  refuses a request outside these declarations before the request leaves
  the Server.
- A request header can name a secret setting. The host adds the value. The
  guest reads only whether a secret is set. `secrets.read@1` stays
  bundled-only.
- A package call to `http.fetch@1` applies the package lifecycle fence in
  its own transaction. An update, a rollback, or a removal stops a stale
  guest before it sends a request.
- Removal deletes the package settings, secrets, connections, and
  references in the removal transaction. Update and rollback keep them.

The settings and connection routes of Studio reuse the generated Plugin
Manifest API 3 pages. See [Extension packages](packages.md#settings-and-connections).

## Compatibility matrix

| Capability                                                                       | Callers               | Reason                                                                                                                                      |
| -------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `organization.read@1`, `instance.read@1`, `screens.read@1`, `users.read-basic@1` | Shared                | One domain read for both callers.                                                                                                           |
| `targets.resolve@1`, `targets.resolve@2`                                         | Shared                | One target resolver.                                                                                                                        |
| `content.read@2`, `activity.read@1`                                              | Shared                | See [Plugin read services](plugin-read-services.md).                                                                                        |
| `storage.kv@1`                                                                   | Shared                | Shared by this audit.                                                                                                                       |
| `content.read@1`                                                                 | Package only (frozen) | Packages that hold it keep it. `content.read@2` is the successor.                                                                           |
| `audit.write@1`                                                                  | Package only          | A bundled plugin writes audit events through its own host. The package service records package attribution.                                 |
| `takeovers.manage@1`, `managed-presentations.manage@1`                           | Package only          | A bundled plugin calls the same domain services through its host. The package services record package attribution and package-owned rows.   |
| `players.display-control@1`                                                      | Package only          | Deferred for bundled plugins. The bundled host has no display command service, and no bundled plugin needs one.                             |
| `plugin-runtime.state@1`                                                         | Package only          | Host-specific: it is the state contract of an external Player plugin. A bundled plugin projects Player state in process.                    |
| `settings.read@1`                                                                | Shared                | Shared for version 5 packages. A package has organization settings only.                                                                    |
| `http.fetch@1`                                                                   | Shared                | Shared for version 5 packages, through host-owned connections. See [Settings, secrets, and connections](#settings-secrets-and-connections). |
| `instances.read@1`                                                               | Bundled only          | Deferred. A package declares no instances. Share it when a package needs declared instances.                                                |
| `secrets.read@1`                                                                 | Bundled only          | Intentional. An untrusted guest never reads a raw secret.                                                                                   |
| `timers.schedule@1`, `timers.cancel@1`                                           | Bundled only          | Deferred. A package has declared background jobs and no timer callback export.                                                              |
| `feeds.publish@1`                                                                | Shared                | A package has organization datasets of scalar fields, with a `validUntil` at most 72 hours ahead. `installer/feeds_integration_test.go`.    |
| `events.publish@1`                                                               | Bundled only          | Deferred. No package needs it yet.                                                                                                          |

| Callback                                      | Callers      | Reason                                                             |
| --------------------------------------------- | ------------ | ------------------------------------------------------------------ |
| Background jobs (`run_job`)                   | Package only | Bundled plugins use durable timers and their own process.          |
| Studio interface (`handle_ui_request`)        | Package only | Bundled plugins contribute Studio code in the dashboard bundle.    |
| Timer delivery                                | Bundled only | Deferred with `timers.schedule@1`.                                 |
| Webhooks (`handle_webhook`, `verify_webhook`) | Bundled only | Deferred. A package export needs a consumer and a contract review. |
| Notification channels, content checks         | Bundled only | Deferred. A package export needs a consumer and a contract review. |

A deferred capability waits for a package that needs it. Share it then with
the same rules: an explicit grant, one owner, and a conformance test.

## Evidence

| Property                                  | Test                                                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| One answer for both callers               | `TestSharedStoragePackageMatchesBundledPlugins` (`internal/extensions/wasm`)                             |
| One namespace for the service and imports | `TestSharedStoragePackageMatchesBundledPlugins`, `TestPostgresKVCompareAndDeleteKeepTheActivationFence`  |
| Explicit grant and caller identity        | `TestPackageKVUsesThePackageNamespace` (`internal/extensions/services`)                                  |
| Comparison, deletion, and quota           | `TestMemoryKVCompareAndDelete`, `TestPostgresKVCompareAndDelete`                                         |
| Activation epoch and reinstall            | `TestPostgresKVCompareAndDeleteKeepTheActivationFence`, `TestKVActivationAndReinstallFences`             |
| Transport bounds                          | `TestPackageOperationsKeepTheDefaultWindow`                                                              |
| Outbound policy for the package import    | `TestPackageFetchRefusesBeforeResolving`, `TestPackageFetchUsesTheOutboundEngine`                        |
| One pool connection for a package call    | `TestPackageStorageServiceNeedsOneConnection` (`internal/extensions/wasm`)                               |
| Settings and connections of a package     | `TestPackageSettingsAndConnections` (`internal/plugins`)                                                 |
| Secret injection and connection rules     | `TestPackageFetchInjectsTheSecretAndKeepsPackageRules` (`internal/plugins`)                              |
| Removal deletes the host-owned records    | `TestPackageRemovalDeletesHostOwnedRecords` (`internal/plugins`)                                         |
| Grants for both callers                   | `TestPackagesMayGrantSettingsAndFetch`, `TestBundledCallersAreExplicit` (`internal/extensions/services`) |
| A real package from install to removal    | `TestRepositoryStatusPackageEndToEnd` (`internal/extensions/wasm`)                                       |

The Repository Status package is the installed fixture for settings and
connections. Its test installs it through the real verifier and installer,
runs its job against a test GitHub endpoint, and then updates, rolls back,
and removes it.

The Shared Storage package (`packages/package-samples/shared-storage`) is the
installed fixture for storage. The test installs it through the layout verifier, the
content extractor, the runtime validator, and the installer, and runs its
guest through the real host and dispatcher. Its `sequence.json` holds the
steps that both callers run.
