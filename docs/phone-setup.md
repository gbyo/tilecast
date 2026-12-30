# Phone setup

Phone setup lets a person give a new screen its Tilecast Server address with a
phone or computer. The person does not type the address with a remote.

Status:

- The relay and the Studio setup route are implemented. Edge, Android, and
  the shared Windows/macOS host use Player Core to display and receive a setup code.
- Protocol version 2 uses the draft hybrid HPKE suite. Version 1 is removed;
  there is no downgrade or compatibility path.
- Phone setup is enabled by default for an early rollout on Edge, Android, and
  the shared Windows/macOS host. The public relay is deployed. The hybrid HPKE
  specification is still a draft, and physical-device qualification is pending.
  Operators can disable the feature with the host settings below.
- LAN discovery and manual entry do not depend on phone setup. Browser Player
  and retired Electron Player do not implement phone setup.

## Why a relay

A new screen does not know the server address. The phone knows it, because
the person opens Tilecast Studio on the phone. The address must go from the
phone to the screen.

The only network operations that every Tilecast Player can do are:

- show a QR code;
- open outbound HTTPS and WebSocket connections.

Some Players cannot accept inbound connections. The Browser Player cannot
listen on a port. Windows asks for firewall approval when an application
listens. Guest Wi-Fi and AP isolation block traffic between a phone and a
screen. A phone on a cellular network cannot reach the screen.

Thus the phone and the screen meet at a fixed public address: the setup relay.
Both sides connect out to it. The relay carries one encrypted envelope from
Studio to the screen. The relay cannot read the envelope.

The Tilecast Server does not use the relay. Phone setup is an optional aid.
LAN discovery and manual entry stay available on every Player. If the relay is
not available, those methods continue to operate.

## Parts

| Part            | Responsibility                                                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Player          | Makes independent recipient keys, shows the QR and short code, waits on the relay, opens the envelope.                                      |
| Setup page      | Static page on the relay. Resolves a typed code if needed, asks for the Studio address, opens Studio. Never sends the address to the relay. |
| Studio          | Seals the server address for the Player key and delivers the envelope to the relay.                                                         |
| Relay           | Holds one envelope for one setup code. Gives it to the waiting Player one time.                                                             |
| Tilecast Server | Not changed. The Player pairs with the server through the [pairing protocol](player-protocol.md).                                           |

## Sequence

1. The Player makes a X-Wing key pair and a setup code. The setup code is
   16 random bytes.
2. The Player opens a WebSocket to the relay with the setup code.
3. The Player shows a QR code with the setup page URL.
4. The person scans the QR code with the phone camera. The phone opens the
   setup page.
5. The person enters the Studio address. The setup page opens
   `/screens/setup` on that address and keeps the fragment.
6. Studio seals the server address and the installation ID for the Player key.
   Studio sends the envelope to the relay.
7. The relay sends the envelope to the Player. The Player closes the
   WebSocket, and the relay then closes the slot.
8. The Player opens the envelope. The Player then does the same steps as for a
   typed address: URL policy, identity read, installation ID check, and server
   confirmation.
9. The Player starts pairing. The person approves the screen in Studio on the
   phone.

## Typeable setup code

The default setup surface shows the QR code and, when registration succeeds,
an eight-character code grouped as `K7MF-2X9P`. Visiting the setup site without
a valid QR fragment shows a code-entry form. The direct setup option opens
discovery and manual URL entry; neither requires the relay.

The Player generates a second, independent X-Wing recipient key. It registers
that public key with the existing rendezvous ID. The short code is the first
40 bits of SHA-256 over the UTF-8 string
`tilecast-setup-code-v2\0<r>\0<k>` (NUL separators, canonical unpadded base64url
values), encoded using Crockford base32. The browser verifies this commitment
before constructing the existing version 2 fragment. Codes are case-insensitive;
whitespace and hyphens are ignored and O/I/L map to 0/1/1.

- `POST /v2/rendezvous` with `Authorization: Rendezvous <r>` and JSON
  `{"k":"..."}` registers the code and returns 201. A collision returns 409.
- `POST /v2/rendezvous` with `Authorization: SetupCode <code>` resolves the
  registered `{r,k}` once; unavailable, expired or consumed codes return 404.
