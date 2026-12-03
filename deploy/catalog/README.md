# Tilecast on self-hosted app platforms

This folder holds the definitions that install Tilecast from the app stores of
self-hosted application platforms. Each definition is a **Tilecast Container**
installation in the platform's own format. The platform owns the lifecycle:
it installs, updates, starts, stops, and removes the app. A definition never
installs the Tilecast Supervisor, never mounts the Docker socket, and never
publishes PostgreSQL. These are external hosting catalogs, not Tilecast
Marketplace packages.

Nothing in this folder has been submitted to an upstream store, and no
upstream store has accepted Tilecast. A submission needs maintainer approval.

| Platform  | Definition                                         | Format                                                                              | Status (`release.json`)                                              |
| --------- | -------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| CasaOS    | [`casaos/Tilecast/`](casaos/Tilecast/)             | Compose with a top-level `x-casaos` block (CasaOS-AppStore v2 build)                | `blocked`: requires protected first-run setup                        |
| Runtipi   | [`runtipi/apps/tilecast/`](runtipi/apps/tilecast/) | `config.json` and `docker-compose.yml` with `x-runtipi` (dynamic compose, schema 2) | `blocked`: requires protected first-run setup; custom store only     |
| Umbrel    | [`umbrel/tilecast/`](umbrel/tilecast/)             | `umbrel-app.yml`, `docker-compose.yml`, and `exports.sh`                            | `blocked`: requires protected first-run setup and both architectures |
| Portainer | none                                               | App template v3, stack template type 3                                              | Not provided; see [Portainer](#portainer)                            |

## One source for the release

[`release.json`](release.json) names the Stable release that the definitions
install: the Server image with its index digest and platforms, and the
PostgreSQL image with its digest. Every definition pins both images as
`name:tag@sha256:digest`, so a definition installs exactly the image that the
release verified, and a moved tag cannot change it.

`scripts/ci/contracts/catalog-packages.test.mjs` fails when a definition
leaves the canonical Container layout of
[`deploy/docker/compose.yml`](../docker/compose.yml) or `release.json`:

- Every image is one of the two pinned images.
- The Server keeps the canonical fixed settings (`TILECAST_ENV`,
  media and update roots, FFmpeg paths), its `/data`
  mount, and its `/readyz` health check. PostgreSQL keeps the same major
  version, its data mount, and its `pg_isready` health check.
- The database password is per installation: a platform variable or a
  generated file, never a literal. PostgreSQL has no published port. No
  service mounts the Docker socket or runs privileged or on the host network.
- A Server without protected setup binds only to container loopback; no
  catalog can be ready. The declared architectures equal the Server image
  platforms. Umbrel also requires both `amd64` and `arm64`.
- The platform metadata names the release version.

## Each definition

All three keep the two Container volumes, as bind mounts in the platform's
data directory: the Server's `/data` (media, Player updates, and backups under
`/data/backups`) and the PostgreSQL data directory. The Server runs as its
image user, not as root.

| Item              | CasaOS                                                                                                                                                                                                                                         | Runtipi                                                                    | Umbrel                                                                                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data directory    | `/DATA/AppData/tilecast/{data,postgres,secrets}`                                                                                                                                                                                               | `${APP_DATA_DIR}/data/{tilecast,postgres}`                                 | `${APP_DATA_DIR}/data/{tilecast,postgres}`                                                                                                                                                   |
| Database password | The `init` service writes 32 random bytes as hex to `secrets/postgres_password` once (mode 0440, PostgreSQL user and Server group). PostgreSQL reads it with `POSTGRES_PASSWORD_FILE`; a shell wrapper puts it into the Server's database URL. | A `random` form field, 32 hex characters, generated by Runtipi at install. | `derive_entropy` in `exports.sh`, from the device seed.                                                                                                                                      |
| Data owner        | The `init` service gives `/data` to the Server user (100:101).                                                                                                                                                                                 | The `tilecast-init` service gives `/data` to the Server user.              | The Server runs as `1000:1000`, the owner of the umbrelOS data directories.                                                                                                                  |
| Address           | Port `8080`. Set `TILECAST_PUBLIC_URL` in the app settings.                                                                                                                                                                                    | `${APP_PROTOCOL}://${APP_DOMAIN}`; secure cookies are a form field.        | `http://${DEVICE_DOMAIN_NAME}:${APP_PROXY_PORT}`, port `8618`. Umbrel's sign-in is off (`PROXY_AUTH_ADD: "false"`): Players cannot send an umbrelOS session, and Studio has its own sign-in. |
| Health            | `/readyz` and `pg_isready`, as Container                                                                                                                                                                                                       | Same                                                                       | Same                                                                                                                                                                                         |

