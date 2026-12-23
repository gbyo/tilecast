# ADR: Plugin Model V3

Status: proposed, with phases 1–3 and the stabilization milestone
implemented for bundled plugins. This revision changes future scope and
order. The implemented contracts stay
in effect. A design note does not authorize implementation.

Implementation: phase 1 is implemented. See
[Plugin Manifest API 3](../plugin-api-v3.md),
[configuration schema](../config-schema.md), and
[plugin secrets](../plugin-secrets.md). Phase 2 is implemented for bundled plugins: host
connections, local `http` origins, `http.fetch@1`, and OAuth 2.0 connections
are implemented, and so are `storage.kv@1`, durable timers, feeds with
overrides and remote images, and the proof plugins Room Sign (Google
Calendar) and Square Menu Board (Square Catalog). Phase 2 adds one service
this record does not name: `instances.read@1`, which reads a plugin's own
instances, because a timer callback carries only its key and payload. See [plugin connections](../plugin-connections.md),
[plugin storage and timers](../plugin-storage.md), and
[plugin feeds](../plugin-feeds.md). The
OAuth callback hands the provider's answer to Studio, which completes the
attempt with the session, because the Studio session cookie is
`SameSite=Strict`. Phase 3 is implemented for bundled plugins. Installed
plugin parity for its members is the next architectural priority:

- Phase 3A is implemented: the shared delivery engine of section 9, and
  durable timers on it. See [plugin delivery](../plugin-delivery.md). An
  Owner retries or discards a parked delivery with the Owner-reserved
  capability `plugins.deliveries.manage`. A retried delivery goes to the end
  of its subject's queue. Removal deletes the queue of the plugin, timers
  included.
- Phase 3B is implemented for bundled plugins: core and plugin events,
  `events.publish@1`, `HandleEvent`, the persisted screen connectivity state,
  schema fingerprints for plugin event versions, and the event sections of
  the Status page and the install review. See
  [plugin events](../plugin-events.md). `events.publish@1` opens its own host
  transaction. It does not share a transaction with the other writes of the
  plugin. The `handle_event` export of an installed plugin is deferred to
  installed parity.
- Phase 3C is implemented for bundled plugins: inbound webhooks with
  `token`, `signature`, and `fetch-back` authentication, host handshakes,
  replay receipts, a declared acknowledgement status of 200 or 202, and the
  Webhooks page. See [plugin webhooks](../plugin-webhooks.md). The
  `handle_webhook` and `verify_webhook` exports of an installed plugin
  are deferred to installed parity. The `public` mode needs a concrete
  public-input consumer.
- Phase 3D is implemented for bundled plugins: the `notifications.channels`
  and `contenthealth.checks` provider slots in the `providers` manifest
  member. A channel is a sender of the existing notification outbox, and a
  check receives one changed, read-only content model at a time. See
  [plugin provider slots](../plugin-providers.md). Installed
  `check_content` and installed notification providers are deferred to
  installed parity.
- The historical phase 3 proof plugins (Planning Center sync,
  an offline notifier, and bell schedule events) are not part of this
  delivery. The maintainer deferred them. Test-only plugins in the plugin
  harness prove each contract instead, including a screen that goes offline
  and reaches a plugin notification channel through a core incident.