- Posting the same registration with `"revoke":true` invalidates the code
  and closes its rendezvous slot, even after a code lookup. The relay
  discards a queued envelope and refuses more deliveries with 410.
  The Player revokes it on rotation, delivery or leaving setup when reachable.
  A crashed or disconnected Player's abandoned entry expires after 30 minutes;
  its old rendezvous cannot reach a replacement session.
- The code registry stores only the separate public key and rendezvous ID for
  up to 30 minutes, retaining a tombstone until expiry to prevent reuse.
  The lookup is limited to 10 requests per minute per IP per Cloudflare location.
  Both operations use the existing WAF-protected route.

The code is a 40-bit locator/commitment, not an authentication credential.
The relay never sees the QR recipient key, and the envelope remains v2 HPKE.
Unlike the QR flow, a relay that knows the registered public key and rendezvous
can create an envelope for the secondary recipient. Therefore the Player
**must show the exact normalized HTTPS server address and require explicit
local confirmation before contacting that server**. Decline or timeout does
not start pairing. The existing installation identity check and Studio
approval still apply. The short code does not replace the six-character
Studio pairing code. If registration fails, QR-only setup and direct setup
remain available.

## QR code

The QR code contains this URL:

```text
https://setup.tilecast.org/#v=2&r=<setup-code>&k=<player-key>
```

| Field | Value                                                                      |
| ----- | -------------------------------------------------------------------------- |
| `v`   | `2`                                                                        |
| `r`   | Setup code. 16 random bytes, base64url without padding, 22 characters.     |
| `k`   | Player public key. X-Wing, 1216 bytes, unpadded base64url, 1622 characters |

The values are in the fragment. A browser does not send the fragment to a
server. Thus the relay does not get the setup code or the key from the setup
page.

The setup page rejects a fragment that does not agree with this table. It
gives Studio the fields in the order `v`, `r`, `k` and removes other fields.

## Setup page

The setup page is static. It does not send a request to the relay.

- It applies the shared server address policy to the Studio address. The
  corpus in `packages/player-contracts/fixtures/server-url-policy.json` pins
  the page implementation.
- It lets the person select whether to keep the address in the phone browser
  `localStorage`. If selected, the next setup shows this address. Clear the
  selection to remove the saved address.
- It opens `<address>/screens/setup#v=2&r=<setup-code>&k=<player-key>`.
- It uses the browser language and supports the nine Studio languages.
- Its Content Security Policy permits only its own scripts and styles.
- It has the appearance of the Studio sign-in page. `scripts/build.mjs` takes
  the logo from `apps/dashboard/src/components/TilecastLogo.tsx` and the Geist
  font from the package that Studio uses. `setup.css` copies the Studio theme
  values from `apps/dashboard/src/styles.css`.

## Envelope

Studio uses HPKE base mode with X-Wing (ML-KEM-768 + X25519, KEM ID
`0x647a`), HKDF-SHA-256 (`0x0001`), and AES-256-GCM (`0x0002`).
The application context (HPKE `info`) is UTF-8 `tilecast-setup-v2`.
The authenticated additional data is the UTF-8 setup code. Only one message
uses the HPKE context. The relay knows the setup code; it is not a secret
input to the key derivation function.

The implementations are Rust `hpke` 0.15.2 and browser `@hpke/core` 1.10.1
with `@hpke/hybridkem-x-wing` 0.7.1. They use the current draft X-Wing suite.
Do not implement a KEM combiner or HPKE in Tilecast.

The envelope is a JSON object:

```json
{
  "v": 2,
  "enc": "<1120 byte encapsulation, base64url without padding>",
  "ct": "<ciphertext and tag, base64url without padding>"
}
```

The encrypted plaintext is at most 1024 bytes, with a 16-byte tag. The relay
limits the wire envelope to 4096 bytes. The QR URL is at most 4096 bytes.
Neither the relay nor the Player accepts a version 1 envelope.

The payload is a JSON object:

```json
{
  "serverUrl": "https://signage.example.org",
  "installationId": "0b0f4a52-9f1e-4f43-a0a4-6d3f7c1d2e11"
}
```

The shared fixture in `packages/player-contracts/fixtures/phone-setup-envelope.json`
contains a JavaScript-sealed envelope that the Rust Player opens. Studio tests
also seal and open new envelopes. The relay test checks transport without decryption.

## Relay API

The relay has one endpoint, `/v2/rendezvous`. The setup code is in the
`Authorization` header as `Rendezvous <setup-code>`. The setup code is never in
a URL path or a query string.