**Qualification only.** The pinned Server (1.5.0) predates setup-code support.
All three definitions therefore bind the Server to loopback inside its own
container, and CasaOS publishes no Server port. Runtipi is unavailable and
not exposable. The proxy definitions are retained for future qualification,
but cannot reach the container-local listener. Do not submit, install as a
custom app, or expose these drafts. Changing the listener or publishing a
port before protected setup is supported recreates the unclaimed Owner risk.

A subsequent Stable release must support the Server's setup-code document.
Provision a distinct, locally retrievable code for each installation and
verify that a fresh Server rejects missing and incorrect codes before
allowing network access. Never place the code in logs, a public URL, or a
shared default. Only then restore the normal HTTP bind and platform proxy or
port, qualify the actual platforms, and mark the definitions ready.
The ordinary Container installation is unchanged.

## Updates, backups, and removal

The platform updates Tilecast when the definition in its store names a new
release; Tilecast applies database migrations when the new Server starts.
Tilecast never updates itself on these platforms. Before an update, create a
backup in Studio under **Settings** > **Backup and restore** and download it.
Backups are written under `/data/backups`, which is inside the app data, so a
platform backup of the app data directory also holds them.

Removal follows the platform, and each platform can delete the app data
with the app. Download a backup first. The definitions were not tested with
an uninstall on the platforms themselves. To move to Tilecast Managed or to the Container installation,
restore the downloaded backup on the new installation.

## Update a definition for a release

1. Set `version`, `server.digest`, and `server.platforms` in `release.json`
   from the published Stable release:
   `docker buildx imagetools inspect ghcr.io/gbyo/tilecast-server:<version>`.
   Use the index digest, never a platform manifest digest. Refresh the
   PostgreSQL digest the same way.
2. Change the image references and the version fields in each definition.
   For Runtipi, also increment `tipi_version` and set `updated_at`.
3. Run `node --test scripts/ci/contracts/catalog-packages.test.mjs`, then
   `node scripts/qualification/catalog/run.mjs --out <dir>`. The harness uses
   a unique Compose project and host data directory for every run, publishes
   no ports, and never runs a platform proxy. It does not run the platform
   itself.
4. Verify protected setup on the pinned image and each actual platform as
   described above before changing `server.protectedSetup` or the catalog
   statuses. When the image has both `amd64` and `arm64`, update the
   architectures in the CasaOS and Runtipi metadata. Umbrel requires both
   architectures in addition to protected setup.

## Submission notes

A submission is blocked until the protected setup qualification passes.
A submission is a pull request to the upstream store by a maintainer. The
upstream repositories have their own licenses; the submitted files are
contributed under them. Do not claim that a store lists Tilecast until the
pull request is merged.

**CasaOS** ([IceWhaleTech/CasaOS-AppStore](https://github.com/IceWhaleTech/CasaOS-AppStore)):
copy `casaos/Tilecast/` to `Apps/Tilecast/`. The `icon` URL already points at
that location. Run the store's `scripts/build_dist.sh` and its `validator.yml`
check before opening the pull request, and say in the pull request that it is
a new app, what it installs, and how it was tested. The store has no
per-installation secret, which is why the definition has the `init` service.

**Runtipi** ([runtipi/runtipi-appstore](https://github.com/runtipi/runtipi-appstore)):
the store says that it accepts no new applications. Publish
`runtipi/apps/tilecast/` in a public custom app store made from
[runtipi/example-appstore](https://github.com/runtipi/example-appstore); users
add its URL under **Settings** > **App Stores**. A one-time `init` service is
not in the Runtipi documentation; install the app on Runtipi 4.5 or later
before publishing the store.

**Umbrel** ([getumbrel/umbrel-apps](https://github.com/getumbrel/umbrel-apps)):
blocked until a Stable Server image has `linux/arm64`. Then copy
`umbrel/tilecast/` to `tilecast/`, confirm that port `8618` and the `media`
category are still free and valid, run `npm run lint:apps -- tilecast --check-images`
in that repository, set `submission` to the pull request URL, and include the
logo and screenshots in the pull request body only. The Umbrel team creates
the gallery assets.

## Portainer

Portainer app templates are not provided. A stack template has no way to
generate a secret per installation: each `env` entry is a static default or a
value that the user types. A template would need a shared default database
password or would ask users to invent one, and neither meets the rule above.
Portainer's own template list is maintained by Portainer, with no documented
process for third-party submissions. Portainer users deploy
[`deploy/docker/compose.yml`](../docker/compose.yml) as a stack with their own
`.env`, as in the Container installation guide.
