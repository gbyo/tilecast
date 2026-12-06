# ADR: Plugin capabilities and plugin sessions

Status: proposed. Plugin capabilities are the first priority. Plugin
capabilities and staff pages are implemented. Additional session types,
kiosks and participant sessions, are conditional designs, not release
requirements. [ADR: Plugin Model V3](plugin-model-v3.md) depends on this
record. The implementation must update `docs/access-control.md`,
`docs/plugin-api-v2.md` or its successor, `docs/api.md`, and the public
access-control pages in the same change.

## Context

### Need

Many plugins need a person to do one narrow thing without broad Studio
access:

- a counter clerk advances a "now serving" queue;
- a scorekeeper runs a game clock;
- a meeting clerk moves the agenda marker;
- a front-desk tablet signs visitors in;
- the public joins a poll or a speaker queue from a phone.

Plugin routes today accept three access levels: `AccessViewer`,
`AccessManager`, and `AccessSession`. Each one needs a Studio account with
`plugins.use` or `plugins.manage`. No access level fits a clerk, a shared
tablet, or an anonymous phone.

### Current access-control rules

- `apps/server/internal/auth/capabilities.go` defines a closed vocabulary.
  "Nothing read from the database or a request can add to it."
- `role_capabilities` stores capability strings for custom roles. The check
  is `^[a-z][a-z0-9_.]{1,63}$`.
- `NewCapabilitySet` drops a string that the vocabulary does not know. A row
  therefore cannot invent authority.
- `normalizeRoleInput` refuses an unknown string when an operator saves a
  role.
- `UpdateRole` deletes every capability row of the role and writes the new
  set.
- Owner-reserved capabilities exist only on the Owner role.
- A non-Owner can grant only capabilities that it holds.

### Reference

Use the existing role and route model first. Do not create a new
principal type for a different presentation of an existing page.

