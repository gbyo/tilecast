# Demo Mode

Demo Mode runs a disposable Tilecast installation with realistic sample data. Use it for local development, browser tests, screenshots, contributor onboarding, and CI.

Demo Mode runs the real server, the real Studio bundle, the real PostgreSQL schema, the real domain services, and the real API. Only two things are simulated: the installation data and the players.

Demo Mode is not a mock API, a second backend, or a way to evaluate production security. Do not use it for an installation that holds real data.

## Public browser demo

The [public demo](https://tilecast.org/demo/) uses a separate Studio build.
The Server Demo Mode commands below still use PostgreSQL and the real API.

### Build and test

Run `npm ci` at the repository root. Run the following commands from that directory.

| Command                                              | Result                                                                                                    |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `npm run demo:dev --workspace @tilecast/dashboard`   | Build a static copy and serve it at `http://127.0.0.1:4174/demo/`. Run the command again after a change.  |
| `npm run demo:build --workspace @tilecast/dashboard` | Write only the demo to `apps/dashboard/.cache/pages/demo/`.                                               |
| `npm run demo:test --workspace @tilecast/dashboard`  | Check the fixture, API responses, state changes, and playback selection.                                  |
| `npm run docs:build`                                 | Build the site, add the demo, and check links, navigation, redirects, and SEO.                            |
| `npx playwright install chromium firefox webkit`     | Install the test browsers.                                                                                |
| `npm run demo:e2e --workspace @tilecast/dashboard`   | Serve the combined artifact with Python on loopback port 4197. Check the browser and the HTTP access log. |
| `npm run build`                                      | Build ordinary Studio and check that the output excludes the demo worker and backend.                     |

### Refresh the fixture

Install Go, PostgreSQL tools (`initdb` and `pg_ctl`), curl, FFmpeg, and ffprobe.
Run `npm run demo:export --workspace @tilecast/dashboard` as a non-root user.
The exporter starts a temporary PostgreSQL cluster on a private socket.
It starts a new Server on loopback with the Go `ninety-six` scenario.
It reads the authenticated API and removes the temporary installation on exit.

Review the diff of `apps/dashboard/demo/seed.json` before you commit it.
Keep the scenario ID, API version, stable entity references, and relative dates.
Exclude credentials, installation identity, and private settings.
The exporter checks references and image hashes. The build copies the approved
showcase JPEG files, two font families, their licenses, and the credits.
The original files stay in `apps/server/internal/demo/showcase`.

Use the generated OpenAPI types in `apps/dashboard/src/public-demo`.
When a response changes, update its handler and check its schema against
`docs/openapi.yaml` in `backend.test.ts`. Run both demo test commands.
Keep the Server integration tests separate.

### Simulation limits

The demo starts with an Owner session. It supports local media, static Playlists,
Layouts, Clock and Text Widgets, manual records, Display Groups, and simulated screens.
A screen shows Quick Present first, then an active schedule, then its default.
Weekly and one-time schedules use the Studio time zone functions.
Studio renders the visible preview from the latest published content.
The simulation assumes immediate activation. Activity describes simulated changes.
It supplies no hardware measurements or proof of play.

Use an installation for pairing, live streams, remote commands, accounts,
security settings, external integrations, plugin installation, campaigns,
review workflows, and revision history. Unsupported requests return an error.
The demo cannot transcode media. Use PNG, JPEG, WebP, MP4, or WebM files
that the browser can decode. The limits are 32 MiB per file and 96 MiB of uploads.

### Storage and isolation

Use sample data only. The demo shares the website origin.
It stores changes and media in IndexedDB under `tilecast.public-demo.installation`.
A change to the fixture digest or storage format replaces the saved sample.
Increase the format version in `storage.ts` for an incompatible change.
If IndexedDB is unavailable, the demo keeps changes in memory until reload.
If a write exceeds the quota, the previous state stays intact.
After another tab saves changes, reload before you edit.
**Reset demo** restores the sample, removes uploads and demo preferences,
and reloads Studio to discard query data and previews.

Only the dedicated Vite entry starts MSW. It checks the worker scope and build
before it loads Studio. Hash routes keep every document request under `/demo/`.
The pinned worker at `/demo/mockServiceWorker.js` has scope `/demo/`.
The worker handles API requests locally. Its network fallback permits static
files from the build list. There is no Server proxy.
The HTML policy blocks external resources, frames, and form submissions.
There is one exception. A Layout template uses Google Fonts, and a Server copies
them from `https://cdn.jsdelivr.net/fontsource/fonts/`. The demo has no Server.
When you make a Layout from a template, the browser loads its fonts from that
address. The HTML policy and the worker allow only font files from it. The
request has no cookies and no referrer. If the address is not available, the
text uses Inter.
The demo accepts no uploaded HTML or third-party Widget frames.
GitHub Pages sets the HTTP cache and framing headers. The demo checks for a
top-level window and requests worker updates without the HTTP cache.
These controls do not provide a separate security origin.

### Publication

After Astro generates the site and search index, `include-demo.mjs` copies
the staged build to `apps/docs/dist/demo/`. SEO processing skips this directory.
The existing `docs-pages.yml` workflow adds the signed Managed metadata
to the same artifact. Obtain maintainer approval before you merge to
`main` or run a production deployment. Use the website quality workflow
to test a pull request without publication.

## Commands

Run these commands from the repository root. They need Docker.

| Command            | Result                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| `make demo`        | Builds the server image, starts PostgreSQL and the server, and seeds the `kitchen-sink` scenario. |
| `make demo-reset`  | Restores the scenario through the reset API. Set `SCENARIO=basic` to select a different scenario. |
| `make demo-logs`   | Follows the server log.                                                                           |
| `make demo-down`   | Stops the stack and deletes its volumes.                                                          |
| `npm run test:e2e` | Runs the Playwright smoke suite against the running demo. `make e2e` runs the same suite.         |

After `make demo`, open <http://localhost:18080>. Studio opens signed in as the demo Owner. Set `TILECAST_DEMO_PORT` to use a different port.

The stack uses `deploy/docker/compose.demo.yml`. It has its own Compose project, network, and volumes, so it never touches the data of `compose.yml`.

## Scenarios

| Scenario       | Contents                                                                                                                                                                                                                                                                                                                                                               |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kitchen-sink` | The default. Four locations, 13 screens, four groups, four users, eight processed images, a Clock Widget, a website, four tags, five playlists (one is an unpublished draft), two Layouts (one is a draft), three schedules, a draft campaign, two plugins with instances, organization settings, a pending pairing request, and the audit history these actions make. |
| `basic`        | Two locations, four screens, one group, three images, and two playlists. It seeds faster.                                                                                                                                                                                                                                                                              |

The `kitchen-sink` screens show every computed status except revoked, because a revoked screen leaves the fleet list:

| Status   | Screens                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------ |
| online   | Cafeteria East, Cafeteria West, Main Hallway, Front Office, Middle School Cafeteria, Gym Lobby, Staff Lounge |
| recent   | Library                                                                                                      |
| stale    | Board Room, Ticket Booth                                                                                     |
| offline  | Middle School Library, Stadium Concourse                                                                     |
| disabled | Middle School Main Hallway                                                                                   |

The screens report Fire TV, Android TV, and Linux players, different player versions, 1080p and 4K resolutions, and one portrait display. Staff Lounge has no location, no group, and no content.

Every seeded record has a fixed ID. The IDs are in `apps/server/internal/demo/ids.go`, and a reset recreates each record with the same ID. Browser tests use these IDs directly.

The Lobby Clock Widget appears only in the library and in the draft Layout. No released player reports the `environment.time` capability, so Tilecast correctly refuses to assign a clock to a screen.

To add a scenario, write a seed function from the primitives in `builder.go` and register it in `scenarios.go`. Seed with the domain services, not with SQL.

## Authentication

Demo Mode does not turn off authentication. When a request to `/api/v1/auth/status` has no valid session, the server issues an ordinary session for the demo Owner. The session is stored like any other session, has its own CSRF token, and records `demo` as its sign-in method. Role checks, screen scopes, CSRF checks, and audit attribution apply without change.

The status response includes `"demoMode": true`. Studio shows a banner on every page when this value is true.

Sign-out deletes the session. Studio then requests the status again and receives a new demo session.

## Reset

`POST /api/v1/demo/reset` replaces all data with a scenario:

```json
{ "scenario": "kitchen-sink" }
```

The request needs the Owner role and the session CSRF token. The endpoint exists only in Demo Mode. On any other installation, the route is not registered.

A reset removes every session. The response contains the CSRF token of a new session. The response returns after the data is seeded and every simulated player has connected, so a test can continue immediately.

Background workers can hold database locks during a reset. If PostgreSQL cancels the reset transaction because of a deadlock, Demo Mode starts a new transaction. It permits three attempts. Other errors stop the reset. Media cleanup starts only after the transaction succeeds.

`GET /api/v1/demo` returns the scenario name and the state of each simulated player.

## Simulated players

The server seeds each screen through the real pairing sequence: a pairing request, Owner approval, the private poll, and one-time enrollment. The simulator keeps the resulting device credentials in memory only.

Screens in the online state use the player socket. The Library screen uses the fallback HTTP heartbeat, so Studio shows it as recent. The simulator uses the public player API on the server loopback address:

- It reads `/api/v1/system/identity` and stops if the installation ID is different.
- It downloads the manifest again when it receives `manifest.changed`.
- It sends `player.status` heartbeats and answers `server.ping`.
- It claims, acknowledges, and completes queued commands with the result codes of the Android player. A command type that the Android player does not support fails with `command_unsupported`.

The simulator does not download media, render content, or report proof of play. For a preview capture request, it reports `capture_unsupported` through the player upload API. Studio shows a capture error. No image is generated.

Stale, offline, and disabled screens have no simulator. Their last contact is set once at seed time, so they age from that moment. Reset the demo to restore them.

## Seeded state history

The seed writes 30 days of state history in `screen_state_intervals` for each enabled screen. Thus, each Fleet health window (24 hours, 7 days, and 30 days) and the Overview trend lines have data when the demo starts.

The history is mostly `healthy`. Short `offline`, `degraded`, and `safe_mode` intervals occur every one to three days. The screen ID sets the pattern, so a reset makes the same history again. Each row has the metadata `{"source":"demo"}`.

- For a simulated screen, all intervals are closed, and the last interval stops at the seed time. The first live heartbeat opens the next interval.
- For a stale or offline screen, the last interval is an open `healthy` interval. The uptime query stops an open up-state interval at the last heartbeat plus the grace period, and it counts the remaining time as down. A real player that stops reporting gets the same result.
- A disabled screen gets no history, because uptime does not include disabled screens.

The seed does not write playback sessions or incidents. The Last 24 hours figures and proof of play still show only what occurs after the demo starts.

## Browser tests

The suite is in `e2e/`. It uses Playwright against a running Demo Mode stack, and it does not mock API responses.

```sh
npx playwright install chromium
make demo
npm run test:e2e
```

Set `TILECAST_E2E_BASE_URL` to test a different address. Before any test runs, the suite verifies that the server reports `demoMode`, and it stops if the server does not. Each test resets the demo first. Playwright keeps a trace and a screenshot for each failed test in `e2e/test-results`.

The `Studio browser and visual (Demo Mode)` job runs this suite and the Studio screenshot comparisons. On a failure, it keeps the Playwright output and the server logs as an artifact. See [Testing and CI](testing.md) for the visual baseline procedure and the affected-area graph.

## Production safety

Demo Mode starts only when `TILECAST_ENV` is `demo`. `development`, `production`, and all other values keep normal behavior. When Demo Mode starts, the server writes a warning to the log.

The server does not start in Demo Mode when:

- `TILECAST_PUBLIC_URL` is not a loopback address. Set `TILECAST_DEMO_ALLOW_REMOTE=true` only for a shared host that is disposable.
- `TILECAST_MDNS_ENABLED` is true.
- `TILECAST_SMTP_HOST` is set.
- `TILECAST_GITHUB_TOKEN` or `TILECAST_RELEASE_PUBLISH_TOKEN` is set.

The seeder writes a fixed installation ID. A seed or reset refuses to change a database that contains a different installation, so Demo Mode cannot replace a real installation.

The demo Compose file publishes the server on `127.0.0.1` only. Its PostgreSQL service has no published port.

## Configuration

| Variable                       | Default        | Purpose                                                                             |
| ------------------------------ | -------------- | ----------------------------------------------------------------------------------- |
| `TILECAST_DEMO_SCENARIO`       | `kitchen-sink` | Scenario to seed.                                                                   |
| `TILECAST_DEMO_RESET_ON_START` | `true`         | Seeds again at each start. When false, the data stays and the players enroll again. |
| `TILECAST_DEMO_PLAYERS`        | `true`         | Starts the simulated players.                                                       |
| `TILECAST_DEMO_ALLOW_REMOTE`   | `false`        | Permits a public URL that is not a loopback address.                                |

## Presentation showcase

The `ninety-six` scenario is a fictional school district inspired by Ninety Six, South Carolina. It is for product demonstrations, screenshots, and most of the homepage tour. The `kitchen-sink` and `basic` scenarios stay the regression fixtures, and the browser suites name the scenario that they reset.

```sh
TILECAST_DEMO_SCENARIO=ninety-six make demo
make demo-reset SCENARIO=ninety-six
```

The scenario contains:

- Nine Tilecast Edge screens in three locations. Each screen reports the qualified Edge reference profile: x86-64, Debian 13, 1080p, Edge 1.4.0, and the capabilities that `tilecastd` reports. `edge_test.go` compares these values with the Edge sources. Portrait and 4K output are not seeded, because Edge rotation and other resolutions are not qualified.
- Designed signage and photographs from `apps/server/internal/demo/showcase/`. `source/slides.html` holds the designs, `source/render.mjs` renders them, and `source/CREDITS.md` gives the license of each photograph.
- Two Display Groups, seven published playlists, three published Layouts that use library fonts, five schedules and one published campaign in `America/New_York` with dates relative to the seed date, the Countdown Bar plugin, and three more editor accounts.
- Thirty days of state history that is healthy now. Faults are days apart before the last 24 hours. The last 24 hours have fixed faults: a 58-minute network outage on five high school screens, an outage on the two middle school screens, playback errors on the two cafeteria screens, and two outages in the last three hours. Thus, the Fleet health chart and the Overview trend lines show clear dips.

The showcase players have a simulated renderer. Each player selects content with the server playback plan and reports the current item in its status. It records proof of play through the Activity endpoint, and at the first connection it reports the previous 24 hours. It composes preview captures and Watch Live frames (`mjpeg-540p10`) from the manifest media. Each frame has a small "Demo simulation" label. The kitchen-sink players do not render, and they still report `capture_unsupported`.

The replayed 24 hours agree with the state history. During each outage, the player plays nothing, and it ends the open sessions with `player_restart`. At the start of each playback error, the player fails the current item with `renderer_failure`. The player uploads the replayed day before it starts live playback, in the order that a real Player uses for buffered events.

The server records expected playback windows only from live heartbeats. Thus, the seed writes the expected windows for the previous 24 hours from the same playback plan. The Overview compliance, failure, and interruption figures then measure the replayed day immediately after a reset.

### Northward campaign

The `northward` scenario is a fictional outdoor apparel company. The Create chapter of the homepage tour is recorded from it. The scenario contains nine Tilecast Edge screens in three stores, four images from `apps/server/internal/demo/northward/`, a QR Code Widget, and one published Layout with library fonts. The Layout does not have its artwork and its QR Code yet, because the tour records their addition.

`e2e/product-tour/README.md` describes how the homepage tour is recorded from these scenarios.
