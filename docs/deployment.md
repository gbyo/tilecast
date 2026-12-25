# Deployment

## Local network

Copy `deploy/docker/.env.example` to `deploy/docker/.env`, set a strong PostgreSQL password, leave `TILECAST_COOKIE_SECURE=false` for plain HTTP, and start the Compose file. Restrict port 8080 to the trusted LAN with the host firewall.

Docker bridge networking does not reliably publish multicast DNS on every Linux distribution, so `TILECAST_MDNS_ENABLED` is disabled in the Compose example. Players can always use the server's LAN address manually. Advanced Linux installations may enable mDNS when the container has appropriate host-network multicast access.

## Font catalog

The organization font library can copy families from the Google Fonts catalog. The Server contacts `api.fontsource.org` and `cdn.jsdelivr.net` only when an administrator browses or adds a family. Players and Studio never contact the catalog. To stop all catalog requests, set `TILECAST_FONT_CATALOG_ENABLED=false`. Uploads of TTF and OTF files continue to operate. See [Organization font library](fonts.md).

Mosaic, the Tilecast usage and reliability reporting, is off until an administrator enables it in Studio. When it is on, the Server sends one report a day to `https://mosaic.tilecast.org`. Players never contact Mosaic. To forbid Mosaic on a deployment, set `TILECAST_MOSAIC_DISABLED=true`. This setting overrides the Studio choice and stops every Mosaic network request. Development and demo builds never send reports. See [Mosaic](mosaic.md).

## Installer deployment

The documentation site builds `https://tilecast.org/install.sh` from
`deploy/docker/install.sh` and embeds the canonical `deploy/docker/compose.yml`.
It creates a fresh directory (default `~/tilecast`) with `compose.yml` and a
private `.env`. Run the installer on the server host with a local Docker socket
and a Docker Compose version that supports `up --wait --wait-timeout`.
The installer uses the Stable server image, rejects existing Tilecast project
containers and volumes, and never installs Docker or deletes data. A stopped
container named `tilecast-install-lock` prevents concurrent installers on the
same Docker daemon from creating the project. The installer removes this
container when it exits. It checks for an existing project after address input,
after lock acquisition, and again before service startup. Run subsequent
Compose commands from the installation directory. If startup fails after
the installer writes the files, keep `.env` and the volumes. Check
`docker compose -p tilecast ps` and correct the fault before you retry
`docker compose -p tilecast up -d --wait`. A loopback address works
only on the host. For a separate display, check the published port and
the public URL from the display network.