[Grafana](https://grafana.com/docs/grafana/latest/administration/roles-and-permissions/access-control/)
uses RBAC for access to plugin features. An app plugin can declare roles
and actions in `plugin.json`. The
action names carry the plugin ID as a prefix. Grafana assigns the plugin
roles to its basic roles from a `grants` list in the same file.

## Decision, part 1: plugin capabilities

### Key

- A plugin capability key is `plugin.<identity>.<name>`.
- `<identity>` is the bundled plugin ID, or the package ID of an installed
  package.
- `<name>` matches `^[a-z][a-z0-9_]{0,31}$`.
- A key has at most 128 characters.
- A migration widens the `role_capabilities` check to accept
  `^plugin\.[a-z0-9][a-z0-9._-]{0,126}$` beside the current pattern. Package
  IDs contain hyphens, so the current pattern cannot hold them.
- The Server never parses a key to find its plugin. The definition table
  below maps each key to its plugin.

### Declaration

A plugin manifest declares each capability with:

- `name`;
- `title` and `description`, for the role editor;
- `requires`: other capabilities of the same plugin, or core capabilities.
  `plugins.use` is always required.

A plugin capability is never Owner-reserved. A plugin cannot declare a
capability that administers access.

### Definitions are kept

The Server stores each definition in a new table,
`plugin_capability_definitions`:

| Column                        | Meaning                                                  |
| ----------------------------- | -------------------------------------------------------- |
| `key`                         | Primary key.                                             |
| `plugin`                      | The bundled plugin ID or the package ID.                 |
| `title`, `description`        | The text from the current or last manifest.              |
| `requires`                    | The required capabilities.                               |
| `active`                      | True while an installed plugin version declares the key. |
| `first_seen_at`, `removed_at` | Lifecycle timestamps.                                    |

A definition row is never deleted while a role references the key.

### Lifecycle

| Event                                         | Result                                                                                                                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install or Server start with a bundled plugin | Each declared key is `active`.                                                                                                                                         |
| Removal                                       | Each key of the plugin becomes inactive. Role rows stay. An inactive key grants nothing.                                                                               |
| Update or rollback without a key              | That key becomes inactive. The update review lists it with the roles that hold it.                                                                                     |
| Update or rollback with a new key             | The key becomes active. No role holds it until an operator grants it.                                                                                                  |
| Installation again                            | Each declared key becomes active again. Role rows regain their effect. The install review lists each role that holds a key of the plugin before the operator confirms. |
| A changed `title` or `description`            | Accepted. The text is presentation.                                                                                                                                    |
| A changed `requires`                          | Accepted only with review. The update review shows the change.                                                                                                         |

**The meaning of a key never changes.** A plugin that needs a different
meaning declares a new key. `pluginctl check` compares bundled keys with the
previous release and refuses a removed or renamed key without a recorded
reason. For installed packages, the update review shows removed keys.

### Resolution

- `ResolveCapabilities` adds active plugin keys from `role_capabilities` to
  the core set. It drops inactive keys and unknown strings, as today.
- **Owner** holds every active plugin capability.
- **Administrator** holds every active plugin capability, because it already
  holds `plugins.manage`.
- Editor, Contributor, and Viewer hold no plugin capability. A manifest
  cannot grant a capability to a built-in role. Built-in roles stay
  predictable.
- An Owner or Administrator grants plugin capabilities to custom roles. The
  delegation rule does not change.

### Role editor

- The role editor shows plugin capabilities in a group for each plugin.
- An inactive key shows as "Inactive: the plugin is not installed." It
  cannot be added.
- Saving a role keeps the rows of inactive keys. `UpdateRole` deletes and
  writes only the rows of active and core keys.
- `normalizeRoleInput` accepts an active plugin key. It still refuses a
  string that has no definition.

### Fixtures

`src/test/builtin-capabilities.json` keeps the core sets of the built-in
roles only. A second generated fixture lists the bundled plugin keys. A Go
test checks that Owner and Administrator hold each of them.

### Use

- A plugin route declares `AccessCapability("<key>")`. The key must be a key
  of the same plugin or a core capability.
- A service operation that a plugin calls in a Studio context checks the
  capability of the actor.
- Studio asks `useCapabilities().can("<key>")`. Hiding a control is still not
  a security boundary.
- Screen access still applies. A plugin capability says what a person can
  do. The screen scope says where.
- A moderation queue names its reviewer capability. The key must be a key of
  the same plugin.

## Decision, part 2: plugin sessions

Use an existing signed-in Studio principal and a plugin capability for a
focused operator page. A new session type requires a consumer that
cannot use an existing principal. A kiosk or participant session is
not a new plugin architecture.

### Staff

A staff member signs in to Studio as today. A plugin page can require
a plugin capability. Use the existing standalone routes and
`topLevel: true` for a focused page. All live role, scope and credential
checks remain in effect.

### Restricted sessions (conditional)

A shared device may need a persistent, revocable kiosk credential.
An anonymous participant may need a short-lived credential bound to
one active plugin instance. These are different security boundaries,
not reasons to implement duplicate lifecycle infrastructure.

Before adding either, review the existing session, pairing, rate-limit,
audit and credential utilities. Share the smallest useful mechanisms
for token generation and hashing, expiry, revocation, cleanup, CSRF
and enrollment where semantics match. Keep credential types, route
audiences, grant checks and lifetimes distinct. Do not create a general
credential framework solely for possible future types. A credential of
one type must never authorize a route of another type, a dashboard
route or a Player route.

### Kiosk (candidate)

Review the kiosk work in #2222 before merging. Keep it only for a
concrete shared-device need that a signed-in operator cannot meet.

If implemented, bind enrollment to one plugin, page, optional instance
and a bounded set of approved plugin capabilities. Do not grant core
capabilities. Use single-use, expiring enrollment, hashed credentials,
rate limits, secure cookies as appropriate to the deployment and
session-bound CSRF protection for unsafe requests. Verify the plugin,
instance and live grant on each request. Use separate route and cookie
audiences. Attribute actions to the kiosk and its enrolling account
without impersonating that account. Support revocation, expiry and
cleanup on plugin removal. Revocation must take effect on the next
request. Reuse existing operator UI patterns.

### Participant (candidate)

Add anonymous participation only for a concrete consumer that cannot
use a signed-in operator or restricted kiosk. Bind a participant to
one open plugin instance. Use expiring join authorization and a
separate credential audience. Close or revoke sessions when
participation ends. Enforce per-participant, address and instance
limits. Bound requests, state and any fan-out.

Do not introduce a WebSocket channel or broadcast service before a
consumer needs it. Reuse the existing transport and state mechanisms
where appropriate. Treat participant input as untrusted. Free text
and media need moderation before they reach a screen; bounded choices
can use an explicitly safe aggregate. Apply retention, erasure and
takedown rules to personal and untrusted data. A public link or join
code must not grant Studio or Player access. Studio must show the
actual reachable entry address. Do not require a proprietary relay.

### Order

Finish plugin-defined permissions and use existing staff pages first.
Prioritize installed-plugin parity. Evaluate kiosks and participant
sessions separately as consumers need them. Keep the access boundary
and applicable safety controls complete for each surface that ships.

## Consequences

- The capability vocabulary stays closed for each running set of plugins. It
  grows only from reviewed manifests.
- A removed plugin leaves inactive rows. They grant nothing and keep each
  role valid.
- Reinstalling a plugin restores earlier grants. The install review shows
  this before the operator confirms.
- If a restricted session type is added, apply the same care as the device
  credential: hashed storage, constant-time comparison after lookup, no value
  in a log or URL after enrollment, and revocation. No new type is required
  solely to complete the manifest generation.

## Rejected alternatives

- **Free capability strings in a manifest without stored definitions.** An
  uninstall would turn role rows into data that nobody can explain, and a
  role edit would delete them.
- **A `grants` list that gives plugin capabilities to built-in roles.**
  Built-in roles are protected and defined in code. A plugin must not change
  what a Viewer can do.
- **A shared user account on a kiosk tablet.** The password would be on the
  device, and the account would reach all of Studio.
- **Public webhooks for participants.** They have no session, no rate limit
  for each person, and no fan-out to phones.