### Player connection

The Player sends `GET /v2/rendezvous` with a WebSocket upgrade.

- The relay sends one text message: the envelope. Then it closes with code
  `1000`.
- The close frame from the Player tells the relay that the Player has the
  envelope. If the connection breaks before the relay gets this frame, the
  relay keeps the envelope and sends it on the next connection. Thus a Player
  can get the same envelope two times.
- The Player must send a WebSocket ping frame at intervals of 30 seconds or
  less. The runtime answers with a pong frame. It does not wake the Durable
  Object for a ping frame, and Cloudflare does not bill ping frames.
- The Player must not send data messages. The relay closes the socket with code
  `1003` when it gets a data message.
- The Player makes a random token of 16 bytes for each setup code. It sends the
  token as base64url in the `Tilecast-Setup-Owner` header of each connection,
  registration, and revocation. The Player never shows the token.
- The first connection with a token owns the slot. The relay keeps only the
  SHA-256 hash of the token. It refuses a later connection or revocation without
  the same token, with status `409` and code `rendezvous_owned`.
- A new connection from the owner replaces the old connection. The relay closes
  the old connection with code `4409`. A Player from before the token does not
  own its slot, so any new connection for the same setup code replaces it.
- The relay closes the socket with code `4408` when the setup code expires
  or the Player revokes it.

### Studio delivery

Studio sends `PUT /v2/rendezvous` with the envelope as the body. The relay
permits this request from all origins. The request carries no cookies.

| Status | Body or `error.code`           | Meaning                                                 |
| ------ | ------------------------------ | ------------------------------------------------------- |
| `202`  | `{"data":{"delivered":true}}`  | The waiting Player received the envelope.               |
| `202`  | `{"data":{"delivered":false}}` | The relay holds the envelope until the Player connects. |
| `400`  | `invalid_envelope`             | The body does not agree with the envelope shape.        |
| `401`  | `invalid_rendezvous`           | The `Authorization` header has no valid setup code.     |
| `409`  | `rendezvous_occupied`          | The setup code already has an envelope.                 |
| `410`  | `rendezvous_closed`            | The setup code expired, was revoked, or was used.       |
| `413`  | `envelope_too_large`           | The body is larger than 4096 bytes.                     |
| `429`  | `rate_limited`                 | Too many requests from this client address.             |

When a Player is connected, the relay waits a maximum of 5 seconds for the
close frame from the Player. Without this frame, the answer is
`"delivered":false`.

A Player connection also gets `410`, `401`, or `429` with the same codes. It
gets `409` with code `rendezvous_owned` when another Player owns the slot.

### Slot lifetime

A setup code opens a slot when the relay first sees it. The slot accepts one
envelope. The slot closes when the Player confirms the envelope or revokes
the code. The relay deletes the slot 60 minutes after it opens.

The slot is longer than the Player wait limit. Thus one slot covers a full
setup session. A long slot does not decrease security, because the screen
shows the setup code. Each new slot costs a request, an alarm, and row writes.

The relay keeps no other record. It does not record the setup code. It names
the slot with the SHA-256 hash of the setup code.

## Player requirements

- Show the setup QR code only when the Player has no server.
- Make a new key pair, setup code, and owner token for each setup session, after
  code `4408` or `4409`, after status `409` or `410`, and after each envelope.
- Stop the setup session 30 minutes after it starts if no envelope arrives.
  Close the relay connection. Replace the QR code with a prompt to press the
  remote select button. Start a new setup session when the person presses the
  button or when the Player starts again. A screen that stays on the setup
  screen for days thus does not use the relay.
- Keep the private key in memory only.
- Apply the server URL policy to `serverUrl`. Reject an address that the
  policy rejects.
- Read the server identity. If the installation ID is not `installationId`,
  reject the address.
- Start pairing with the address. The pairing screen shows the server
  organization, the server address, and the local-HTTP warning before a
  person approves the screen in Studio.
- Keep LAN discovery and manual entry on the same screen.
- Never send a device credential, a poll secret, or an enrollment token to the
  relay.

### Implementation

Player Core owns the setup session in
`crates/player-core/src/pairing/phone_setup.rs`. `player-client` owns the relay
connection and the envelope in `crates/player-client/src/phone_setup.rs`.

- A host turns phone setup on with `PairingCoordinator::with_phone_setup`.
  `PairingCoordinator::run` then runs the session beside the pairing loop.