`https://tilecast.org/install-container.sh` serves the same installer at a
permanent address. `https://tilecast.org/install-managed.sh` is the Tilecast
Managed bootstrap. It installs nothing until `deploy/managed/readiness.json`
is `enabled`. See [Tilecast Managed packages](release-process.md#tilecast-managed-packages).

The definitions for self-hosted app platforms (CasaOS, Runtipi, and Umbrel)
are Container installations in `deploy/catalog`. They pin the Server and
PostgreSQL images of one Stable release and keep the settings of
`deploy/docker/compose.yml` except for a container-local HTTP listener while
the pinned Server lacks protected setup. These draft definitions are blocked
from normal use until a compatible release is qualified. See
[`deploy/catalog/README.md`](../deploy/catalog/README.md).

`TILECAST_BIND_ADDRESS` limits the published HTTP port to a host IP address.
An empty value preserves the normal Compose behavior. The installer sets
loopback for local-only or HTTPS proxy deployments, and the selected private
IPv4 address for direct LAN HTTP deployments. Loopback installer deployments
require Docker Engine 28.0.0 or later. Earlier versions can expose loopback
ports to other hosts on the same network segment. See [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/).

## Secret files

The Server reads these secrets from a file when the variable with the `_FILE`
suffix names the file:

- `TILECAST_DATABASE_URL_FILE`
- `TILECAST_PRESENTATION_NETWORK_KEY_FILE`
- `TILECAST_SMTP_PASSWORD_FILE`
- `TILECAST_GITHUB_TOKEN_FILE`
- `TILECAST_RELEASE_PUBLISH_TOKEN_FILE`
- `TILECAST_SUPERVISOR_TOKEN_FILE` (Managed only)

Use Compose or Docker secrets to keep these values out of the container
environment. Set the variable or its `_FILE` form, not both: the Server
refuses to start when both are set. The Server removes trailing line breaks
from the file and keeps all other characters. The file must be readable by
the `tilecast` account in the image, uid 100 and gid 101, and must not be
larger than 64 KiB. Tilecast Managed uses these files. See
[Tilecast Managed](tilecast-managed.md).

`TILECAST_SETUP_CODE_FILE` names a setup code document: the SHA-256 hash and
the expiry of a one-time code, never the code. When it is set, first-run
setup requires the code, and a missing or malformed file stops the Server.
Tilecast Managed writes and rotates this file (`tilecast-admin setup-code`).
Tilecast Container does not set it and keeps the open first-run setup.

Managed also sets `TILECAST_SUPERVISOR_SOCKET` and
`TILECAST_SUPERVISOR_TOKEN_FILE` together. These are installation-owned.
The token file is copied into the Server container with mode 0400 and
uid 100, gid 101. The restricted socket directory is the only host bind
mount. Do not mount the Docker socket or the local administration socket.
A disconnected socket does not change the installation to Container.
The public installer still installs Tilecast Container; Managed remains
in development. See [Tilecast Managed](tilecast-managed.md).

## HTTPS reverse proxy

Set `TILECAST_PUBLIC_URL` to the external URL and `TILECAST_COOKIE_SECURE=true`. Forward HTTP to `server:8080` on a private Docker network. Preserve WebSocket upgrade headers for the existing Player and Studio realtime connections.

When Players stay on the local network and staff use the public URL, Players use the local address of the Server. The optional `TILECAST_LOCAL_PLAYER_URL` (an HTTP or HTTPS origin) lets `GET /install-edge.sh?network=local` write that address into an Edge Player. The former Legacy endpoint remains for recovery only. It changes no cookie, CSRF, or passkey behavior. Tilecast Managed sets it from its network settings.

This is also what makes passkeys possible. Browsers refuse WebAuthn outside a secure context and reject an IP address as a relying party identifier, so a plain-HTTP LAN installation can offer authenticator apps and recovery codes but not passkeys. `TILECAST_PUBLIC_URL` must be the address browsers actually use. When the proxy's external hostname differs from what the server sees, set `TILECAST_WEBAUTHN_RP_ID` (a bare hostname) and `TILECAST_WEBAUTHN_ORIGINS` (comma-separated, with scheme) together. The server logs the reason at startup whenever passkeys are disabled. See [multi-factor-authentication.md](multi-factor-authentication.md).

Behind a proxy, every client shares the proxy's address. The sign-in, setup code, pairing and plugin webhook limits then count all clients together, so a few wrong passwords from one visitor can block sign-in for everyone for ten minutes. Set `TILECAST_TRUSTED_PROXIES` to the exact addresses of controlled reverse proxies. Only use a CIDR when every address in it is a trusted proxy; never trust a shared Docker network. For the bundled Cloudflare Tunnel profile, set `TILECAST_TRUSTED_PROXY_SERVICE=cloudflared` instead so trust follows only the connector address. Managed automatically trusts its selected proxy or tunnel service. The Server then uses the client address that a listed proxy reports in `X-Forwarded-For` for these limits, for audit entries, and for the address shown on a pairing request. It reads that header from no other peer. See [plugin-webhooks.md](plugin-webhooks.md).

### TLS key agreement

Edge, Windows, Android, and macOS use the shared native Player TLS client for
HTTPS and secure WebSockets. It prefers TLS 1.3 with `X25519MLKEM768` from
[RFC 10024](https://www.rfc-editor.org/rfc/rfc10024.html). The hybrid group
combines X25519 with ML-KEM-768 to protect recorded traffic against future
quantum decryption. Certificate signatures can still use classical algorithms.
The Player accepts classical TLS 1.3 and TLS 1.2 peers and verifies the
certificate and host name for each TLS connection. A configured HTTPS address
does not fall back to HTTP. Explicit local HTTP carries traffic in the clear.

TLS protects the connection from the client to the point that terminates it.
This includes API and authentication traffic, media uploads and downloads,
commands, previews, Watch Live, and updates that use that connection. Managed
HTTPS terminates TLS at [Caddy](tilecast-managed.md#managed-https) and uses
private HTTP from Caddy to the Server. For an external reverse proxy, check the
proxy version and configuration. Check each TLS connection independently if
the proxy also uses HTTPS to reach its upstream.

| Connection                                   | Key agreement depends on                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Studio and Browser Player                    | The browser and the endpoint. Tilecast JavaScript uses the browser's TLS implementation.                                                                                                                                                                                                                                                                                                                                 |
| Legacy Electron Player                       | Electron's Node.js stack for the Player WebSocket and Electron or Chromium networking for browser and media requests.                                                                                                                                                                                                                                                                                                    |
| iOS and iPadOS Studio                        | Apple's TLS stack for `URLSession` and the system WebKit for Studio. Apple enables the hybrid group by default for `URLSession` starting in iOS and iPadOS 26. [Apple TLS security](https://support.apple.com/guide/security/tls-security-sec100a75d12/web)                                                                                                                                                              |
| Player Websites and direct third-party media | The renderer or platform media stack and the destination. The shared client covers media delivered by the Tilecast Server. It does not set TLS policy for third-party content. Local presentation protocols such as AirPlay have their own transport.                                                                                                                                                                    |
| Server, CLI, and Supervisor outbound TLS     | Go defaults for HTTPS and SMTP with TLS. These defaults include `X25519MLKEM768` on the Tilecast Go toolchain. The peer must also support the group. This applies to HTTPS webhooks, remote data sources, package and update downloads, and registry requests. HTTP or SMTP without TLS carries traffic in the clear. [Go TLS defaults](https://go.dev/doc/go1.24#crypto/tls)                                            |
| Offsite backups                              | Restic and the S3 endpoint set the HTTPS behavior. For SFTP, OpenSSH and the SSH server select the SSH key exchange. The Supervisor keeps its host key check.                                                                                                                                                                                                                                                            |
| Cloudflare Tunnel                            | The client to Cloudflare edge and `cloudflared` to Cloudflare are distinct connections. The tunnel supports hybrid key agreement over QUIC. Check the connection mode in use. The documented local route uses HTTP from `cloudflared` to Tilecast. [Cloudflare Tunnel parameters](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/run-parameters/#post-quantum) |

Use OpenSSL 3.5 or later to check the TLS endpoint. Include the public host
name for certificate verification and SNI. Add `-CAfile path/to/ca.pem` if
the installation uses a private CA. Check the `Negotiated TLS1.3 group` line
for `X25519MLKEM768`.

```sh
openssl s_client -brief -connect signage.example.org:443 -servername signage.example.org \
  -verify_hostname signage.example.org -verify_return_error -tls1_3 </dev/null
```

This tests the endpoint with OpenSSL. To verify a specific Player or browser,
inspect that connection's negotiated group in the TLS endpoint's diagnostics
or in its TLS 1.3 ServerHello. The expected group code is `4588` (`0x11ec`).

## Cloudflare Tunnel

Cloudflare is optional. Follow [`deploy/cloudflare/README.md`](../deploy/cloudflare/README.md) to enable the profile. The Tunnel route should target `http://server:8080`. Do not publish PostgreSQL.

Do not apply a Cloudflare Access login policy to the hostname that players use. A player cannot complete an Access login or send Access service-token headers. Players using a Tunnel normally enter its public HTTPS hostname manually. LAN discovery advertises local services only and is not a Tunnel discovery mechanism.

The dashboard CSP permits Cloudflare Web Analytics' beacon when a proxied deployment injects it. Automatic injection reports to the same origin. Keep `script-src` free of `unsafe-inline` when applying a custom CSP.

Do not enable HTML rewriting or analytics injection on verified Player frame
downloads under `/api/v1/player/packages/`. The Server sets
`Cache-Control: private, no-cache, no-transform` for these frames.
If a Player reports `widget_frame_digest_invalid`, check for proxy
modifications. Disable Rocket Loader and Web Analytics for the frame URLs
with a hostname-specific configuration rule.

## Presentation Networks

If the installation uses Presentation Networks, set
`TILECAST_PRESENTATION_NETWORK_KEY` in the server environment. It must decode
to exactly 32 bytes as 64-character hex or standard/raw URL-safe Base64. Keep
the key in the deployment secret store and outside the Compose file, database
backup, and settings export; the example environment file contains an empty
placeholder. The database stores only AES-256-GCM ciphertext, so a
database restore without the same external key requires every saved Wi-Fi
credential to be entered again in Studio. See [Presentation Networks](presentation-networks.md).

## Plugin secrets

A plugin can store a secret, such as an API token, in its settings. The Server
encrypts it with a key in `TILECAST_SECRETS_KEY_FILE`. The default is
`/data/secrets/kek.json`, in the `tilecast_data` volume. The Server creates the
file at first start with mode `0600`. Keep the file across container
recreation. The path must not be inside `TILECAST_MEDIA_ROOT`,
`TILECAST_UPDATE_ROOT`, `TILECAST_BACKUP_ROOT`, or `TILECAST_PACKAGES_ROOT`. The
Server refuses to start when it is.

Tilecast backups never contain the key. A file-level copy of the whole
`tilecast_data` volume does contain it. To prevent that, mount the key file from
a separate secret or volume and set `TILECAST_SECRETS_KEY_FILE`.

After the first start, export the keys and store the file apart from your
backups:

```sh
tilecast-server secrets export-kek /secure/location/keys.json
```

Studio warns Owners until an Owner confirms the export. A restore without the
keys starts, and each lost secret shows `needs a new value`. See
[Plugin secrets](plugin-secrets.md).

## Marketplace

The marketplace needs no configuration. The Server fetches the official
catalog automatically, refreshes it each hour, and keeps serving the
last valid listings during an outage. A fresh installation serves the
bundled catalog snapshot until the first refresh succeeds. See
[Marketplace](marketplace.md).

## Server releases

Tilecast Server ships three channels. Stable is the recommended channel for normal self-hosted installs. Beta gives early access to the next Stable release. Development tracks `main` and may change frequently or break. There are no other channels.

Server releases are part of one coordinated Tilecast release. The workflow `.github/workflows/release.yml` publishes the Server image, Tilecast Edge, the Windows Player, and the Android Player from one commit under one version. [`release-process.md`](release-process.md) is the full specification.

- A Stable release is `vX.Y.Z`. It publishes `ghcr.io/gbyo/tilecast-server:X.Y.Z`. When it is the newest Stable release, it also moves `stable` and `latest`.
- A Beta release is `vX.Y.Z-beta.N`. It is a GitHub pre-release. It publishes `ghcr.io/gbyo/tilecast-server:X.Y.Z-beta.N` and moves `beta` when it is the newest release of either kind.
- A Stable release also moves `beta` when it is newer than the current Beta, so Beta installs follow Stable.

An alias always names the same artifact as the version tag that it was promoted from. An alias never moves backwards, and it never moves for a release that is not published. `latest` is a compatibility alias for `stable`.

Development builds from `main` publish `development` and `sha-<commit>` tags through `.github/workflows/server-image.yml`. That workflow never creates a release and never moves `stable`, `latest`, or `beta`.

Normal installs run a published image. `TILECAST_VERSION` in the deployment's `.env` is the one place that selects the installed server version. Keep `stable` to follow Stable releases. Set `beta` to test the next Stable release. Pin an explicit version, for example `0.26.0`, for controlled upgrades. Never point production installs at `development` unless the intent is to track `main`. For an upgrade, change to the directory that contains `compose.yml` and `.env` (`~/tilecast` by default for installer deployments, or `deploy/docker` in a repository checkout):

```sh
# Take and verify a backup first.
# Set TILECAST_VERSION in .env to the desired release.
docker compose pull
docker compose up -d
```

Installations that still use the former Compose file with a `build:` section under `server` must update the deployment files once before the first image-based upgrade; pulling them in the existing checkout is the simplest path. After that one-time transition, production upgrades must not use `git pull`, `git checkout`, or `docker compose up --build`. To build and run the server from source instead, add the development override:

```sh
docker compose --env-file deploy/docker/.env -f deploy/docker/compose.yml -f deploy/docker/compose.dev.yml up -d --build
```

The Docker build sets the Studio Node.js old-generation heap limit to 4096 MiB. Set `TILECAST_DASHBOARD_HEAP_MB` in the development build environment to change this limit. Give the Docker builder sufficient memory for the heap and other build processes. This setting does not change Server runtime memory limits.

The running server reports its build identity through `tilecastVersion`, `channel`, `buildCommit`, and `buildDate` in the system status response. Stable builds report the bare version with channel `stable`. Beta builds report `X.Y.Z-beta.N` with channel `beta`. Development builds report `0.0.0-dev` with channel `development` plus their real commit, so they are never mistaken for a release. The same identity is stamped into backup manifests (`tilecastVersion`, `serverChannel`, `buildCommit`, `buildDate`); archives written before these fields existed remain valid and decode with empty values.

A Beta server satisfies the compatibility range of an extension package in the same way as its Stable release. A Beta and the Stable release of the same version have the same core version.

To cut a release, dispatch the `Tilecast Release` workflow from `main` with the version. Do not push a tag. Check the published releases before you choose a version. The workflow refuses a version that is not newer than the published releases. See [`release-process.md`](release-process.md).

## Data and upgrades

Studio entry documents require cache revalidation after an upgrade.
Hashed assets keep their immutable cache policy.
A missing asset returns HTTP 404 instead of the Studio entry document.
Application routes still serve the Studio entry document.

The `postgres_data` volume stores relational state. The `tilecast_data` volume stores originals, playback variants, thumbnails, posters, and temporary resumable uploads beneath `/data/media`. It must remain mounted across server/container recreation. The media tree is never served directly by the container.

The production image includes FFmpeg and FFprobe and runs as the unprivileged `tilecast` user. Readiness checks database access, writable media storage, and both executables. Configure limits with `TILECAST_MAX_UPLOAD_BYTES`, `TILECAST_MEDIA_WORKERS`, `TILECAST_MEDIA_RESERVED_FREE_BYTES`, `TILECAST_VIDEO_MAX_WIDTH`, `TILECAST_VIDEO_MAX_HEIGHT`, `TILECAST_VIDEO_MAX_FRAME_RATE`, and `TILECAST_KEEP_ORIGINALS`.

A complete backup requires:

- the PostgreSQL database.
- `/data/media/originals`.
- `/data/media/variants` and `/data/media/thumbnails` (or time to regenerate them in a future recovery tool).
- deployment configuration, excluding copied secrets from documentation or source control.
- the original Player artifact, manifest, and detached signature for each direct release upload, stored separately.

Backup creation takes the database snapshot first and then archives the media
files. A deletion that finishes in between removes files the snapshot still
names, so the server compares the files named by active asset variants with the
archive and takes the snapshot again, up to three times. A backup that still
differs fails with `media files changed during the backup`; run it again. A
file that was already missing before the backup does not fail it.

Manual and scheduled Tilecast archives omit Player update files. The automatic
pre-restore archive also includes verified direct uploads. Provider-backed
releases are not included. Restore reconciles each release against its archived
artifact path, size, and SHA-256 digest. Download missing provider-backed
artifacts again. Upload the original three signed files for each missing direct
release to restore its existing record and deployment references.

Backup format version 2 requires this reconciliation. Older servers reject
version 2 archives. Servers that support version 2 can still restore version 1
archives.

Also preserve the exported plugin secret keys (see
[Plugin secrets](plugin-secrets.md)) when any plugin stores a secret. A Tilecast
backup holds the encrypted secrets and never the keys.

Also preserve the external `TILECAST_PRESENTATION_NETWORK_KEY` separately when
Presentation Networks are in use. It is not stored in Tilecast backups. A
database/media restore is incomplete until the key is restored and assigned
players have reconciled their current network revision.

The database holds every enrolled authenticator secret. Unlike a password or a device credential, a TOTP secret cannot be hashed, so anyone who can read a database backup can generate codes for any enrolled account. Protect backup archives accordingly. Passkeys store only a public key and do not carry this risk.

Upload finalization is journaled in PostgreSQL. Keep both the database and
media volume available during upgrades so the reconciliation worker can finish
a storage move or recover a move whose database commit was interrupted. The
recovery operation is idempotent; it does not create a second asset/variant,
and abandoned temporary data is cleaned only after its recovery window. Do not
manually delete rows in `finalizing` while recovery is running.

Take database and media snapshots from a consistent maintenance window. Restoring only PostgreSQL produces missing-file errors. Restoring only media produces unreferenced files. Pin released Tilecast image tags rather than `latest`, back up both volumes before upgrades, and review migration notes.
Scheduling limits are configured with `TILECAST_MAX_SCHEDULES` (1000), `TILECAST_MAX_SCHEDULE_TARGETS` (250), `TILECAST_MAX_GROUPS_PER_SCREEN` (50), `TILECAST_SCHEDULE_PREFETCH_DAYS` (14), `TILECAST_SCHEDULE_ACTIVATION_GRACE_SECONDS` (30), and `TILECAST_CLOCK_SKEW_WARNING_SECONDS` (300). Players need reasonably accurate clocks and current timezone data. Studio surfaces reported skew rather than changing offline evaluation time.
Website defaults are `TILECAST_WEBSITE_ALLOW_PRIVATE_HTTP=false`, `TILECAST_WEBSITE_DEFAULT_TIMEOUT_SECONDS=20`, `TILECAST_WEBSITE_MAX_TIMEOUT_SECONDS=120`, `TILECAST_WEBSITE_MIN_REFRESH_SECONDS=30`, `TILECAST_WEBSITE_MAX_ALLOWED_HOSTS=25`, and `TILECAST_WEBSITE_MAX_ASSETS=500`. Enabling private HTTP is appropriate only for trusted LAN destinations. It does not permit public HTTP or nonstandard ports.

Structured Source fetch defaults are `TILECAST_SOURCE_ALLOW_PRIVATE_NETWORKS=false`, a 15-second timeout, 2 MiB response limit, three redirects, five-minute minimum refresh, and one-day maximum refresh. Enable private networks only when administrators intentionally need an internal ICS endpoint. The fetcher never uses calendar credentials or environment HTTP proxies.

Air Quality uses `TILECAST_AIR_QUALITY_BASE_URL`, defaulting to `https://air-quality-api.open-meteo.com`. The hosted endpoint is accepted only when a source explicitly acknowledges noncommercial use. Commercial installations must point this setting at an operator-managed self-hosted compatible endpoint. Tilecast does not store Open-Meteo API keys.

Transit accepts public GTFS Static ZIP and GTFS Realtime protobuf feeds. Static archives are cached for 6–168 hours while realtime departures refresh every 30–300 seconds. CAP Alerts accepts public CAP 1.2 XML or bounded Atom/RSS indexes. An update replaces the alerts that it references. If the server cannot read an alert in an index, it keeps the last copy until that alert expires. If it can read none of them, the refresh fails.

Weather Data Sources are optional and make outbound HTTPS requests from Tilecast Server to MET Norway. Each Weather source stores a contact email or HTTPS URL for the required identifying User-Agent, uses conditional cache headers, keeps last-known-good prepared records, and projects “Data from MET Norway” attribution. Coordinates and contact details never enter Player manifests. Weather does not become a required Tilecast cloud dependency.

Deploy the v13-capable Player before the declarative server/dashboard release. The server remains in dual-projection mode: capability-reporting Players receive v13 while older Players continue receiving v11/v12. Presentation compiler catalog changes invalidate manifests automatically and do not install code on Players.
Takeover and command limits use `TILECAST_MAX_TAKEOVER_DURATION_HOURS`, `TILECAST_MAX_TAKEOVER_TARGETS`, `TILECAST_MAX_PENDING_COMMANDS_PER_SCREEN`, `TILECAST_DEFAULT_COMMAND_EXPIRY_MINUTES`, `TILECAST_IDENTIFY_SCREEN_MAX_SECONDS`, and `TILECAST_COMMAND_RETENTION_DAYS`.

Automated NWS monitoring is configured in Studio under Plugins → Emergency Alerts. The server needs outbound HTTPS access to `api.weather.gov` for the state/county/forecast-zone picker and active alerts. Monitoring is disabled by default, identifies the installation in its User-Agent, polls no more frequently than once per minute, records upstream health without response bodies or secrets, and is not a replacement for local life-safety systems.

Database URLs, bind addresses, storage roots, executable paths, worker limits, logging, tunnel tokens, signing keys, and hard security limits remain deployment configuration. Studio shows only safe configured/healthy status and cannot read or edit secret values. Runtime settings may narrow but never exceed these hard limits.

Player updates use `TILECAST_UPDATE_MANIFEST_PUBLIC_KEY` (base64 raw Ed25519 public key), `TILECAST_UPDATE_ROOT` (default `/data/updates`), `TILECAST_UPDATE_MAX_APK_BYTES` (default 512 MiB), and `TILECAST_UPDATE_RETENTION_DAYS` (default 90). Custom Player builds can supply `TILECAST_PLAYER_RELEASE_ML_DSA_POLICY` through the Container `.env` file while the official policy is empty; see [Release verification](release-process.md#ml-dsa-65-qualification). Owners can connect the official Tilecast Updates OAuth App from Studio. Set `TILECAST_GITHUB_CLIENT_ID` to the public client ID of a custom device-flow-enabled GitHub OAuth App to configure Advanced access. `TILECAST_GITHUB_TOKEN` remains an optional environment-managed alternative for higher API limits and takes precedence over Studio authorization. GitHub synchronization itself is optional because Owners can upload signed release bundles directly. `TILECAST_RELEASE_PUBLISH_TOKEN` optionally enables the narrowly scoped CI release-upload endpoint. Tokens are not returned by diagnostics. Never install an OAuth client secret, update-manifest private key, or Android keystore on Tilecast Server. Preserve `/data/updates` through the existing `/data` volume because it contains verified APKs and any locally authorized GitHub credential.