The stabilization milestone (historical phase 3V) is implemented. Its
release qualification is open; see
[Implementation status](#implementation-status). It adds no product
feature and no example plugin:

- One rule for unattended Server service calls is implemented for packages
  and bundled plugins alike. See section 3.
- `content.read@2` and `activity.read@1` are implemented for packages and
  bundled plugins. `content.read@1` stays frozen for the packages that hold
  it. The Activity reports that both Studio and `activity.read@1` read moved
  out of the HTTP handlers into `internal/activityreport`. See
  [plugin read services](../plugin-read-services.md).
- The install review shows the contexts of each service grant, for packages
  and bundled plugins.
- The shared-read corrections are implemented. Proof exports fail before
  they send a partial file. Playback explanations read the published
  playlist and published Layout revisions, and authoring and plugin reads
  keep the draft. Current content matches its selected presentation
  session. A reader without `datasource.read` does not receive playlist
  source IDs.
- A plugin declares up to sixteen instance kinds, up from four. Studio
  shows two to four kinds as tabs and more as a selector. Routes, schemas,
  automation and the Studio pages of every kind come from the manifest
  definition. A plugin without instance kinds lands on its first generated
  page, and `npm run plugins:new -- <id> --plugin-api 3 --no-instances`
  scaffolds one.
- Emergency Alerts and Forms use Plugin Manifest API 3, and Plugin API v1
  authoring is retired: the Server, the SDK and `pluginctl` refuse a v1
  manifest. No supported consumer authors Plugin API v1. Players keep the
  Plugin API 1 manifest entries that `player.v1ManifestTypes` declares for
  Players without `plugin.host@2`. Emergency Alerts sends its ticker entry
  to every Player, so a Server upgraded before its Players keeps older
  tickers working. See [Plugin Manifest API 3](../plugin-api-v3.md).
- Plugin capabilities are implemented through the existing role model: a
  plugin declares `access.capabilities`, a route requires one with
  `AccessCapability`, and a standalone staff page can name one. Owner and
  Administrator hold every active key, and custom roles hold the keys an
  operator grants. See
  [ADR: Plugin capabilities and plugin sessions](plugin-access-and-sessions.md)
  and [access control](../access-control.md). Kiosks and public links have
  no concrete consumer and are deferred. Their earlier implementation is
  kept on the branch `park/plugin-v3-links-kiosks`.

The remaining designs are not release requirements.
[Implementation status](#implementation-status) records what is verified
and what waits for qualification. The current contracts are
[Plugin API v1](../plugin-api.md) (retired for authoring),
[Plugin API v2](../plugin-api-v2.md), [Extension packages](../packages.md),
[External package service capabilities](../package-services.md), and
[External Player plugins](../external-player-plugins.md).

Companion records:

- [ADR: Takeover priority classes](takeover-priority.md). Phase 0 needs it.
- [ADR: Plugin capabilities and plugin sessions](plugin-access-and-sessions.md).
  It governs restricted interaction surfaces.

## Terminology

| Term                              | Meaning                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------- |
| Plugin API v1, Plugin API v2      | The bundled plugin contracts before this record. Plugin API v1 is retired.      |
| Plugin Manifest API 3             | The contract that this record proposes: `tilecast.plugin.json`, `apiVersion` 3. |
| Extension Package Manifest 1 to 4 | The distribution container: `tilecast.package.json`, `apiVersion` 1 to 4.       |
| Player frame ABI 2                | The current "External Plugin API 2". This record renames it.                    |
| Bundled plugin                    | A first-party plugin in `plugins/`, compiled into the release.                  |
| Installed plugin                  | A plugin in an extension package, run in the WebAssembly host.                  |
| Provider slot                     | A typed extension point of a core feature that a plugin fills.                  |

A Plugin Manifest API 3 plugin can travel in an Extension Package Manifest 4
package. The two numbers are independent.

## Context

### Method

The authors wrote 40 plugins that Tilecast users ask for, in four lists,
before they examined the code for each list. Then the authors tested each
plugin against `main`:

- the Go SDK in `packages/plugin-sdk/go/plugin`;
- the Studio kit in `apps/dashboard/src/plugin-host/kit.ts`;
- the Player Plugin Host in `packages/player-runtime/src/plugins`;
- the bundled plugins Countdown Bar, Emergency Alerts, and Forms;
- the package runtime in `apps/server/internal/extensions`;
- the Takeover service, the role model, the integration tokens, `notify`,
  `contenthealth`, `approvals`, and the Player manifest schema.

An external review of an earlier draft of this record also contributed.

### Result

Two of the first ten plugins are possible on `main` without core work, and
one of the two needs no plugin. The other lists have the same result.

| Plugin examples                                        | Blocking cause on `main`                                                                           |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Room sign, Planning Center, POS menus, library catalog | No OAuth, no secret storage, no configuration model, and the package fetch is GET without headers. |
| Fundraising, POS menus, Planning Center                | No inbound webhook. SaaS providers sign the request body and cannot send a Tilecast token.         |
| Offline notifier, self-healing fleet                   | No subscription to core events. No plugin delivery channel in `notify`.                            |
| Queue, scorekeeping, council, visitor check-in         | No role-limited operator page, no kiosk, and no anonymous participant.                             |
| Queue, scorekeeping                                    | No compare-and-set for concurrent operators.                                                       |
| Visitor check-in, holds pickup, donors, patient boards | No personal-data declaration, retention, or erase. Player caches are not encrypted.                |
| Scoreboard gateway, touch booking                      | No path from a Player to the Server for plugin data.                                               |
| Scoreboard, show control                               | No native service on any Player. Edge allows only HDMI-CEC and I2C devices.                        |
| Transit, large catalogs                                | Package limits: 1 MiB fetch, 16 KiB call window, 30-second job, 1 MiB storage.                     |
| Sponsor slides, lockdown, paging                       | The Takeover service has no priority. See the companion record.                                    |

### Findings

**Too many extension systems.** An author must understand Plugin API v1 and
v2, External Plugin API 2, Extension Package Manifest 1 to 4, three service
vocabularies, Widgets V2, two kinds of Data Source, the Automation contract,
and the Store file. A bundled plugin and a package share no Server API, no
Studio model, and no Player API.

**Every plugin repeats the same host work.** Countdown Bar has 5,160 lines
without Store artwork. About 120 lines of its `write` function are the same
in each plugin: installation lock, target validation, authorization of the
stored and the new target, targets table, font usage, audit, and manifest
invalidation. It also has a 1,069-line Studio editor and a hand-written
OpenAPI fragment.

**The package service `plugin-runtime.state@1` already has an instance
model.** It stores configuration, enabled state, and targets with a
revision check, and it publishes expiring Player state. Bundled plugins have
no equivalent.

**The Player model has concepts without users.** Plugin events have no host
transport. No native contribution and no native service exist. No
presentation provider exists.

**The bundled `network` capability is advice only.** The parser validates
the host names. The Server does not enforce them. Emergency Alerts uses its
own `http.Client`.

**Recoverable secrets are plaintext.** TOTP secrets and the notification
webhook signing secret are stored in clear text.

**Plugins reimplement core features.** A lockdown plugin, an ad plugin, a
translation plugin, and an automation plugin each need their own
arbitration, scheduling, or localization. Their correct behavior depends on
semantics that only core can own.

## Decision

The objective is to support materially different plugins with the smallest
set of stable, composable host contracts. Measure the total maintenance
cost of the host and its consumers, not the line count of one plugin.
Prefer one domain implementation and small compatibility adapters.
The same contract does not imply the same privilege or transport.

### Design references

These references supply design precedents, not dependencies:

- [VS Code extension capabilities](https://code.visualstudio.com/api/extension-capabilities/overview)
  and [common capabilities](https://code.visualstudio.com/api/extension-capabilities/common-capabilities):
  use declarative contributions and host-owned settings and storage.
  Keep common tasks simple; do not copy its API surface.
- [Grafana backend plugins](https://grafana.com/developers/plugin-tools/key-concepts/backend-plugins):
  a small set of host-owned extension points supports many integrations.
  A provider slot belongs to the core feature that owns its semantics.
- [Terraform plugin protocol](https://developer.hashicorp.com/terraform/plugin/terraform-plugin-protocol):
  keep protocol versions distinct from SDK conveniences. Adapt old
  contracts at the boundary instead of duplicating domain implementations.
- [WebAssembly Component Model](https://component-model.bytecodealliance.org/reference/faq.html):
  explicit imports and exports make host contracts visible. Keep wazero
  and `tilecast.call_v1`; this is not a proposal to change the ABI.

### Scope and contract review

Before adding a primitive, identify an actual consumer and the missing
operation. Show why existing settings, instances, state, feeds, events,
connections, services or provider slots cannot meet the need. Describe
a materially different use to test the abstraction. A second
implementation is not required. Prefer an existing domain service, then
a small addition to its contract. Keep domain rules and provider-specific
parsing in the plugin.

Specify ownership, caller classes, grants, contexts, limits, failure
behavior, lifecycle, compatibility and conformance evidence. Specify
only what the consumer and trust boundary require. Do not reserve API
names, fields, routes, tables, hooks, recipes or limits for speculative
features. Use measured budgets where available. Do not remove necessary
limits, authorization, isolation, privacy or offline guarantees.

Group operations with the same authority and lifecycle. Separate grants
when authority differs. Preserve published service identities and meanings.
Do not rename an interface only to make its naming consistent. Compare
migration cost with the benefit of consolidation.

### 1. Plugin or core

A capability is a core feature, not a plugin, when it does one of these:

- changes which presentation a screen selects, or the priority between
  sources;
- adds a Player protocol or a Player presentation mechanism;
- adds a device class to a Player sandbox;
- adds Activity vocabulary;
- crosses installations;
- changes the content model, for example language variants.

A core feature can expose provider slots. A plugin then fills a slot and
does not reimplement the feature.

On this test, these are core features with separate records: the automation
and preemption engine, life-safety mode, interactive and touch Players,
multilingual content, device speech synthesis, advertising slots, federation,
live video ingest, and audience measurement. Interactive and touch Players
are deferred.

Audience measurement estimates who is in front of a screen. A count of
deliberate actions, such as scans of a public link (section 8a), is not
audience measurement. It is plugin data. It never becomes Activity
vocabulary.

### 2. One declarative model, two security boundaries

A plugin is one manifest with Plugin Manifest API 3. Both trust classes use
the same declarations and the same service semantics. They do not have the
same security boundary.

| Trust class | Code                                                                        | Security boundary                                                             |
| ----------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `bundled`   | Go in the Server process, React in Studio, TypeScript in the Shared Runtime | None. The code is trusted first-party code with the privileges of the Server. |
| `installed` | WebAssembly in `wazero`, a Studio sandbox frame, a Player sandbox frame     | The host. The code is untrusted. The host enforces every grant.               |

For a bundled plugin, the rules are architectural rules. They prevent
mistakes. They do not contain a compromised plugin:

- A bundled plugin has the raw database interface.
- A bundled plugin can open network connections without `http.fetch@1`.
  `pluginctl check` refuses direct use of `net` and `net/http` clients in a
  Plugin Manifest API 3 plugin. This check finds mistakes. It is not a
  security control.

For an installed plugin, each declaration, grant, limit, and origin is a
security control that the host enforces.

Native Player contributions stay bundled only. "External Plugin API 2" is
renamed "Player frame ABI 2".

### 3. One Server service registry

The package service registry in `internal/extensions/services` becomes the
one Server service vocabulary.

- An installed plugin calls services through `tilecast.call_v1`. Every new
  capability in this record is a service, so the guest ABI does not change.
- A bundled plugin calls the same services through a generated, typed Go
  client in the SDK. The call runs in process with the same contexts and the
  same `internal/authz` decisions as a package call.
- Calls have one of three contexts: `studio` (an operator, kiosk, or
  participant is the actor), `background` (a job or timer), and `system` (an
  event, a webhook, or a Player report). The registry already names
  `system` for this use.
- One rule decides who a call acts for, for packages and bundled plugins
  alike. A `studio` call needs a signed-in actor and takes the live
  capabilities and the live object, content, and screen decision of that
  actor. A `studio` call without an actor fails. A `background` or `system`
  call carries no actor. It runs only when the registry lists that context
  for the operation, the caller holds the exact service grant, the
  installation of the caller is active, and the resource rules of the
  operation permit the request. It then sees the installation-wide view of
  the operation. It never takes the access of the person who configured the
  plugin, and there is no system user. Any other context fails. Each
  capability names its contexts. No read is available in every context by
  default. See [plugin read services](../plugin-read-services.md).
- The `Host` struct fields stay for Plugin API v1 and v2 plugins.
- A bundled plugin keeps direct SQL on its own tables.

### 4. Configuration schema package

The field vocabulary of the Widget configuration schema moves to
`packages/config-schema`: field types, `control` values, `ui` hints, the Go
validator, and the TypeScript types.

- Widgets and plugins both consume it. The Studio inspector renders any
  schema from it.
- The controls `secret` and `connection` and the `personal` marker are
  available to plugin schemas only. A Widget schema refuses them.
- `packages/settings-schema` is the Player configuration schema. It does not
  change.

### 5. Settings and instances

#### `settings`

- Fields use `packages/config-schema`.
- A setting has the scope `organization`, `instance`, or `screen`. A
  `screen` setting holds a value for each screen, such as the switch port of
  that screen.
- An audit event names the changed keys. It never records a `secret` value.

#### `instances`

A plugin declares one or more instance kinds. A kind has a noun, a settings
schema, a targeting mode (`screens` or `none`), a schedule mode (`none`,
`window`, or `weekly`), and an optional priority. Phase 1 sets an upper bound
for the number of kinds from the generated Studio navigation and records the
reason.

The schedule mode controls when the host projects an instance. A domain
calendar, such as A and B days or a bell schedule with exceptions, is plugin
data. The plugin computes the current day type or period, puts it in state,
and sets timers for the next change. It does not need a host schedule mode.

The host owns:

- storage in `plugin_instances` and `plugin_instance_targets`;
- enable and disable;
- a revision on each instance. An update must name `expectedRevision`. A
  stale revision fails with `conflict`;
- authorization of the stored target and of the new target;
- audit events and manifest invalidation;
- font usage for `font` fields and media retention for `media_asset` fields;
- removal blockers and status counts;
- the Studio list and editor pages, the OpenAPI operations, and the
  automation mapping.

The plugin implements `validate(instance)` and `project(instance, screen)`.

Evaluate instance integration with the existing `plugin-runtime.state@1`
contract during installed parity. Do not add a parallel state model. A plugin that needs
its own domain tables, such as Forms, keeps them.

### 6. Secrets

Phase 1 implements this design before any secret is stored.

**Envelope encryption.**

- A key encryption key (KEK) is a 256-bit key in a file. The Server reads it
  from `TILECAST_SECRETS_KEY_FILE`. At first start, the Server creates the
  file with a cryptographic random source and file mode `0600`. The default
  path is in the data directory, outside `TILECAST_PACKAGES_ROOT` and the
  media directories. An operator can supply the file as a container secret.
- Data encryption keys (DEKs) are stored in PostgreSQL. Each DEK is
  encrypted with the KEK and records the KEK ID.
- Each secret is encrypted with AES-256-GCM, a DEK, and a random 96-bit
  nonce. It records the DEK ID.
- The additional authenticated data is `tilecast-secret-v1`, the plugin
  identity, the owner (`organization`, an instance ID, or a screen ID), and
  the setting key. A ciphertext copied to another place fails to decrypt.

**Rotation.**

- `tilecast-server secrets rotate-kek` adds a KEK and encrypts each DEK again.
  The secrets do not change. Old KEKs stay for decryption until no DEK uses
  them.
- `tilecast-server secrets rotate-dek` creates a DEK for new writes. A
  background task encrypts old secrets again with it.

**Backup and restore.**

- An archive from `tilecast-server backup create` contains the encrypted
  DEKs and secrets. It never contains a KEK. This is the same rule as for
  `TILECAST_PRESENTATION_NETWORK_KEY`.
- The backup manifest records the KEK IDs that the archive needs.
- `tilecast-server secrets export-kek` writes the KEKs to a file that the
  operator stores apart from backups.
- Studio warns Owners until an Owner confirms the export. The warning returns
  after each KEK rotation.
- Before a restore changes anything, the restore check compares the KEK IDs
  in the archive with the available KEKs. It names each plugin and setting
  that becomes unreadable. The operator must confirm.
- An unreadable secret shows as "needs a new value" in Studio. The plugin
  receives `secret_unavailable`.

**Access.**

- Studio writes a secret and receives only a "set" or "not set" flag.
- Plugin code reads a secret through `secrets.read@1` in a `background`,
  `system`, or route context.
- `http.fetch@1` can insert a secret into a header by reference. The guest
  then never holds the value. Use this method when the plugin does not need
  the value for its own computation.
- A secret never enters a Player manifest, Player state, a log, an audit
  event, or a URL.

This record does not move the TOTP secrets or the notification signing
secret. A later change can use the same mechanism.

### 7. Outbound connections

#### Origins and addresses

- A connection declares a fixed list of origins, or `operator`. With
  `operator`, an Owner or Administrator enters one origin in Studio.
- The security boundary is an origin: scheme, host, and port.
- The private network rule is `refused` or `allowed`. With `allowed`, Studio
  shows a separate consent control. The Server refuses private, loopback,
  and link-local addresses until an Owner or Administrator gives consent.
- The Server resolves the host, checks every resolved address, and connects
  to a checked address.
- The Server follows a redirect only to an approved origin of the same
  connection, and it checks the new address again.

#### Plain HTTP on the local network

Many local devices and local systems have no TLS. Examples are solar
inverters, meter gateways, and library catalog servers. A connection can
declare the scheme `http` with these rules:

- The origin must be `operator`. A plugin cannot declare a fixed `http`
  origin.
- The connection must use the private network rule `allowed`. The Owner or
  Administrator gives the private network consent and a second consent for
  plain HTTP. Studio shows that the traffic is not encrypted.
- Every resolved address must be a private address: IPv4 `10.0.0.0/8`,
  `172.16.0.0/12`, `192.168.0.0/16`, or IPv6 `fc00::/7`. The Server refuses a
  public address, a loopback address, and a link-local address. The link-local
  rule also refuses cloud metadata addresses such as `169.254.169.254`.
- A secret reference in an `http` request needs a third declaration,
  `allowPlaintextSecret`, and its own consent in Studio. Without it, the host
  refuses the request with `plaintext_secret_refused`.
- The Server follows a redirect from `http` to an approved `https` origin. It
  never follows a redirect from `https` to `http`.
- OAuth connections, webhooks, and remote feed images never use `http`.

#### `http.fetch@1`

| Property         | Rule                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| Scheme           | `https`. `http` only under the local network rules above.                                         |
| Methods          | `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`.                                                  |
| Request headers  | At most 32. The host refuses `Host`, `Cookie`, `Connection`, and other hop-by-hop headers.        |
| Secret reference | A header value can name a secret setting with a format, for example `Bearer {secret}`.            |
| Request body     | At most 1 MiB.                                                                                    |
| Response body    | 1 MiB by default. A connection can declare up to 16 MiB. The install review shows a larger limit. |
| Time             | 10 seconds by default. A connection can declare up to 60 seconds.                                 |

A large download can require a bounded host-owned resource reference. It
writes the response to plugin blob storage, up to 256 MiB, and returns a blob
reference. This is a design note, not a service commitment.

#### Other protocols

HTTP and OAuth remain the implemented V3 connection types. For a
consumer that cannot use HTTP, evaluate a typed request/response or
host-managed stream adapter in the existing outbound engine. TCP, TLS,
MQTT and WebSocket are candidates, not requirements. Use maintained
protocol libraries. Do not give a package raw sockets or unrestricted
network access.

Reuse origin consent, address validation, DNS and redirect protections,
secret handling, cancellation, status and cleanup. Unencrypted private
origins and plaintext secrets require distinct consent. Device buses
and local device access belong to the relevant Player host.

#### Stream connections

If a consumer needs a long-lived connection, the host owns its lifecycle.
Bound connection counts, message size, queues, memory and delivery rate.
Reconnect with backoff. Distinguish transient values from durable events.
A live-value source must read current state after reconnect. Do not
promise delivery of messages lost during interruption. Do not route
high-volume streams through the durable delivery queue by default.
Define the exact protocol contract when a consumer needs it.

### 8. Inbound webhooks

The `public` mode below is a deferred design. The other modes are
implemented for bundled plugins. Do not expose unauthenticated input
until the applicable moderation, abuse and revocation controls exist.

A webhook declares one inbound endpoint at
`/api/v1/hooks/{pluginId}/{webhookId}`.

#### Authentication

| Mode         | Use                             | Rule                                                                                                                                                                                                                                                      |
| ------------ | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `token`      | Fire panels, automation tools   | A webhook token in the `Authorization` header. A new table holds the public ID and the SHA-256 hash of the secret, in the shape of integration tokens. The prefix is `tch_`. Creating one needs `plugins.manage`. Integration tokens stay Owner-reserved. |
| `signature`  | SaaS providers                  | The host verifies an HMAC signature over the raw body with a `secret` setting. See below.                                                                                                                                                                 |
| `fetch-back` | SaaS providers without HMAC     | The host keeps only an event ID from the request. The plugin reads the event from the provider through an authenticated connection. See below.                                                                                                            |
| `public`     | Photo submissions, public forms | An Owner must enable it. Rate limits for each address and in total. Input must enter moderation (section 13a) before it can reach a screen.                                                                                                               |

The `signature` mode has presets and one custom form:

- `standard-webhooks`: headers `webhook-id`, `webhook-timestamp`, and
  `webhook-signature`; HMAC-SHA256 over `id.timestamp.body`; `v1,` and
  Base64; several signatures for key rotation.
- `hmac-sha256`: the connection declares these values:
  - the signature header;
  - the header format: `plain`, or `pairs` for comma-separated `key=value`
    pairs in one header. With `pairs`, the connection names the timestamp key
    and the signature key. The header can hold several signatures for key
    rotation. Stripe uses this format;
  - an optional timestamp header, for the format `plain`;
  - an optional prefix, such as `sha256=`;
  - the encoding, `hex` or `base64`;
  - the signed string: `body`, `timestamp.body`, or `url.body`. With
    `url.body`, the host signs the exact public endpoint address that Studio
    shows, then the body. Square uses this form.
- `verify` hook: for a provider that fits none of these forms, the plugin
  verifies the raw body. The host gives the hook 1 second and no network
  access.

For every signature mode:

- When the mode declares a timestamp, a timestamp older or newer than 5
  minutes fails.
- The comparison is constant time.
- The host drops a repeated delivery ID. The connection names the delivery
  ID: a header, or a JSON Pointer into the body. A mode without a delivery ID
  is refused at install.
- The host keeps delivery IDs for 24 hours when the mode declares a
  timestamp. Without a timestamp, it keeps them for 7 days. A captured request
  without a timestamp can be replayed after that window. The plugin treats a
  delivery as a reason to read the current state from the provider, not as
  the state itself. Mandatory polling, below, makes this complete.

The `fetch-back` mode serves providers that sign with certificates or that
verify with an API call, such as PayPal. The `verify` hook cannot call a
provider in 1 second without network access.

- The connection declares a JSON Pointer to the event ID and a pattern. The
  pattern is at most `^[A-Za-z0-9_.:-]{1,128}$`.
- The host extracts the event ID, drops the rest of the request, and answers
  the declared acknowledgement status (see Delivery). A request without a
  valid event ID receives `400`.
- The host delivers only the event ID to `handle_webhook`. The plugin reads
  the event from the provider with `http.fetch@1` and an authenticated
  connection of the same plugin.
- The host applies a rate limit for each address and for each webhook. It
  combines repeated event IDs within 24 hours into one delivery.
- An attacker can only make the plugin read an event that the provider
  authenticates and owns.

#### Handshakes

Some providers verify an endpoint before they send events:

- `echo-query`: return a query parameter as `text/plain` with status 200. For
  example, Microsoft Graph sends `validationToken` and needs the answer
  within 10 seconds.
- `echo-json`: after a valid signature, return a field of the JSON body. For
  example, a chat platform sends a challenge value.

The host answers handshakes itself. Plugin code does not run.

#### Delivery

1. The host checks the body limit and authenticates the request. The upper
   limit is 64 KiB.
2. The host checks the replay receipt and writes the request to the delivery
   queue in one transaction.
3. After that transaction commits, the host answers the webhook's declared
   acknowledgement status: `ackStatus` is `200` or `202`, and the default is
   `202`. It answers at once. Microsoft Graph, for example, treats an answer
   after 3 seconds as a failure.
4. The host delivers the request to the plugin with the event delivery rules
   in section 9.

Correction (phase 3C): an earlier text of this record fixed the answer at
`202`. Providers do not agree. Planning Center retries every answer except
`200`. Microsoft Graph asks for `202` after validation and durable queueing.
A webhook declares `200` or `202`, and no other status. Both values have the
same safety rules: the host answers only after the request is stored, and a
repeated delivery ID receives the same status and queues nothing. A
handshake answers `200` on its own path.

A plugin declares at most 8 webhooks. Each one is an endpoint that anyone can
reach and a separate review item.

#### Reachability

A SaaS provider can reach only a public HTTPS address. Many installations
have none.

- Studio shows whether webhooks are available and why.
- A plugin that uses SaaS webhooks must also poll. Polling is the complete
  path. Webhooks only reduce delay.
- Subscriptions that expire, such as Microsoft Graph subscriptions with a
  lifetime of at most 10,080 minutes for calendar events, need a renewal
  job. The plugin owns it with a durable timer.

### 8a. Public links

**Deferred design.** A plugin can display a QR code for a known address
without a new host service. Existing operator and participant entry
points serve their own purposes. A short-link service needs a consumer
that requires controlled redirects, expiry or revocation that existing
paths cannot provide.

Do not make scan analytics, counters, per-screen attribution or public
redirect routes platform prerequisites. If a redirect service is justified,
validate the stored target against an approved origin, prevent open
redirects, rate-limit requests, expire and revoke links, and avoid
persistent request identifiers. A link must not confer authority. A scan
is not a view or an Activity metric. Review the proposed public-link
work in #2222 before merging it. Preserve any released contract.

### 9. Events

A plugin subscribes to core events from a closed vocabulary:

- `screen.status.changed@1`
- `takeover.started@1`, `takeover.ended@1`, `takeover.suspended@1`
- `incident.opened@1`, `incident.recovered@1`
- `schedule.changed@1`
- `feed.stale@1` for the plugin's own feeds

**Plugin events.** A plugin can also publish events that other plugins
receive. For example, a bell schedule plugin publishes `period.started`,
and a hall display plugin changes its overlay. These are Server events. They
are not the Player plugin events of Plugin API v2.

- A plugin declares each event that it publishes with a name, a version, and
  a payload schema from `packages/config-schema`. The full name is
  `plugin.<identity>.<name>@<version>`.
- A payload is at most 4 KiB. It carries no `secret` field. A `personal`
  field is refused.
- `events.publish@1` opens its own host transaction. It writes the event and
  one delivery for each subscriber in that transaction. It does not share a
  transaction with the other writes of the plugin, such as `storage.kv@1`.
  The delivery rules below apply to each subscriber.
- A plugin subscribes by the full name. The install review shows each
  subscription and the plugin that publishes it.
- A subscription to an event of a plugin that is not installed is accepted
  and receives nothing. Studio shows it as inactive.
- The meaning of an event name never changes. A changed payload is a new
  version.
- Core code never names a plugin event. When the automation engine exists, a
  declared plugin event can also be a trigger in the `automation.triggers`
  slot.
- A plugin event cannot change which presentation a screen selects. That
  stays core (section 1).

**Hooks.** A bundled plugin implements `HandleEvent(ctx, plugin.Event)
error`. An installed plugin exports `handle_event`. The call runs in the
`system` context with the job time limit of 30 seconds.

**Delivery.** The same delivery engine serves events, webhook requests,
Player reports, and timers. It follows the outbox and backoff pattern of
`notify`.

- The producer writes the item in its own transaction.
- Delivery is at least once. Each item has a stable ID. A plugin treats a
  repeated ID as delivered.
- Delivery is in order for each plugin and subject. One item for each plugin
  and subject is in progress at a time. Different subjects run in parallel up
  to a bound for each plugin.
- A failure retries with exponential backoff from 5 seconds to 15 minutes.
- After 8 failed attempts, the host parks the item and runs the next item for
  the subject. The plugin status shows each parked item. An Owner can retry
  or discard it.
- The host deletes a delivered item, a parked item after 14 days, and an
  undelivered item after 7 days. The plugin status counts expired items.
- The host queues nothing for a plugin that is not installed. Removal deletes
  the queue of the plugin.
- A new event version is a new name. When a plugin stops subscribing to a
  name, the host deletes its queued items of that name at startup. This
  applies to core events and to plugin events.
- A payload is bounded and carries no secret.

### 10. Durable timers

`timers.schedule@1` schedules one callback for a plugin at a time, with a
key and a bounded payload. Scheduling the same key again replaces the timer.
`timers.cancel@1` removes it. The delivery engine delivers the callback.
Examples: release a room after a no-show, end a matching-gift window, renew a
provider subscription, and take the next step of a recovery sequence.

### 11. Storage

- `storage.kv@1` replaces the key read and key write imports for new
  plugins and adds `compareAndSet(key, expected, value)`. The current limits stay:
  128-byte keys, 64 KiB values, 1 MiB for each plugin.
- `storage.blob@1` stores large objects for a plugin with a quota that the
  install review shows. Evaluate it during installed parity.

### 12. Feeds

A feed is a dataset that a plugin publishes with `feeds.publish@1`. Feeds
are the preferred mechanism for records that Widgets show.
`DataSourceProvider` and `ManagedPresentations` stay until feeds represent
each current use.

| Subject       | Rule                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------ |
| Identity      | The feed definition `<feedId>` appears as Data Source provider `<plugin identity>.<feedId>`.                       |
| Datasets      | A feed has one dataset, or one dataset for each instance. A Widget binds to the dataset of one instance.           |
| Schema        | At most 16 fields. This is the limit of a Player Data Document dataset.                                            |
| Records       | At most 2,000 records, each with a stable ID of at most 80 characters. These are the Player dataset limits.        |
| Size          | At most 512 KiB of canonical JSON for one publication.                                                             |
| Schema change | A changed schema is a new feed version, `<feedId>@<n>`.                                                            |
| Publication   | A publication replaces the complete record set of one dataset. It names the revision that it replaces.             |
| Expiry        | A publication can set `validUntil`.                                                                                |
| Staleness     | A feed declares its expected refresh interval. A late feed becomes a `contenthealth` condition and `feed.stale@1`. |

**Local overrides.** An operator can edit a record field in Studio when the
feed allows it. The host stores the edit by dataset, record ID, and field.
The feed declares one rule for each field:

- `upstream`: the publication always wins. No edit is possible.
- `local`: the edit always wins.
- `local_until_changed`: the edit wins until a publication changes that
  field. Then the edit is removed and Studio records why.

The host applies overrides when it projects the dataset. A record that a
publication removes also removes its overrides.

**Remote images.**

- A record field can name a remote image through a connection.
- The host imports images after the publication commits. A failed import
  leaves the field empty and adds a status attention item.
- The import uses the media pipeline with generated paths and bounded decode
  dimensions.
- The host stores one copy of each image by SHA-256 as a private plugin
  asset, within a quota for each plugin.
- The host discards an image that no current record names after 24 hours.
- Images are in backups with other media variants. An explicit purge deletes
  them. Removal keeps plugin data, as for every plugin.

**Plugin assets.** A record field of type `plugin_asset` names a private
plugin asset by its ID. Plugin state can name one too.

- A remote image import (above) creates a plugin asset.
- An approved moderation item can create a plugin asset. See section 13a.
- A plugin asset is not in the Media library. The host grants it to a Player
  only while a current feed record or the plugin state for that screen names
  it.
- The 24-hour discard rule above applies to every plugin asset.

**Withdrawal.** Content from outside can be wrong, and an operator must be
able to remove it from every screen. The purge-list wire format and the
untrusted-input expiry policy below are candidate designs for future public
input. Verify the implemented feed withdrawal behavior against its contract.
Do not enable a new untrusted-input path without effective withdrawal,
offline expiry and cache revocation. Select protocol bounds at that time.

- A publication without a record, or plugin state without a value, removes
  it at the next plugin-only revision. An online Player stops showing it
  within normal delivery time.
- When no current record or state names a plugin asset, the host adds its
  SHA-256 digest to the purge list of each screen that received it. The
  manifest carries the purge list for 7 days. The list holds at most 256
  digests, newest first.
- A Player deletes each cached object on the purge list unless its current
  manifest names the same digest for another reason, for example as a Media
  library item. It never uses a purged object as an offline fallback.
- A feed or plugin state that can hold moderated input declares `untrusted`.
  The host then limits `validUntil` to 72 hours after the publication. The
  plugin publishes again to extend it. A Player that stays offline stops
  showing the data when it expires and shows the plugin fallback. Without
  this limit, an offline Player could show withdrawn content for weeks.

### 13. Personal data

Keep the implemented retention and purge rules. Subject export and erase,
participant fields and the sensitive Player-state mechanism below are
candidate designs. Do not expose new personal data on a Player unless the
host can enforce the necessary retention, cache, capture and access rules.

- A setting, instance field, feed field, or participant field can be marked
  `personal`.
- A plugin declares a retention period for each personal field or record
  kind. The host purges what it stores when the period ends.
- A bundled plugin with its own tables implements `PurgeExpired(ctx,
before)`. The host calls it daily and records the result.
- An Owner can export or erase the personal data of one subject when the
  plugin declares a subject key.
- Masking happens before data enters Player state. For example, a holds
  display shows initials only.
- Player state that holds personal data is marked `sensitive`. A Player
  keeps sensitive state in memory only and does not write it to its cache.
  After a restart without the Server, the plugin shows its fallback.
  Screenshots, previews, thumbnails, and Watch Live frames hide the plugin's
  surfaces while sensitive state is shown.
- Backups keep personal data until the backup expires. The plugin
  documentation must say this.

### 13a. Moderation

**Deferred design, not a contract.** The details below record one candidate
approach. Reuse existing resource, media, approval and lifecycle owners
where their semantics match. Do not commit to these API names, schemas
or numeric limits before a consumer justifies them. If public input can
reach a screen, enforce moderation or an explicitly safe bounded aggregate,
retention and revocation before enabling that path. Safety controls for
an enabled feature are not optional.

Content Review and moderation review different things:

- Content Review (`internal/approvals`) reviews an immutable submission of a
  Playlist, a Layout, or a Campaign before publication. A change that a
  plugin makes with `content.write@1` goes through Content Review when the
  review policy requires it. The plugin does not build its own approval
  workflow.
- Moderation reviews untrusted input before a plugin uses it. Examples are a
  `public` webhook request, participant input, a post from a social network,
  and a message from a chat platform.

The host owns moderation. A plugin does not keep its own review state.

**Queues.** A plugin declares each moderation queue in its manifest with:

- a title;
- an item schema from `packages/config-schema`, with at most 16 fields;
- a reviewer capability, which must be a plugin capability of the same
  plugin. See the companion access record;
- a retention period for pending items, at most 30 days;
- the `personal` marker on each field that holds personal data;
- a limit of pending items, 1,000 by default.

**Items.**

- `moderation.submit@1` adds one item. An item has a stable ID from the
  plugin, the field values, an optional instance, an optional source label,
  and at most 4 media references.
- An item is at most 16 KiB without its media.
- The host imports item media through the media pipeline into private plugin
  storage. The media is not in the Media library. No Player receives it before
  approval.
- A repeated item ID changes nothing.
- A full queue refuses a new item with `queue_full`.
- The item states are `pending`, `approved`, `rejected`, `expired`,
  `withdrawn`, and `taken_down`. A `pending` item can change to `approved`,
  `rejected`, `expired`, or `withdrawn`. An `approved` item can change to
  `taken_down`. No other change is possible. The plugin can withdraw a
  pending item.

**Decisions.**

- Studio generates the queue page. A person with the reviewer capability
  approves or rejects an item, with an optional note. One request can decide
  at most 50 items.
- The host calls the moderation hook in the reviewer's `studio` request,
  with the reviewer as the actor and the time limit of `handle_ui_request`.
  A bundled plugin implements `HandleModeration(ctx, plugin.Decision)
error`. An installed plugin exports `handle_moderation`.
- The hook can call `content.write@1` and `media.ingest@1` as the reviewer.
- The host records the decision only when the hook succeeds. The hook must
  give the same result when it receives the same item ID again.
- The audit event records the reviewer, the queue, the item ID, and the
  decision. It never records a `personal` field value.
- In the hook, `moderation.promote@1` turns a media reference of the approved
  item into a plugin asset (section 12). Only an approved item can be
  promoted. A plugin asset records the item that it came from.

**Takedown.** A person with the reviewer capability can take down an
approved item.

- The item state becomes `taken_down`. Only an `approved` item can change to
  this state.
- The host calls the moderation hook with the decision `taken_down`. The
  plugin removes the item from its state, feeds, and content.
- The host revokes each plugin asset that came from the item. It stops the
  grant to Players even when a record or state still names the asset. It puts
  the digest on the purge list at once and does not wait for the 24-hour
  discard rule.
- The host records the takedown before it calls the hook, so a failed hook
  cannot keep a revoked asset on a screen. When the hook fails, the host
  retries it and shows the item in the plugin status until the hook
  succeeds.

**Retention.**

- A pending item expires at the end of the queue retention period.
- The host deletes the field values and the media of a decided or expired
  item after 7 days. It keeps the decision record without `personal` fields.
- An approved item gives the plugin its data in the hook. The plugin copies
  what it needs into its own state, a feed, or content.

### 14. Notifications and other provider slots

The two implemented provider slots remain. Other slots are examples,
not requirements. Add a slot only for a concrete extension need.

A provider slot is a typed interface of a core feature. Core owns the
semantics. The plugin supplies one function.

| Slot                     | Core feature               | The plugin supplies                          |
| ------------------------ | -------------------------- | -------------------------------------------- |
| `notifications.channels` | `notify`                   | Delivery of a rendered message to a channel. |
| `contenthealth.checks`   | `contenthealth`            | A check of one item that core passes in.     |
| `automation.triggers`    | Automation engine (future) | A trigger source with typed events.          |
| `automation.actions`     | Automation engine (future) | An action with typed input.                  |
| `takeovers`              | Takeovers                  | A request up to the declared maximum class.  |

**Content health checks.** A check declares the item kinds that it reads:
playlist, Layout, Widget instance, or media item. During its sweep,
`contenthealth` passes each changed item of those kinds to the check in the
`system` context. The item is a read-only API model, not a database row. The
check returns zero or more named conditions with a severity and a short
reason. A bundled plugin implements `CheckContent(ctx, plugin.ContentItem)
([]plugin.Condition, error)`. An installed plugin exports `check_content`. Core owns the incident and the Studio report. A check gets no other
read access to content, because a sweep has no operator and no content
access decision. A readability check, for example, compares text size and
contrast in the item that it receives.

`notify` keeps its incident rule: volume comes from incidents. A message to
one named person, such as a visitor's host, is not a notification channel.
It needs a separate decision before a plugin can send it.

Content approval goes through Content Review, and review of untrusted input
goes through moderation. See section 13a.

### 15. Player contribution

Keep `player.state`, surfaces, `player.clock@1`, `player.fonts@1`,
`player.media@1` and `player.presentation.observe@1`. Reuse the Player
Capability registry, Player Core, Shared Runtime and native service
boundary. Do not introduce a second presentation implementation.

**State and time.** A clock is state: its value, start time and running
state. Players use their corrected clock. Use the existing plugin-only
revision path for live changes.

**Reports (candidate).** If a consumer needs a Player-to-Server result
that existing state and Activity cannot represent, define a bounded,
versioned report service. Bind it to the authenticated screen, active
installation, declared plugin and current generation. Enforce ownership,
payload and rate limits. Reuse shared delivery for durable callbacks
where applicable. A report does not invent Activity vocabulary or grant
management access.

**Audio (candidate).** Reuse media playback first. If it cannot play a
required short sound, define a narrow one-shot playback operation with
cached, authorized assets, bounded volume and existing sleep, priority,
accessibility and offline policy. Audio sequences, gapless concatenation,
custom queues and speech synthesis are not prerequisites. Speech synthesis
is a separate core presentation decision.

**Device resources (candidate).** A consumer can justify a typed service
on a supported Player host. Define the smallest operations on an
operator-assigned resource. The host owns I/O, capabilities, permissions,
sandbox access, failure behavior and qualification. Serial, USB printers,
GPIO, UDP and multicast are examples, not requirements. Do not expose
arbitrary paths, raw device enumeration or general native execution.
Preserve Edge privilege and isolation constraints.

**Performance.** Measure the existing state path with a representative
consumer. Record latency, Server CPU, database writes, traffic and
reconnect behavior under expected load. A fast path needs evidence
that the current path misses a documented requirement. If justified,
preserve generation ordering, bounded memory, backpressure, reconnect
state and durable state ownership. Do not reserve a transport API.

### 16. Content and media from plugins

The read services are implemented. Writes, media ingestion and editor
actions below are deferred candidate contracts. Add them only when
existing domain operations cannot meet an actual consumer need. Preserve
the authorization and review rules if implemented.

- `media.ingest@1` adds a file to the Media library through the media
  pipeline, as the acting operator.
- `content.write@1` creates and changes playlists, Widgets, and schedules
  through the canonical domain services, with the operator's authorization.
  Content Review applies when the review policy requires it.
- `content.read@2` reads playlists, Layouts, Widgets, media items, Data
  Sources, schedules, and screen groups as models that the service owns. A
  `studio` call applies the operator's capabilities, content access, and
  screen access, as the Studio API does. A `background` or `system` call
  reads the installation under the install-time grant, by the rule of
  section 3. `content.read@1`, the package grant that exists today, stays
  frozen. `activity.read@1` reads proof of play, compliance, and current
  screen activity in the same way. It is a separate grant because Activity
  is a different class of data. See
  [plugin read services](../plugin-read-services.md).
- `media.ingest@1` and `content.write@1` run in the `studio` context only. A
  timer, a job, an event, a webhook, and a Player report have no operator.
  They cannot call these services.
- A plugin that acts on outside input, such as a chat message that asks for a
  publication, puts the input in moderation. The reviewer's decision runs in
  the `studio` context, so the hook can write content as the reviewer.
- A plugin that must stop showing something at a time uses an instance with a
  `window` schedule or a feed publication with `validUntil`. It does not
  change content from a timer.
- Studio editor action slots let a plugin propose a change to the open
  draft. The operator accepts or rejects the proposal. A proposal never saves
  by itself.

### 17. Studio

Use generated settings, instance, connection, feed, webhook and status
pages where they apply. A plugin with no instances can have a useful
landing page. Use the existing Studio UI kit and standalone routes for
custom operator interfaces. Installed plugins use their sandbox frame.

The companion access record owns restricted principal and session
boundaries. Add a surface only when an existing route cannot serve the
consumer. Do not add separate shells, settings pages, status panels or
role editors for each plugin domain.

### 18. Installed plugin entry points

Keep `tilecast.call_v1` and the existing guest ABI. Expose an implemented
service to installed plugins only when the host can enforce its grants,
ownership, lifecycle, transport bounds and failure behavior. Adapt
bundled Go hooks and installed Wasm exports to the same domain owner
and callback envelope where semantics match. Parity means equivalent
supported behavior, not equal privilege.

Current installed entry points remain supported. Add exports for
implemented callbacks only as needed, with explicit declaration and
install review. Use the real verifier and guest host in conformance
tests. Compare the same fixture for bundled and installed callers.
Do not require a new ABI or runtime.

### 19. Tooling

Keep the existing scaffold, generated schemas, typed SDK and conformance
harness. Defaults must cover common cases without granting authority.
Derive route, API and automation metadata from one definition. Do not
add a recipe for each domain. Use a small package fixture to exercise
install, update, rollback and removal. Keep examples with product
value; do not ship a proof plugin for each capability.

The scaffold offers `--plugin-api 3 --no-instances` for a plugin without
instance kinds. That scaffold grants no read service.

## Phases

The old phase numbers identify historical work. They do not define a
required sequence of future features. These milestones replace the
previous phases 4–7 as release commitments.

| Milestone                           | Scope                                                                                                                  | Completion evidence                                                                              |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Foundation (historical phases 1–3)  | Existing settings, instances, secrets, connections, storage, feeds, delivery, events, webhooks and provider contracts. | Existing contract and regression suites.                                                         |
| Stabilization (historical phase 3V) | Shared reads, zero-instance routes, bounded generated instance kinds, bundled migration where safe.                    | Plugin and Player compatibility, upgrade and rollback tests.                                     |
| Installed parity (before expansion) | Audit and converge existing capabilities in order of package needs.                                                    | Real installed package and bundled conformance through shared host services.                     |
| Optional extensions                 | Restricted interaction, Player operations, protocols, moderation, content writes and editor actions when justified.    | Concrete consumer, contract review and applicable security, compatibility and platform evidence. |

Stabilization is the target for 1.6, subject to release validation.
Do not hold 1.6 for optional extensions. Do not describe Plugin Manifest
API 3 as full installed parity until verified. The API version is
independent of the product release number.

### Stabilization and current work

The stabilization work is complete. Keep these rules for later changes:

- Do not rewrite shipped migrations or change published contracts or
  stored authorization without a compatibility plan.
- Keep old Player wire entries while a supported Player needs them.
- Do not start the remaining old Phase 4 features solely because the old
  table lists them.

### Implementation status

This section records the state at the end of the stabilization milestone.
"Verified" means that automated contract, regression, upgrade or
conformance tests in this repository cover the behavior. It does not mean
device or release qualification.

Implemented and verified:

- The foundation contracts (historical phases 1–3) for bundled plugins.
- One rule for unattended Server service calls.
- `content.read@2` and `activity.read@1` for packages and bundled plugins,
  with the shared-read corrections.
- Up to sixteen generated instance kinds, and zero-instance routes.
- Emergency Alerts and Forms on Plugin Manifest API 3. Upgrade tests start
  from schema 138 (Tilecast 1.5.0).
- Plugin capabilities through roles, staff pages, and pending grants that
  a role edit keeps.
- Shared `storage.kv@1` for packages and bundled plugins, tested with a
  real installed package.
- One migration sequence through `00159`. Tests apply it to a new
  database, to schema 138, and to a database at `00158`.

Implemented, awaiting qualification:

- Old Player wire compatibility for Emergency Alerts on real Players.
  Automated tests cover the wire, not devices.
- Plugin state delivery at fleet scale.
  [The measurement](../plugin-state-performance.md) simulates Players in
  one process on one host.
- Servers with more than one replica. The Emergency Alerts reconciliation
  lock is local to one process.

Intentionally host-specific:

- The exceptions in the
  [installed parity matrix](../plugin-installed-parity.md#compatibility-matrix).
  An installed guest never reads a raw secret.

Deferred until a consumer needs them:

- Kiosks, public links and link analytics. The branch
  `park/plugin-v3-links-kiosks` keeps their earlier implementation.
- More Player services, audio, hardware services, MQTT, TCP and stream
  transports, a fast state path, participant broadcasting, editor slots,
  blob storage and example plugins. The branch
  `park/plugin-v3-player-services` keeps the experimental Player services.
- The deferred package exports in the installed parity matrix.

### Developer readiness

This section records the Developer Readiness milestone (2026-12-05). It
follows [Need before primitive](#need-before-primitive): each shared
capability has a real consumer.

Implemented and verified:

- `npm run plugins:new` makes a Plugin Manifest API 3 plugin by default,
  with zero-instance, Server-only, and Player-facing variants. Plugin API v2
  stays available on request.
- Package manifest version 5: organization settings in the `package`
  profile of the configuration schema, and connections with fixed HTTPS
  hosts. The consumer is the Repository Status sample, which reads the
  GitHub REST API with an access token. The `http_fetch` import could not
  serve it, because the guest would hold the token.
- `settings.read@1` and `http.fetch@1` for packages, through the records,
  the outbound engine, and the secret headers of bundled plugins. No new
  credential store, OAuth flow, or connection framework. `secrets.read@1`
  stays bundled-only. See the
  [installed parity matrix](../plugin-installed-parity.md#compatibility-matrix).
- Studio settings and connection pages for packages, which reuse the
  generated plugin pages.
- Removal deletes the package's settings, secrets, connections, and
  managed presentation.
- The package SDK packing tool, `tilecast-package`, and the starter
  template `packages/package-template`, with a reproducible build, a
  real-host test, and an example release workflow with Sigstore build
  provenance. No new registry, signing authority, or publishing service.
- Reproducible builds of the committed sample modules, checked in CI.

Not qualified:

- External Player plugin surfaces on Windows and Android. Both stayed gated
  at this decision. Tilecast 1.7 enables them. See
  [External Player plugins](../external-player-plugins.md#windows-and-android-enablement).
  The Browser Player has no external Plugin surface.
- No package is in the Marketplace catalog. A listing waits for a published
  artifact that has been installed on a Tilecast release in its range.

Deferred until a consumer needs them:

- Package instances, screen settings, OAuth 2.0 connections, operator
  origins, and private network connections.
- A local directory install in Studio. A development build installs an
  unsigned package from its public GitHub release.

### Installed parity and consolidation

The [Plugin-provided content decision](plugin-provided-content.md) selects
installed feed parity as the next content-authoring step. It defines the
replacement for external managed presentations and preserves the internal
Emergency Alerts lifecycle. The existing contracts remain active until the
replacement is implemented.

Audit the implementation before changing code. The package ABI still
exposes `kv_get`, `kv_set` and `http_fetch`, while bundled API 3 uses
`storage.kv@1` and `http.fetch@1`. Different interfaces do not prove
duplicated code. Trace storage, quotas, networking, caller identity and
lifecycle to their owners. Where behavior is duplicated, share the
owner and retain thin adapters that preserve old namespace, data,
limits, errors and security policy. Do not silently expand package
grants or change stored data.

Use the existing registry, generated SDK and dispatcher. Inventory
each service and callback as shared, bundled-only, package-only or
intentionally host-specific. Prioritize settings and instances,
storage, connections, timers and delivery, feeds and events according
to package needs. For each shared capability, test explicit grants,
unattended and actor contexts, scope, activation epoch, cancellation,
budgets, install, update, rollback and removal. Do not force equal
implementation language, wire size or privileges. Keep secret
references opaque where possible; do not expose raw secret reads to
untrusted guests for parity. Use canonical domain operations, not
a generic database or content API.

Review service families, including separate timer schedule and cancel
grants, for cohesive operations and meaningful permission boundaries.
Do not rename existing service IDs for consistency alone. Retain
frozen `content.read@1` and its successor. Version actual contract
changes only.

Completion means a documented common plugin model with a real
installed package that exercises supported shared capabilities and
a compatibility matrix of intentional exceptions. It does not require
every future Player service, network protocol or participant feature.

### Need before primitive

A proposal must identify the actual consumer, alternatives tested,
contract owner, trust boundary and maintenance cost. Compare code
and operational complexity before and after. Prefer a test fixture
over a new maintained demonstration plugin. Add only missing
operations. A design note is not a backlog item or a release gate.

## Consequences

Consequences below apply to implemented contracts, or to optional
extensions only if a separate review approves them. They do not require
those extensions to be implemented.

- A typical plugin declares settings and instances and writes two hooks.
- A first-party plugin and an installed plugin use one vocabulary. The
  security boundary changes when a plugin moves between trust classes.
- Keep legacy contracts until their supported consumers migrate. Retire
  authoring surfaces only after compatibility verification.
- The host owns tables for settings, instances, secrets, DEKs, connections,
  webhook tokens, delivery, timers, feeds and overrides. Optional features
  need their own justified storage changes.
- The installation gains a KEK. An operator who loses the KEK and its export
  must enter each secret again.
- Operator-approved private origins let the Server reach the local network.
  For installed plugins, the consent control, the address check, and the
  redirect rule contain this risk.
- Local `http` and `tcp` origins send data without encryption on the local
  network. A separate consent is necessary before a secret travels this way.
- Public webhooks and participant sessions accept input from the internet.
  Rate limits and moderation contain abuse. They do not remove it.
- A `fetch-back` webhook accepts requests that it cannot authenticate. Each
  request can cause one read from the provider, within the rate limit.
- A provider that signs without a timestamp allows a replay after the 7-day
  delivery ID window. The plugin reads current provider state, so a replay
  does not change the result.
- OAuth connections need an HTTPS public URL and an OAuth client that the
  operator registers.
- A device service that widens Edge permissions needs hardware
  qualification and a separate threat-boundary review.
- Device services are optional. Do not reserve service names or expand
  hardware permissions without a concrete consumer.
- Stream connections keep sockets open from the Server to brokers and local
  systems. Messages during an interruption are lost, so a plugin must read
  current values again after each reconnect.
- If a future public-link consumer needs counts, they are not viewer
  measurements. A public redirect must not execute plugin code.
- A future untrusted-input path must support effective takedown and
  bounded offline validity on every supported Player. Select the purge
  format and expiry bound with the consumer.

## Rejected alternatives

- **Keep adding `Host` fields for each need.** Each plugin would still repeat
  host work, and installed plugins would never receive the fields.
- **Run every plugin in WebAssembly.** Studio would lose React pages for large
  plugins, and every bundled plugin would need a rewrite first.
- **Treat both trust classes as equal security boundaries.** It would give
  false assurance about bundled plugins.
- **Give installed plugins their own SQL schema.** It would break the one
  migration sequence that exact-version restore uses.
- **A shared OAuth client or an OAuth relay.** One registration cannot match
  every installation's redirect address. A relay adds a proprietary
  dependency.
- **Synchronous webhook handling.** Providers expect an answer within
  seconds. A slow plugin would lose events.
- **Webhooks without polling.** Many installations have no public address.
- **Add the fast path before a measurement.** Plugin-only revisions may be
  enough.
- **Plugins that own arbitration, approval, or localization.** These are core
  semantics. Plugins fill provider slots.
- **Secret tables in each plugin.** Each plugin would write its own
  cryptography.
- **Native Player code in installed plugins.** The Plugin Model V2 record
  rejects it.
- **A review state in each plugin.** Each plugin would build its own queue,
  retention, audit, and media quarantine for untrusted input.
- **Content Review for untrusted input.** Content Review reviews immutable
  submissions of Playlists, Layouts, and Campaigns. A social post or a poll
  answer is not such a submission.
- **`content.write@1` in a `background` or `system` context.** A timer or a
  webhook has no operator. A write would have no accountable actor and no
  content access decision.
- **A verification preset for each provider.** The `pairs` header format,
  the `url.body` signed string, the `verify` hook, and `fetch-back` cover the
  known forms without code for each provider.
- **Device speech synthesis as a plugin service.** It adds a Player
  presentation mechanism and language behavior. Section 1 makes it core.
- **Plain HTTP to any address.** It would expose public traffic and cloud
  metadata addresses to plugins.
- **Stream messages in the durable delivery queue.** A busy broker would
  write each message to the database. Live values need the latest value, not
  every value.
- **Stream connections held by plugin code.** A hook runs for at most 30
  seconds, and an installed plugin has no socket.
- **A plugin route that redirects.** Plugin code would run for each scan,
  and a plugin could build an open redirect.
- **Withdrawal through normal cache eviction.** A Player evicts an unpinned
  object only under storage pressure, so withdrawn content could stay on
  disk and return as an offline fallback.
- **Plugin events with free names.** A name without the publisher's identity
  could collide, and core would need to know plugin names.

## Open questions

Resolve these questions when a consumer requires the optional feature.
They do not block stabilization or installed parity.

- Which abuse controls must public webhooks, public links, and participant
  sessions have beyond rate limits? Tilecast must not require a proprietary service.
- How does a plugin send a message to one named person without breaking the
  incident rule of `notify`?
- How does a person link an external chat or calendar identity to a Tilecast
  account, so that a plugin can attribute an action to that person?
- Which Player hosts can keep sensitive state in memory only without a
  change to their cache design?
- Can each Player host delete one purged object at once? The Browser Player
  can delete from Cache Storage but not from the browser HTTP cache.