- Core starts a session only when reconcile shows the setup surface for a
  Player without a server. A typed address, a reset, or enrollment stops the
  session.
- Core reports the session in `PairingStatus::Setup { phone }` as
  `PhoneSetupView::Ready`, `Confirm`, `Paused`, or `Unavailable`. The host draws it.
- An unreachable relay shows `Unavailable` and retries after 15 seconds. The
  retry interval doubles to at most 5 minutes, inside the 30-minute session.
- `PairingCoordinator::resume_phone_setup` starts a new session after
  `Paused`. Core accepts the resume request while the host displays the
  paused state.
- `PairingStatus::Waiting` carries the session server address, so a host that
  did not start the session can show it.
- `packages/player-contracts/fixtures/phone-setup-envelope.json` pins the
  envelope. `player-client` and Studio open it. The relay tests carry it unchanged.

Each host draws the session and supplies the relay address. Set
`phone_setup = false` in the native host TOML or use an empty Android build
property to disable phone setup:

| Host          | Surface                                                              | Relay setting                                                                   |
| ------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Edge          | Runtime setup surface through `phoneSetup` in the setup presentation | `[pairing] phone_setup` and `setup_relay_url` in `/etc/tilecast-edge/edge.toml` |
| Windows/macOS | Runtime setup surface through `phoneSetup` in the setup presentation | `[pairing] phone_setup` and `setup_relay_url` in the host TOML config           |
| Android       | Compose primary setup screen with secondary direct setup             | Build property `TILECAST_PLAYER_SETUP_RELAY_URL`; defaults to the public relay  |

The Runtime shows the QR code when the setup presentation has
`phoneSetup.state` `ready`. It shows a "Show setup code" control for `paused`
when the host reports `capabilities.phoneSetup`. The control calls
`setup.resumePhoneSetup`. On Edge the renderer forwards it to `tilecastd` as
the IPC method `setup.resume_phone_setup`. A `Confirm` surface calls
`setup.respondPhoneSetup(code, accept)` (Edge: `setup.respond_phone_setup`).
The current confirmation token is consumed exactly once by Core.

## Studio requirements

- `/screens/setup` requires a signed-in account with `screen.pair`. The login
  redirect keeps the setup fragment out of the query string.
- Phone setup requires HTTPS for Studio because the sender uses Web Crypto.
  Local HTTP installations can use LAN discovery or manual entry.
- Studio sends its own origin as `serverUrl`. The phone reached Studio at this
  address, so the screen can often reach it too.
- Studio sends its installation ID as `installationId`.
- Studio uses a fixed relay address. Studio does not get the relay address from
  the fragment.
- Studio asks the person to confirm the address before delivery. After relay
  acceptance, it tells the person to look at the screen and enter or scan the
  pairing code. The person approves it with the existing approval flow.
  If delivery fails or the code expires, Studio tells the person to look at the
  screen before trying again. It gives the person a way to use a pairing code
  without sending a second envelope. Studio removes the used setup fragment
  from the current history entry when the person continues.
- The QR scanner in the Pair screen dialog accepts a setup QR code. Studio
  reads the fragment with the same rules as the setup page. Then it seals and
  delivers the envelope directly, without the setup page. The scanner must not
  load the scanned URL.

## Security

| Threat                                   | Result                                                                                                                                                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A person reads the QR code on the screen | The person can deliver a different address. The Player shows the server organization before pairing. Approval needs a Studio sign-in on that server. The person cannot take the slot from a connected Player or revoke it, because the owner token is not in the QR code. |
| The relay or its operator is hostile     | The relay cannot open the envelope. It can drop or delay delivery. It cannot forge a QR delivery without the QR public key; it can forge a code-entry delivery, which requires local confirmation of the exact address.                                                   |
| A person repeats an old envelope         | The slot accepts one envelope. The additional data binds the envelope to one setup code. The Player makes a new key for each QR code.                                                                                                                                     |
| A person guesses a setup code            | The QR rendezvous ID has 128 random bits. The typed code has a 40-bit space, rate limits, and local confirmation.                                                                                                                                                         |
| A person sends too many requests         | The relay limits connections/registrations to 60, deliveries to 20, and lookups to 10 each minute for each client address. An envelope is at most 4096 bytes.                                                                                                             |

The relay sees client IP addresses and the time of each setup. It does not see
the server address or the installation ID.

The Player WSS connection can negotiate hybrid TLS key agreement. The version 2
HPKE envelope also uses hybrid key agreement independent of TLS. The payload
contains a server address and installation ID, not a device credential or
enrollment token. The relay operator can drop or delay a message; the static
setup page must also be served with its specified security headers.

### Post-quantum qualification

Version 2 implements the draft suite. The December 2026 early rollout enables
phone setup before the [hybrid HPKE specification](https://datatracker.ietf.org/doc/draft-ietf-hpke-pq/)
is final and before physical-device qualification. This does not establish
production qualification. If the final suite changes, use a new wire version
instead of changing version 2. Remaining qualification work:

1. Confirm the final specification and library versions; run the cross-language
   fixtures and negative tests with those versions.
2. Test scanning the full QR on physical displays and iOS and Android phones.
   Test typed codes on desktop and mobile, local confirmation, login, MFA, approval, expiry, invalid messages, and manual entry fallback.
3. Maintain the deployed relay and setup page with the matching version and rate limits.
4. Qualify the full delivery and installation identity check on each supported
   Player.

## Operation

The relay is a Cloudflare Worker with two SQLite Durable Object classes. Static
assets serve the setup page. The relay does not need a database or secrets.

- The Player socket uses WebSocket hibernation. A waiting Player does not use
  Durable Object duration between pings.
- Requests served by static assets do not use the Worker allowance. The
  rendezvous and health endpoints do; unmatched paths and methods can also
  invoke the Worker unless blocked at the zone.
- The rate limits use the Workers rate limiting binding.
- The production address is `setup.tilecast.org`. The Worker is attached to
  this custom domain; its workers.dev URL and previews are disabled.

### Usage and plan

| Activity                                  | Worker requests | Durable Object requests | Rows written |
| ----------------------------------------- | --------------- | ----------------------- | ------------ |
| One completed setup                       | 3               | 3                       | 8            |
| One setup session without an envelope     | 1               | 2                       | 3            |
| One rejected request (rate limit, format) | 1               | 0                       | 0            |

On the Workers Free plan, each of these three values has a limit of 100,000 a
day for the account. When a value reaches its limit, requests fail until
00:00 UTC. Phone setup then stops for all installations. Manual entry and LAN
discovery continue to operate.

A request that the rate limit rejects still counts as a Worker request. One
client at the per-address limit can thus use most of the Free plan allowance.

The initial deployment uses Workers Free. Its original zone rate rule
matches only `/v2/rendezvous`, which leaves health and unmatched requests
able to consume the Worker allowance. Close that gap before relying on
the rollout's availability:

1. Run `npm ci`, `npm run build`, and `node scripts/edge-policy.mjs` in
   `apps/setup-relay` to generate the two Cloudflare rule definitions from
   the exact built assets.
2. Add the generated custom **Block** rule in the zone's
   `http_request_firewall_custom` phase. It applies to `setup.tilecast.org`
   only and admits exact GET/HEAD asset paths and the two Worker paths.
   Requests to missing files, arbitrary URLs, and non-asset methods are
   rejected before they can consume the Worker allowance. Do not allowlist
   whole asset directories or skip other firewall rules.
3. Update the existing zone rate rule in `http_ratelimit` with the
   generated `rateLimitRule` definition. It includes both `/v2/rendezvous`
   and `/healthz`: 10 requests per 10 seconds per client IP and data center,
   blocked for 10 seconds. The Free zone plan cannot match the hostname in
   this phase; the limit applies to those exact paths throughout the zone,
   including health checks on other hostnames. Preserve unrelated rules.
4. Deploy with `npm run deploy` (Wrangler must be signed in to the account
   that owns the domain). Verify the page and its assets, WebSocket upgrade,
   delivery, health response, and an unmatched path blocked at the edge.
   Regenerate and coordinate the custom rule with every asset or API route
   change; never leave a removed asset path allowlisted.

These rules run before Worker code and preserve the separate Worker-level
connect and delivery limits. They are not a global quota cap; coordinated
traffic can still exhaust the daily allowance. Monitor usage and retain the
manual-entry fallback; consider Workers Paid only when justified.

An operator can run a separate relay for protocol tests. The Player settings
can select that relay. A custom Studio build must use the same fixed origin
and allow it in the Server content security policy. Most installations use
the public relay.
