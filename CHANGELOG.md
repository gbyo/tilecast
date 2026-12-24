# Changelog

Notable changes in published Tilecast releases and earlier development, newest first, from the first commit on 2026-07-11.

## How to read this file

- Entries link to the pull request or commit that made the change. The earliest development milestones were committed directly to `main`.
- Tilecast ships as one coordinated release from 0.26.0 on: the Server, Tilecast Edge, the Windows Player, and the Android Player share one version, and each GitHub release holds the files and notes for it. Older releases are listed in [Release lines](#release-lines).
- The notes of each GitHub release are generated from the same pull requests. This file groups them by theme and covers the periods that have no coordinated release.
- This history was rebuilt from merged pull requests and release tags. It leaves out dependency bumps and routine test, formatting, and CI repairs unless they changed how Tilecast behaves.

## Release lines

| Line                    | First                        | Latest                       | Notes                                                                                          |
| ----------------------- | ---------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------- |
| Coordinated release     | 0.26.0-beta.3 (2026-10-10)   | 1.7.0 (2026-12-24)           | Server, Edge, Windows, and Android from one commit. Stable is `X.Y.Z`, Beta is `X.Y.Z-beta.N`. |
| Tilecast Edge (Linux)   | 0.1.0-preview.1 (2026-09-26) | 0.2.2-preview.1 (2026-10-10) | Native Linux Player. Joined the coordinated release in 0.26.0.                                 |
| Windows Player          | 0.26.0-beta.3 (2026-10-10)   | Coordinated release          | Native Windows Player. Joined the coordinated release in 0.26.0.                               |
| Android Player          | 0.10.1 (2026-07-14)          | 0.25.0 (2026-08-03)          | Android TV, Google TV, and Fire TV. Joined the coordinated release in 0.26.0.                  |
| Linux Player (Electron) | 0.1.0 (2026-07-21)           | 0.17.0 (2026-08-10)          | The earlier Linux Player. Edge replaces it, and it stays for migration.                        |

Coordinated release dates are the dates the GitHub releases were published (UTC). Earlier development periods group changes by date, with links to the separate Player releases.

## 1.7.0 (2026-12-24)

These changes are relative to [Tilecast 1.6.0](https://github.com/gbyo/tilecast/releases/tag/v1.6.0). See the [comparison](https://github.com/gbyo/tilecast/compare/v1.6.0...v1.7.0) for the complete development history.

### Upgrade notes

- Player releases after 1.6.0 are signed with ML-DSA-65 only. A Player must run 1.6.0 or later to verify them, so update older Players to 1.6 first. See [Player update instructions](https://tilecast.org/administration/player-updates/).
- The retired Electron Linux Player is removed from active source. Its historical releases stay available, and the [Edge migration guide](https://tilecast.org/edge/migrate/) still applies ([#2408](https://github.com/gbyo/tilecast/pull/2408), [#2363](https://github.com/gbyo/tilecast/pull/2363)).
- Published Layouts can look different on an updated Player: text follows its vertical alignment, border and corner radius and scales on a 4K canvas, some automatically fitted text gets larger, and a group that is set to hide while a value is empty now hides ([#2587](https://github.com/gbyo/tilecast/pull/2587), [#2589](https://github.com/gbyo/tilecast/pull/2589), [#2588](https://github.com/gbyo/tilecast/pull/2588)).
- Bar and area charts start at zero unless the author sets a minimum ([#2578](https://github.com/gbyo/tilecast/pull/2578)).
- A Forms response appears on screens only between its **Display from** and **Expires at** dates ([#2564](https://github.com/gbyo/tilecast/pull/2564)).

### Layouts and touch

- **Touch Layouts.** Tap actions link Layouts and playlists, visitor sessions run on Android, Edge, Windows and Browser Player, and a playlist can open a Layout on the first touch ([#2530](https://github.com/gbyo/tilecast/pull/2530), [#2531](https://github.com/gbyo/tilecast/pull/2531), [#2532](https://github.com/gbyo/tilecast/pull/2532), [#2533](https://github.com/gbyo/tilecast/pull/2533), [#2534](https://github.com/gbyo/tilecast/pull/2534), [#2535](https://github.com/gbyo/tilecast/pull/2535), [#2547](https://github.com/gbyo/tilecast/pull/2547)). A page map, a Touch menu starter and the touch state of each screen ([#2549](https://github.com/gbyo/tilecast/pull/2549)). **Activity** > **Visitors** reports sessions without touch positions ([#2548](https://github.com/gbyo/tilecast/pull/2548)).
- **Widgets that visitors use.** Visitors scroll and select in list, menu and directory Widgets, open a details page for the selected record, and search a directory with an on-screen keyboard. Marketplace Widgets can take the same input ([#2551](https://github.com/gbyo/tilecast/pull/2551), [#2552](https://github.com/gbyo/tilecast/pull/2552), [#2553](https://github.com/gbyo/tilecast/pull/2553), [#2554](https://github.com/gbyo/tilecast/pull/2554), [#2555](https://github.com/gbyo/tilecast/pull/2555), [#2556](https://github.com/gbyo/tilecast/pull/2556), [#2577](https://github.com/gbyo/tilecast/pull/2577)).
- **Template library.** 46 designs, 26 also in portrait, and an organization's own templates. A Layout author can add the font families that the templates use ([#2589](https://github.com/gbyo/tilecast/pull/2589), [#2590](https://github.com/gbyo/tilecast/pull/2590)).
- **Canvas tools.** Snapping, editing text in place, cropping, rotation, gradients, shadows, entrance animations, background images, replacing content, copying between Layouts, and version history with previews ([#2587](https://github.com/gbyo/tilecast/pull/2587), [#2589](https://github.com/gbyo/tilecast/pull/2589)).
- **Live data.** Layout text and group visibility can use a value from any Data Source, chosen from its current values ([#2588](https://github.com/gbyo/tilecast/pull/2588)).

### Widgets, plugins and Forms

- **New Widgets.** Calendar, Celebrations, Daily Quote, Departures, Directory, Opening Hours, Wi-Fi and Word Clock, with feed pictures in News, hourly Weather, and font previews and weights in the font library ([#2556](https://github.com/gbyo/tilecast/pull/2556), [#2546](https://github.com/gbyo/tilecast/pull/2546), [#2586](https://github.com/gbyo/tilecast/pull/2586)).
- **Widget design.** Cards, Spotlight, List, Table, Timeline, Chart, Metrics, Progress and Status fit their text to the zone ([#2578](https://github.com/gbyo/tilecast/pull/2578)). Agenda and both menu Widgets have new layouts ([#2577](https://github.com/gbyo/tilecast/pull/2577)).
- **New plugins.** Bell Schedule, Now Serving and Planning Center, and Microsoft 365 calendars in Room Sign ([#2577](https://github.com/gbyo/tilecast/pull/2577)).
- **Forms.** Forms start as drafts from a template and are built in place ([#2559](https://github.com/gbyo/tilecast/pull/2559), [#2561](https://github.com/gbyo/tilecast/pull/2561)). Responses are reviewed beside their list ([#2563](https://github.com/gbyo/tilecast/pull/2563)), managers choose the review steps, submitters and roles ([#2565](https://github.com/gbyo/tilecast/pull/2565), [#2567](https://github.com/gbyo/tilecast/pull/2567)), and choice questions publish their results for Charts ([#2571](https://github.com/gbyo/tilecast/pull/2571)). Approved photos show on screens, and a new View does not change existing Widgets ([#2569](https://github.com/gbyo/tilecast/pull/2569)).

### Browser Player

- **Available by default.** Studio offers the Browser Player without an experimental label, and the public capability matrix compares all four Players ([#2455](https://github.com/gbyo/tilecast/pull/2455), [#2464](https://github.com/gbyo/tilecast/pull/2464), [#2466](https://github.com/gbyo/tilecast/pull/2466), [#2467](https://github.com/gbyo/tilecast/pull/2467)).
- **Playback parity.** Websites and YouTube in sandboxed frames ([#2439](https://github.com/gbyo/tilecast/pull/2439)), Display Group and Span video wall synchronization ([#2437](https://github.com/gbyo/tilecast/pull/2437)), video that keeps playing through overlay revisions and clock changes ([#2433](https://github.com/gbyo/tilecast/pull/2433)), and up to 24 hours of prepared Server decisions for outages, prepared incrementally within the cache budget ([#2436](https://github.com/gbyo/tilecast/pull/2436), [#2453](https://github.com/gbyo/tilecast/pull/2453)). The player page loads in full when it reopens offline ([#2358](https://github.com/gbyo/tilecast/pull/2358)).
- **Operation.** The Browser Host has its own Player socket and progress telemetry ([#2450](https://github.com/gbyo/tilecast/pull/2450)), and runs Resynchronize, Disable and Enable playback, Clear media cache, Run self-test and Restart Player ([#2452](https://github.com/gbyo/tilecast/pull/2452), [#2453](https://github.com/gbyo/tilecast/pull/2453), [#2403](https://github.com/gbyo/tilecast/pull/2403)).
- **Browser Companion.** Previews, snapshots and Watch live of the player tab after local capture consent, with H.264 through WebCodecs or MJPEG ([#2441](https://github.com/gbyo/tilecast/pull/2441), [#2442](https://github.com/gbyo/tilecast/pull/2442)). Capture is bound to frames taken after a protected state ends and to the authority that read them ([#2451](https://github.com/gbyo/tilecast/pull/2451)). The popup guides setup in three steps, keeps capture on while the player is connected, and follows the system light or dark appearance ([#2473](https://github.com/gbyo/tilecast/pull/2473)). Store packaging, icons and listing material are prepared ([#2465](https://github.com/gbyo/tilecast/pull/2465)).

### Extensions

- **External extensions on every Player.** External Plugin surfaces run in the Browser Player ([#2421](https://github.com/gbyo/tilecast/pull/2421)) and are enabled with external Widgets on Windows and Android ([#2453](https://github.com/gbyo/tilecast/pull/2453)). Android built-in Widgets use component presentation schema 3 ([#2412](https://github.com/gbyo/tilecast/pull/2412)).
- **Shared security corpus.** One hostile extension corpus runs in Chromium, WebView2 and the Android WebView, and fixes Browser frame media and navigation containment ([#2414](https://github.com/gbyo/tilecast/pull/2414), [#2422](https://github.com/gbyo/tilecast/pull/2422), [#2395](https://github.com/gbyo/tilecast/pull/2395), [#2385](https://github.com/gbyo/tilecast/pull/2385)). Studio Widget previews receive media as bytes and load no network sources ([#2415](https://github.com/gbyo/tilecast/pull/2415)), and dynamic Widget styles apply under the Runtime CSP ([#2411](https://github.com/gbyo/tilecast/pull/2411)).
- **Plugin-provided content.** Installed packages publish feeds ([#2324](https://github.com/gbyo/tilecast/pull/2324)); operators author, show and assign plugin Widgets ([#2325](https://github.com/gbyo/tilecast/pull/2325)); legacy managed presentations hand their data to feeds, and managed-presentation choices appear only while one exists ([#2315](https://github.com/gbyo/tilecast/pull/2315), [#2330](https://github.com/gbyo/tilecast/pull/2330), [#2339](https://github.com/gbyo/tilecast/pull/2339), [#2289](https://github.com/gbyo/tilecast/pull/2289)).
- **Marketplace.** Package permissions show before install, Fleet Monitor is listed, Development builds can test packages, and review and store scrolling fixes ([#2281](https://github.com/gbyo/tilecast/pull/2281), [#2277](https://github.com/gbyo/tilecast/pull/2277), [#2282](https://github.com/gbyo/tilecast/pull/2282), [#2278](https://github.com/gbyo/tilecast/pull/2278), [#2279](https://github.com/gbyo/tilecast/pull/2279), [#2283](https://github.com/gbyo/tilecast/pull/2283)).

### Players

- **Shared native policy.** One native manifest compatibility check, shared availability and group timing, shared activation requirements with authoritative advertised support, and generated support matrices from packaged profiles ([#2416](https://github.com/gbyo/tilecast/pull/2416), [#2417](https://github.com/gbyo/tilecast/pull/2417), [#2418](https://github.com/gbyo/tilecast/pull/2418), [#2420](https://github.com/gbyo/tilecast/pull/2420), [#2419](https://github.com/gbyo/tilecast/pull/2419), [#2431](https://github.com/gbyo/tilecast/pull/2431), [#2448](https://github.com/gbyo/tilecast/pull/2448), [#2449](https://github.com/gbyo/tilecast/pull/2449)).
- **Android Watch Live.** H.264 through MediaCodec with MJPEG fallback ([#2440](https://github.com/gbyo/tilecast/pull/2440)). A public host name with numeric labels is no longer treated as a private address ([#2341](https://github.com/gbyo/tilecast/pull/2341)).
- **Resilience.** A Player skips a schedule it cannot parse instead of failing the whole resolve ([#2347](https://github.com/gbyo/tilecast/pull/2347)), accepts configuration from a restored Server ([#2393](https://github.com/gbyo/tilecast/pull/2393)), and keeps verified frames intact through reverse proxies ([#2317](https://github.com/gbyo/tilecast/pull/2317)).
- **Edge.** Signed updates repair DRM display ownership on Players migrated from the early 0.2 preview ([#2298](https://github.com/gbyo/tilecast/pull/2298), [#2462](https://github.com/gbyo/tilecast/pull/2462)).
- **Edge Websites.** Renderer reloads back off after repeated Website crashes, and Edge falls back to shared-memory frames ([#2506](https://github.com/gbyo/tilecast/pull/2506)). A preview that does not fit its size limit is shrunk ([#2540](https://github.com/gbyo/tilecast/pull/2540)).
- **Android extensions.** Extension frames cannot navigate to the network, and Plugin frames are delivered on every activation ([#2536](https://github.com/gbyo/tilecast/pull/2536)).
- **Activity outbox.** Native Players stop re-sending reports that the outbox cannot remove ([#2538](https://github.com/gbyo/tilecast/pull/2538)).
- **Release versions.** Native Players share one release-version rule, and leading zeros are refused ([#2294](https://github.com/gbyo/tilecast/pull/2294), [#2404](https://github.com/gbyo/tilecast/pull/2404)).

### Setup, Studio, and operations

- **First-run setup.** Guided setup takes a new Owner from network readiness to verified playback on one explicit screen, in one flow that fetches the Player for a new screen ([#2361](https://github.com/gbyo/tilecast/pull/2361), [#2362](https://github.com/gbyo/tilecast/pull/2362), [#2397](https://github.com/gbyo/tilecast/pull/2397), [#2309](https://github.com/gbyo/tilecast/pull/2309)).
- **Managed.** Automatic Cloudflare Tunnel setup with a temporary API token ([#2386](https://github.com/gbyo/tilecast/pull/2386)), and public Managed installation by maintainer approval ([#2342](https://github.com/gbyo/tilecast/pull/2342)).
- **Player Updates.** Authenticated GitHub access through the official Tilecast Updates OAuth app ([#2296](https://github.com/gbyo/tilecast/pull/2296)), and canaries are chosen only among installable targets ([#2391](https://github.com/gbyo/tilecast/pull/2391)).
- **Studio.** Pages have their own browser tab titles ([#2472](https://github.com/gbyo/tilecast/pull/2472)), and Studio and Browser Player favicons work on light and dark tab bars and refresh after an upgrade ([#2473](https://github.com/gbyo/tilecast/pull/2473), [#2478](https://github.com/gbyo/tilecast/pull/2478)). The Widget Explorer shows real Widget renders ([#2287](https://github.com/gbyo/tilecast/pull/2287)). Fixes for Layout editor multi-select moves, playlist input and durations, media bulk deletes and upload cancellation, plugin route gating, schedule previews, incident notification links, and time zones ([#2356](https://github.com/gbyo/tilecast/pull/2356), [#2355](https://github.com/gbyo/tilecast/pull/2355), [#2401](https://github.com/gbyo/tilecast/pull/2401), [#2357](https://github.com/gbyo/tilecast/pull/2357), [#2354](https://github.com/gbyo/tilecast/pull/2354), [#2405](https://github.com/gbyo/tilecast/pull/2405), [#2402](https://github.com/gbyo/tilecast/pull/2402)).
- **Studio navigation.** Search finds screens, media, playlists, Layouts, schedules and plugins, and lists recent pages. The top bar stays in view, the sidebar can be expanded, compact or hidden, and a page keeps its scroll position when you go back ([#2477](https://github.com/gbyo/tilecast/pull/2477), [#2500](https://github.com/gbyo/tilecast/pull/2500)). Add screen shows an icon for Edge, Android and Windows ([#2299](https://github.com/gbyo/tilecast/pull/2299)).
- **Studio design.** The Media library ([#2568](https://github.com/gbyo/tilecast/pull/2568)), Playlists ([#2570](https://github.com/gbyo/tilecast/pull/2570)), Data Source editor with a Manual Table grid ([#2572](https://github.com/gbyo/tilecast/pull/2572)) and Activity tabs ([#2579](https://github.com/gbyo/tilecast/pull/2579)) are redesigned. Every page has a phone layout ([#2582](https://github.com/gbyo/tilecast/pull/2582)), and list pages follow one pattern ([#2583](https://github.com/gbyo/tilecast/pull/2583)). Settings, dialogs and bulk actions keep their controls in view ([#2475](https://github.com/gbyo/tilecast/pull/2475)).
- **Screens.** End a Quick Present session from the screen's page ([#2491](https://github.com/gbyo/tilecast/pull/2491)), and see scheduled and temporary content in the fleet's Now Playing summary ([#2492](https://github.com/gbyo/tilecast/pull/2492)). Studio can remove the record of a retired plugin ([#2566](https://github.com/gbyo/tilecast/pull/2566)).
- **iOS and iPadOS Studio.** Typed native presentation results, native confirmations and content pickers, one adaptive workflow frame, and ActionMenuButton command menus ([#2331](https://github.com/gbyo/tilecast/pull/2331), [#2332](https://github.com/gbyo/tilecast/pull/2332), [#2333](https://github.com/gbyo/tilecast/pull/2333), [#2334](https://github.com/gbyo/tilecast/pull/2334), [#2335](https://github.com/gbyo/tilecast/pull/2335), [#2336](https://github.com/gbyo/tilecast/pull/2336)). On iPhone, those menus open in a native sheet ([#2502](https://github.com/gbyo/tilecast/pull/2502), [#2503](https://github.com/gbyo/tilecast/pull/2503)).
- **Apple platforms.** Apple Watch app, complications and Player update Live Activities ([#2486](https://github.com/gbyo/tilecast/pull/2486), [#2487](https://github.com/gbyo/tilecast/pull/2487)); server discovery and QR setup ([#2490](https://github.com/gbyo/tilecast/pull/2490)); Handoff, Quick Notes and search ([#2489](https://github.com/gbyo/tilecast/pull/2489), [#2493](https://github.com/gbyo/tilecast/pull/2493)); Find on Page, a screen preview viewer, resumable uploads and drag and drop ([#2494](https://github.com/gbyo/tilecast/pull/2494), [#2495](https://github.com/gbyo/tilecast/pull/2495), [#2496](https://github.com/gbyo/tilecast/pull/2496), [#2497](https://github.com/gbyo/tilecast/pull/2497)); Share to Tilecast ([#2504](https://github.com/gbyo/tilecast/pull/2504)); and server update recommendations ([#2485](https://github.com/gbyo/tilecast/pull/2485)). These need an app version from the App Store.
- **Data Sources and Activity.** BOM CSVs, RFC 822 dates and calendars with one bad event parse ([#2400](https://github.com/gbyo/tilecast/pull/2400)); maximum items apply after date selection ([#2392](https://github.com/gbyo/tilecast/pull/2392)); a deleted location's incidents stay apart in analytics ([#2406](https://github.com/gbyo/tilecast/pull/2406)).

### Security and reliability

- **Authentication.** Finish a password sign-in with a passkey ([#2352](https://github.com/gbyo/tilecast/pull/2352)), concurrent second-factor checks hold ([#2310](https://github.com/gbyo/tilecast/pull/2310)), adding a factor asks for the password ([#2399](https://github.com/gbyo/tilecast/pull/2399)), OAuth codes are spent on failed exchanges and narrow iOS Studio sessions are refused ([#2398](https://github.com/gbyo/tilecast/pull/2398)), and a host command sets a locked-out Owner's password ([#2313](https://github.com/gbyo/tilecast/pull/2313)).
- **Authorization.** Screen access applies to previews, enrollment, incidents, proof of play and reports, and to reading another account's screen access; accounts with wider access cannot be managed; review decisions and revision restores need write scope ([#2387](https://github.com/gbyo/tilecast/pull/2387), [#2388](https://github.com/gbyo/tilecast/pull/2388), [#2353](https://github.com/gbyo/tilecast/pull/2353), [#2390](https://github.com/gbyo/tilecast/pull/2390), [#2389](https://github.com/gbyo/tilecast/pull/2389)).
- **Devices.** Enrollment tokens expire with the pairing window, and the credential is checked again after a Player socket registers ([#2343](https://github.com/gbyo/tilecast/pull/2343), [#2346](https://github.com/gbyo/tilecast/pull/2346)).
- **Server.** Rate limits count each client behind a trusted proxy ([#2311](https://github.com/gbyo/tilecast/pull/2311)); content is locked inside the referencing transaction ([#2348](https://github.com/gbyo/tilecast/pull/2348)); group deletion keeps member schedules ([#2345](https://github.com/gbyo/tilecast/pull/2345)); quick playlist adds no longer collide ([#2350](https://github.com/gbyo/tilecast/pull/2350)); package extraction counts directory entries ([#2344](https://github.com/gbyo/tilecast/pull/2344)); stalled transfers end without cutting long ones ([#2308](https://github.com/gbyo/tilecast/pull/2308)); uploads no longer freeze the Server ([#2297](https://github.com/gbyo/tilecast/pull/2297)); backups keep database and media consistent ([#2349](https://github.com/gbyo/tilecast/pull/2349)); short videos get posters ([#2351](https://github.com/gbyo/tilecast/pull/2351)).
- **Activity retention.** One scheduled worker with indexed sweeps replaces the cleanup that ran for each upload ([#2505](https://github.com/gbyo/tilecast/pull/2505), [#2537](https://github.com/gbyo/tilecast/pull/2537)). A failed playback command no longer changes the Disabled state ([#2539](https://github.com/gbyo/tilecast/pull/2539)).

### Website and documentation

- Public Plugin and Widget directories, free signage calculators, a browser-local Studio demo, a detailed changelog, technical SEO, and simpler navigation ([#2322](https://github.com/gbyo/tilecast/pull/2322), [#2323](https://github.com/gbyo/tilecast/pull/2323), [#2319](https://github.com/gbyo/tilecast/pull/2319), [#2410](https://github.com/gbyo/tilecast/pull/2410), [#2314](https://github.com/gbyo/tilecast/pull/2314), [#2318](https://github.com/gbyo/tilecast/pull/2318), [#2327](https://github.com/gbyo/tilecast/pull/2327), [#2328](https://github.com/gbyo/tilecast/pull/2328), [#2407](https://github.com/gbyo/tilecast/pull/2407)). Repository writing rules and plain-language revisions across news and docs ([#2269](https://github.com/gbyo/tilecast/pull/2269), [#2268](https://github.com/gbyo/tilecast/pull/2268), [#2270](https://github.com/gbyo/tilecast/pull/2270), [#2273](https://github.com/gbyo/tilecast/pull/2273), [#2276](https://github.com/gbyo/tilecast/pull/2276)).

iOS and iPadOS Studio is distributed separately through the App Store, and the macOS Player remains in development.

## 1.6.0 (2026-12-06)

These changes are relative to [Tilecast 1.5.0](https://github.com/gbyo/tilecast/releases/tag/v1.5.0). Tilecast Managed installation is available through the Download Center. See the [comparison](https://github.com/gbyo/tilecast/compare/v1.5.0...v1.6.0) for the complete development history.

### Upgrade notes

- Update existing Players to 1.6 before deploying a later release that requires the new ML-DSA-65 signing key. See [Player update instructions](https://tilecast.org/administration/player-updates/).
- The Legacy Linux Player is retired. Follow the [Edge migration guide](https://tilecast.org/edge/migrate/) for existing installations.

### Server installation and maintenance

- **Tilecast Managed.** A Linux Supervisor manages the local Server and PostgreSQL with an installation identity and a restricted local control interface ([#2115](https://github.com/gbyo/tilecast/pull/2115)). Signed packages and a guided installer ([#2116](https://github.com/gbyo/tilecast/pull/2116)), one-time setup codes and Studio system management ([#2117](https://github.com/gbyo/tilecast/pull/2117)), and network setup with local discovery, HTTPS, optional Cloudflare Tunnel, and rollback of unconfirmed network changes ([#2135](https://github.com/gbyo/tilecast/pull/2135)).
- **Managed updates, backup, and recovery.** Signed release checks, automatic pre-update backups and rollback, separate Supervisor updates, and encrypted off-site backup copies ([#2170](https://github.com/gbyo/tilecast/pull/2170)). The adoption, detach/attach, and disaster-recovery workflows preserve the installation identity and existing Player credentials ([#2174](https://github.com/gbyo/tilecast/pull/2174)).
- **Managed distribution.** OS and architecture qualification, verified release artifacts, and a readiness model keep the public installer separate from the coordinated build ([#2178](https://github.com/gbyo/tilecast/pull/2178), [#2197](https://github.com/gbyo/tilecast/pull/2197)). GitHub-native TUF publication, production ML-DSA-65 trust, and an embedded production root ([#2199](https://github.com/gbyo/tilecast/pull/2199), [#2205](https://github.com/gbyo/tilecast/pull/2205), [#2211](https://github.com/gbyo/tilecast/pull/2211), [#2218](https://github.com/gbyo/tilecast/pull/2218)).
- **System settings.** Managed exposes supported system tuning, upload ceilings, and release-cache retention in Studio, with a transactional restart and rollback ([#2198](https://github.com/gbyo/tilecast/pull/2198)). The existing Docker Compose installation is named Tilecast Container; the website compares installation methods and documents self-hosted app platforms ([#2195](https://github.com/gbyo/tilecast/pull/2195)).
- **Backups.** Downloadable Player release caches are excluded from backups; direct uploads that cannot be downloaded again are retained and recovered correctly ([#1881](https://github.com/gbyo/tilecast/pull/1881), [#2176](https://github.com/gbyo/tilecast/pull/2176)).

### Player setup, updates, and platform changes

- **Phone setup.** Hybrid X-Wing encrypted envelopes replace the classical setup protocol, with no v1 downgrade path ([#2232](https://github.com/gbyo/tilecast/pull/2232), [#2237](https://github.com/gbyo/tilecast/pull/2237)). The deployed relay at `setup.tilecast.org` enables early rollout ([#2240](https://github.com/gbyo/tilecast/pull/2240)). Supported Players show a QR code and an eight-character setup code, with confirmation of the exact Server address for typed-code delivery. Discovery and manual entry remain available ([#2242](https://github.com/gbyo/tilecast/pull/2242)). Phone setup is in early rollout.
- **Player Updates.** The screen-first Overview shows installed and recommended compatible versions, supports selection across the fleet, prepares artifacts during review for Owners, and retains advanced release selection and deployment history ([#2196](https://github.com/gbyo/tilecast/pull/2196)).
- **Edge installation and migration.** A signed Server release cache and HTTPS bootstrap provide an installation preflight and an installation path from Studio ([#2061](https://github.com/gbyo/tilecast/pull/2061), [#2062](https://github.com/gbyo/tilecast/pull/2062), [#2063](https://github.com/gbyo/tilecast/pull/2063), [#2064](https://github.com/gbyo/tilecast/pull/2064)). Fleet differentiates Edge and Legacy, with explicit migration decisions, lifecycle handling, and display-ownership diagnostics ([#2066](https://github.com/gbyo/tilecast/pull/2066), [#2068](https://github.com/gbyo/tilecast/pull/2068), [#2069](https://github.com/gbyo/tilecast/pull/2069), [#2101](https://github.com/gbyo/tilecast/pull/2101)).
- **Edge Wayland.** An experimental desktop-session profile with authenticated compositor handoff, signed units, output preflight and playback evidence, update/rollback lifecycle, and a clean install and migration path ([#2067](https://github.com/gbyo/tilecast/pull/2067), [#2071](https://github.com/gbyo/tilecast/pull/2071), [#2089](https://github.com/gbyo/tilecast/pull/2089), [#2090](https://github.com/gbyo/tilecast/pull/2090), [#2092](https://github.com/gbyo/tilecast/pull/2092), [#2093](https://github.com/gbyo/tilecast/pull/2093), [#2104](https://github.com/gbyo/tilecast/pull/2104), [#2105](https://github.com/gbyo/tilecast/pull/2105), [#2106](https://github.com/gbyo/tilecast/pull/2106)). Dedicated DRM/KMS display mode remains the recommendation; X11 is unsupported.
- **Legacy Linux retirement.** Edge replaces the Electron AppImage for new releases. Historical releases stay available for existing screens and recovery. Studio warns operators, and installations are not automatically migrated ([#2193](https://github.com/gbyo/tilecast/pull/2193), [#2220](https://github.com/gbyo/tilecast/pull/2220)).
- **Windows Watch Live.** A persistent capture and Media Foundation H.264 encoder support hardware and software profiles, with MJPEG fallback. Physical verification on x64 and ARM64 is pending ([#1896](https://github.com/gbyo/tilecast/pull/1896)).

### Studio, content, and operations

- **Guidance and pairing.** A first-run guide, contextual recommendations and compatibility notices, and a more compact guided Add screen flow ([#2065](https://github.com/gbyo/tilecast/pull/2065), [#2208](https://github.com/gbyo/tilecast/pull/2208), [#2219](https://github.com/gbyo/tilecast/pull/2219)).
- **Scheduling.** Start a schedule from a Playlist or published Layout, and target a location; location membership is evaluated as it changes ([#1986](https://github.com/gbyo/tilecast/pull/1986), [#1938](https://github.com/gbyo/tilecast/pull/1938)).
- **Content authoring.** Contextual default-content assignment, a published Layout picker in Playlists, publication readiness, scoped Widget creation, package-content creation gating, and a responsive Layout editor toolbar ([#1989](https://github.com/gbyo/tilecast/pull/1989), [#1992](https://github.com/gbyo/tilecast/pull/1992), [#1991](https://github.com/gbyo/tilecast/pull/1991), [#2056](https://github.com/gbyo/tilecast/pull/2056), [#1839](https://github.com/gbyo/tilecast/pull/1839), [#1994](https://github.com/gbyo/tilecast/pull/1994)). Presentation picker selection and filtering are corrected ([#1987](https://github.com/gbyo/tilecast/pull/1987), [#2166](https://github.com/gbyo/tilecast/pull/2166)).
- **Fleet operations.** Review selected screens before bulk restarts, request bulk previews, and see clearer playback evidence and inspection states ([#1993](https://github.com/gbyo/tilecast/pull/1993), [#1988](https://github.com/gbyo/tilecast/pull/1988), [#1985](https://github.com/gbyo/tilecast/pull/1985)). Manual Data Source snapshot triggering is repaired ([#1971](https://github.com/gbyo/tilecast/pull/1971)).
- **Studio interactions.** Base Nova dialog, menu, selection, accessibility, touch, and layout repairs ([#1997](https://github.com/gbyo/tilecast/pull/1997), [#2131](https://github.com/gbyo/tilecast/pull/2131), [#2133](https://github.com/gbyo/tilecast/pull/2133), [#2134](https://github.com/gbyo/tilecast/pull/2134), [#2136](https://github.com/gbyo/tilecast/pull/2136), [#2172](https://github.com/gbyo/tilecast/pull/2172), [#2173](https://github.com/gbyo/tilecast/pull/2173)). Search column sizing and sign-in background layers are refined ([#2241](https://github.com/gbyo/tilecast/pull/2241), [#2244](https://github.com/gbyo/tilecast/pull/2244)).
- **iOS and iPadOS Studio.** Native workflow presentations and file export, media intake and retry refinements, and the portrait sidebar toggle. A current app build is required for the new host capabilities ([#2167](https://github.com/gbyo/tilecast/pull/2167), [#2179](https://github.com/gbyo/tilecast/pull/2179), [#2200](https://github.com/gbyo/tilecast/pull/2200)).

### Extension platform

- **Plugin Manifest API 3.** The host owns declared settings, instances, routes, validation, and secret handling ([#1951](https://github.com/gbyo/tilecast/pull/1951)). Shared network connections and HTTPS fetches, OAuth 2.0, durable storage and timers, and feeds with overrides and remote images arrive in stages ([#1952](https://github.com/gbyo/tilecast/pull/1952), [#1953](https://github.com/gbyo/tilecast/pull/1953), [#1954](https://github.com/gbyo/tilecast/pull/1954), [#1955](https://github.com/gbyo/tilecast/pull/1955)).
- **Room Sign and Square Menu Board.** Bundled plugins publish Data Sources for read-only Google Calendar room schedules and Square item catalogs, respectively, with matching Widgets, sample data, and configurable connections ([#1960](https://github.com/gbyo/tilecast/pull/1960)).
- **Shared delivery and providers.** The host supplies bounded, durable delivery; core and plugin events; authenticated inbound webhooks; notification channels and other content providers ([#1962](https://github.com/gbyo/tilecast/pull/1962), [#1963](https://github.com/gbyo/tilecast/pull/1963), [#1964](https://github.com/gbyo/tilecast/pull/1964), [#1965](https://github.com/gbyo/tilecast/pull/1965)). Shared content and Activity reads, up to 16 instance kinds, and zero-instance routes complete the stabilization work ([#1982](https://github.com/gbyo/tilecast/pull/1982), [#1983](https://github.com/gbyo/tilecast/pull/1983), [#2223](https://github.com/gbyo/tilecast/pull/2223)).
- **Migration and capabilities.** Countdown Bar, Emergency Alerts, and Forms use Manifest API 3, v1 authoring is retired, and plugin-defined role capabilities and staff pages are supported ([#1951](https://github.com/gbyo/tilecast/pull/1951), [#2221](https://github.com/gbyo/tilecast/pull/2221), [#2222](https://github.com/gbyo/tilecast/pull/2222)). Package capabilities and shared contracts were stabilized ([#2225](https://github.com/gbyo/tilecast/pull/2225), [#2228](https://github.com/gbyo/tilecast/pull/2228), [#2231](https://github.com/gbyo/tilecast/pull/2231)).
- **Independent packages.** Shared key-value operations, manifest version 5 organization settings and fixed-host HTTPS connections, credential injection, reproducible packing, a guest SDK, a starter template with real-host tests and provenance, and API 3 scaffolding for bundled plugins ([#2229](https://github.com/gbyo/tilecast/pull/2229), [#2236](https://github.com/gbyo/tilecast/pull/2236)). Operators can assign a package-managed playlist to a screen or Display Group without editing the package's playlist ([#2239](https://github.com/gbyo/tilecast/pull/2239)); package-job cache invalidation is corrected ([#1967](https://github.com/gbyo/tilecast/pull/1967)). External Player plugin surfaces are still gated on Windows and Android.

### Security, reporting, and reliability

- **Hybrid transport.** Native Player HTTPS/WSS prefers X25519MLKEM768 with compatible endpoints, retaining classical TLS interoperability and explicitly allowed LAN HTTP ([#2212](https://github.com/gbyo/tilecast/pull/2212)). The distribution trust review documents browser and upstream limits ([#2216](https://github.com/gbyo/tilecast/pull/2216)).
- **Player signing bridge.** ML-DSA-65 support for release metadata and Edge inventories, policy-aware import and bootstrap verification, and a separate production key ([#2215](https://github.com/gbyo/tilecast/pull/2215), [#2227](https://github.com/gbyo/tilecast/pull/2227), [#2233](https://github.com/gbyo/tilecast/pull/2233)). Version 1.6.0 remains Ed25519-signed and pins the new key; releases above the bridge require ML-DSA-65. OS package signatures and historical release trust remain separate. Update existing Players to the bridge before deploying newer releases.
- **Mosaic.** ML-DSA-65 report authentication and authenticated rotation, with staged collector-first deployment ([#2213](https://github.com/gbyo/tilecast/pull/2213), [#2214](https://github.com/gbyo/tilecast/pull/2214)). Optional aggregate renderer failure, recovery, and crash observations, attribution at observation time rather than the latest heartbeat, and maintainer release-health comparisons ([#2224](https://github.com/gbyo/tilecast/pull/2224), [#2234](https://github.com/gbyo/tilecast/pull/2234), [#2238](https://github.com/gbyo/tilecast/pull/2238)). New release-attributed Activity counts require policy 3 consent; raw logs, errors, and stack traces are not reported.
- **Player playback and recovery.** Layout video stall recovery, promotion evidence ordering, playback watchdog evidence, renderer readiness deadlines, active/beside-target repair, monotonic rollback deadlines, and configured download concurrency ([#2125](https://github.com/gbyo/tilecast/pull/2125), [#2126](https://github.com/gbyo/tilecast/pull/2126), [#2127](https://github.com/gbyo/tilecast/pull/2127), [#2128](https://github.com/gbyo/tilecast/pull/2128), [#2130](https://github.com/gbyo/tilecast/pull/2130), [#2129](https://github.com/gbyo/tilecast/pull/2129), [#1782](https://github.com/gbyo/tilecast/pull/1782)). Shared secure file opening, Edge AirPlay guard boot order, Android update installation I/O, pairing clock skew, and the final Legacy indefinite-Layout activation fix ([#1940](https://github.com/gbyo/tilecast/pull/1940), [#2189](https://github.com/gbyo/tilecast/pull/2189), [#1810](https://github.com/gbyo/tilecast/pull/1810), [#1820](https://github.com/gbyo/tilecast/pull/1820), [#1902](https://github.com/gbyo/tilecast/pull/1902)).
- **Release and dependency resilience.** Development image aliases can be replaced by published releases, HTTP-context UUID generation works without a secure browser context, dependency security is hardened, Android signing fixtures and dashboard container build memory are repaired ([#1873](https://github.com/gbyo/tilecast/pull/1873), [#1970](https://github.com/gbyo/tilecast/pull/1970), [#2103](https://github.com/gbyo/tilecast/pull/2103), [#2235](https://github.com/gbyo/tilecast/pull/2235), [#2245](https://github.com/gbyo/tilecast/pull/2245)).

### Website and documentation

- The news archive now includes historical releases and editorial project articles with RSS, a platform outlook, improved navigation and article spacing, native Starlight callouts and table typography, and launch preparation for Managed and Container ([#2156](https://github.com/gbyo/tilecast/pull/2156), [#2168](https://github.com/gbyo/tilecast/pull/2168), [#2206](https://github.com/gbyo/tilecast/pull/2206), [#2207](https://github.com/gbyo/tilecast/pull/2207), [#2201](https://github.com/gbyo/tilecast/pull/2201), [#2209](https://github.com/gbyo/tilecast/pull/2209), [#2210](https://github.com/gbyo/tilecast/pull/2210), [#2195](https://github.com/gbyo/tilecast/pull/2195)). Website-only analytics consent and reporting are documented separately from the self-hosted software ([#1394](https://github.com/gbyo/tilecast/pull/1394), [#2171](https://github.com/gbyo/tilecast/pull/2171)). Engineering documentation and repository development guidance were refreshed ([#1388](https://github.com/gbyo/tilecast/pull/1388), [#2175](https://github.com/gbyo/tilecast/pull/2175), [#2177](https://github.com/gbyo/tilecast/pull/2177)).

The macOS Player remains in development, the Browser Player is experimental, and iOS/iPadOS Studio is distributed separately through the App Store.

## 1.5.0 (2026-12-01)

### Studio and content

- Studio adds translations beyond English, Spanish and Russian ([#1966](https://github.com/gbyo/tilecast/pull/1966)).
- The Countdown Widget has a redesigned editor and display, organization fonts and configurable background opacity ([#1944](https://github.com/gbyo/tilecast/pull/1944)).
- Ticker text scale is configurable ([#1878](https://github.com/gbyo/tilecast/pull/1878)).
- A Manual Text List Data Source accepts lists entered directly in Studio ([#1883](https://github.com/gbyo/tilecast/pull/1883)).
- Website URLs can contain supported screen and Data Source variables ([#1893](https://github.com/gbyo/tilecast/pull/1893)).
- Copy actions work over plain HTTP on a local network ([#1969](https://github.com/gbyo/tilecast/pull/1969)).
- Layouts fit correctly on narrow canvases, and transparent Widgets keep their backgrounds in previews ([#1968](https://github.com/gbyo/tilecast/pull/1968), [#2107](https://github.com/gbyo/tilecast/pull/2107)).
- Playlist previews play their Layout items live ([#2111](https://github.com/gbyo/tilecast/pull/2111)).
- Forms wait for image uploads before saving ([#1976](https://github.com/gbyo/tilecast/pull/1976)).
- Studio reloads the installed package interface after an update ([#1973](https://github.com/gbyo/tilecast/pull/1973)).
- Campaigns publish correctly after their schedule type changes ([#1880](https://github.com/gbyo/tilecast/pull/1880)).
- The Mosaic consent dialog was restyled ([#2091](https://github.com/gbyo/tilecast/pull/2091)).
- The sign-in page uses the original glass artwork without a separate card ([#1984](https://github.com/gbyo/tilecast/pull/1984)).

### Players and scheduling

- Takeovers are ranked by priority class instead of simply replacing the current Takeover with the newest one ([#1950](https://github.com/gbyo/tilecast/pull/1950)).
- Watch Live keeps portrait capture bounds and adapts the preview to the screen ([#1882](https://github.com/gbyo/tilecast/pull/1882)).
- Edge updates to WPE WebKit 2.54.3 ([#1947](https://github.com/gbyo/tilecast/pull/1947)).
- Edge is qualified for dedicated signage on the documented Debian 13, Intel i915 and HDMI configuration ([#2060](https://github.com/gbyo/tilecast/pull/2060)).
- Android Website playback retains a bounded viewport height ([#1995](https://github.com/gbyo/tilecast/pull/1995)).
- Android can restart its process without exact-alarm permission and resume ordinary playlists after process restart ([#1975](https://github.com/gbyo/tilecast/pull/1975), [#1978](https://github.com/gbyo/tilecast/pull/1978)).
- Windows retries clearing startup website data after a remote connection recovers and retains update jobs through Server outages ([#1974](https://github.com/gbyo/tilecast/pull/1974), [#1977](https://github.com/gbyo/tilecast/pull/1977)).
- The Legacy Linux Player honors system-installed CA certificates for HTTPS ([#1891](https://github.com/gbyo/tilecast/pull/1891)).
- Native Players recover from cache and activation errors that can stall playback ([#2114](https://github.com/gbyo/tilecast/pull/2114)).
- Media downloads no longer remain stuck at 100 percent when a completed partial file needs to be moved into the cache ([#2109](https://github.com/gbyo/tilecast/pull/2109)).

### Server, extensions and iOS

- Mosaic introduces optional project telemetry and public aggregate statistics ([#2087](https://github.com/gbyo/tilecast/pull/2087)).
- Public SDKs and integration contracts move to Apache-2.0; Tilecast core remains AGPL-3.0 ([#2001](https://github.com/gbyo/tilecast/pull/2001)).
- The guided Container installer is published on tilecast.org with additional installer validation ([#2072](https://github.com/gbyo/tilecast/pull/2072), [#2112](https://github.com/gbyo/tilecast/pull/2112)).
- Studio adapts its navigation and layouts for iPad ([#1981](https://github.com/gbyo/tilecast/pull/1981)).
- The iOS app avoids concurrent credential refreshes during Server switches and reconciles lost upload-finalization responses ([#1979](https://github.com/gbyo/tilecast/pull/1979), [#1980](https://github.com/gbyo/tilecast/pull/1980)).

### Website and documentation

- The site adds News with an RSS feed, a release-aware Download Center, hardware and setup guides, and 75 use-case and software guides ([#2004](https://github.com/gbyo/tilecast/pull/2004), [#2084](https://github.com/gbyo/tilecast/pull/2084), [#2005](https://github.com/gbyo/tilecast/pull/2005), [#2088](https://github.com/gbyo/tilecast/pull/2088)).
- The homepage introduces a recorded Studio tour, including the Overview, with mobile swipe navigation and playback refinements ([#2080](https://github.com/gbyo/tilecast/pull/2080), [#2085](https://github.com/gbyo/tilecast/pull/2085), [#2096](https://github.com/gbyo/tilecast/pull/2096), [#2108](https://github.com/gbyo/tilecast/pull/2108), [#2113](https://github.com/gbyo/tilecast/pull/2113)).
- The site adopts the Signage without strings tagline, a blue-accented theme, product navigation and native Starlight typography ([#2003](https://github.com/gbyo/tilecast/pull/2003), [#2079](https://github.com/gbyo/tilecast/pull/2079), [#2073](https://github.com/gbyo/tilecast/pull/2073), [#2095](https://github.com/gbyo/tilecast/pull/2095)).
- The Setup Advisor has a revised interface and clearer guidance for choosing hardware ([#2075](https://github.com/gbyo/tilecast/pull/2075), [#2077](https://github.com/gbyo/tilecast/pull/2077)).
- The site improves mobile navigation, privacy disclosure, page metadata and search indexing ([#2078](https://github.com/gbyo/tilecast/pull/2078), [#2086](https://github.com/gbyo/tilecast/pull/2086), [#2100](https://github.com/gbyo/tilecast/pull/2100)).

### Additional changes

- Website: let wordmark animation settle without snapping ([#2083](https://github.com/gbyo/tilecast/pull/2083)).
- Website: preserve wordmark proportions and restore cast animation ([#2081](https://github.com/gbyo/tilecast/pull/2081)).
- Restore homepage hero typography and fix gradient edges ([#2082](https://github.com/gbyo/tilecast/pull/2082)).
- Fix homepage header alignment and logo hover jump ([#2076](https://github.com/gbyo/tilecast/pull/2076)).
- Center the docs homepage hero ([#1999](https://github.com/gbyo/tilecast/pull/1999)).

[Compare all changes](https://github.com/gbyo/tilecast/compare/v1.4.0...v1.5.0).

## 1.4.0 (2026-11-18)

### Tilecast Edge

- Fix a black flash between items in a Layout playlist zone ([#1945](https://github.com/gbyo/tilecast/pull/1945)).
- Signed updates install new service units and runtime libraries along with Edge ([#1924](https://github.com/gbyo/tilecast/pull/1924)).

### Development

- A native macOS Player host integrates Player Core. macOS Player remains in development and is not distributed in this release ([#1939](https://github.com/gbyo/tilecast/pull/1939)).

[Compare all changes](https://github.com/gbyo/tilecast/compare/v1.3.1...v1.4.0).

## 1.3.1 (2026-11-16)

### Tilecast Edge

- Add an experimental single-screen AirPlay receiver with a per-screen Beta toggle in Studio ([#1908](https://github.com/gbyo/tilecast/pull/1908), [#1909](https://github.com/gbyo/tilecast/pull/1909), [#1910](https://github.com/gbyo/tilecast/pull/1910), [#1911](https://github.com/gbyo/tilecast/pull/1911), [#1912](https://github.com/gbyo/tilecast/pull/1912), [#1919](https://github.com/gbyo/tilecast/pull/1919)).
- Fix memory handling when passing AirPlay relay datagrams to GStreamer ([#1920](https://github.com/gbyo/tilecast/pull/1920)).
- The networkd helper runs on systems with python3-minimal ([#1921](https://github.com/gbyo/tilecast/pull/1921)).

### Screens and monitoring

- Watch Live supports H.264 negotiation up to 720p at 30 frames per second on compatible Players ([#1913](https://github.com/gbyo/tilecast/pull/1913)).
- Correct the panel geometry used to render Span video walls ([#1914](https://github.com/gbyo/tilecast/pull/1914)).

[Compare all changes](https://github.com/gbyo/tilecast/compare/v1.1.3...v1.3.1).

## 1.1.3 (2026-11-13)

### Highlights

- **Watch Live on Edge** supports H.264 at up to 720p and 15 frames per second with a compatible encoder and a browser that can decode the stream through WebCodecs in a secure context. Watch Live falls back to MJPEG when H.264 is unavailable ([#1895](https://github.com/gbyo/tilecast/pull/1895)).
- **Studio object actions** use more consistent context and overflow menus across content libraries, the Layout editor, the playlist timeline, schedules, and Forms ([#1700](https://github.com/gbyo/tilecast/pull/1700)).

### Players

- **Android** serves cached media byte ranges correctly, refreshes display dimensions after rotation, reuses the playback screen for repeat wake requests, and restores interrupted update staging after restart. Remote web content renders in its own host view ([#1889](https://github.com/gbyo/tilecast/pull/1889), [#1877](https://github.com/gbyo/tilecast/pull/1877), [#1818](https://github.com/gbyo/tilecast/pull/1818), [#1844](https://github.com/gbyo/tilecast/pull/1844)).
- Android preserves Website canvas zoom on high-density displays ([#1892](https://github.com/gbyo/tilecast/pull/1892)).
- **Edge** serializes renderer supervision state writes and requires the activation state to be saved before activating an update ([#1822](https://github.com/gbyo/tilecast/pull/1822), [#1831](https://github.com/gbyo/tilecast/pull/1831)).
- **Shared Player Core** requires readiness from every Layout zone before promotion and counts renderer progress only for the current activation. It preserves phone setup resume requests and the playback-disable flag, resumes pairing when the Server rejects a credential, honors Website first-render timeouts, and recovers from transient command storage failures ([#1737](https://github.com/gbyo/tilecast/pull/1737), [#1817](https://github.com/gbyo/tilecast/pull/1817), [#1794](https://github.com/gbyo/tilecast/pull/1794), [#1812](https://github.com/gbyo/tilecast/pull/1812), [#1815](https://github.com/gbyo/tilecast/pull/1815), [#1825](https://github.com/gbyo/tilecast/pull/1825), [#1830](https://github.com/gbyo/tilecast/pull/1830), [#1826](https://github.com/gbyo/tilecast/pull/1826)).

### Studio, content, and data

- Studio allows YouTube preview frames and reframes the login background so the glass panels fill the screen ([#1876](https://github.com/gbyo/tilecast/pull/1876), [#1872](https://github.com/gbyo/tilecast/pull/1872)).
- Typed Data Source datasets remain unavailable after the cache expires, and Widget backfill rejects previews rendered from an outdated configuration ([#1834](https://github.com/gbyo/tilecast/pull/1834), [#1851](https://github.com/gbyo/tilecast/pull/1851)).
- Player update downloads have a longer timeout for large release assets and report download errors more accurately ([#1890](https://github.com/gbyo/tilecast/pull/1890)).
- CLI login waits for the browser callback response to finish before closing its loopback server ([#1901](https://github.com/gbyo/tilecast/pull/1901)).

The following Legacy Linux Player changes are in the source history: Its active manifest media now stays cached when preparing a candidate manifest fails ([#1806](https://github.com/gbyo/tilecast/pull/1806)). Directly assigned Layouts stay mounted beyond 30 seconds ([#1888](https://github.com/gbyo/tilecast/pull/1888)).

### Additional changes

- Record player release cache failures after timeout ([#1894](https://github.com/gbyo/tilecast/pull/1894)).

[Full changelog](https://github.com/gbyo/tilecast/compare/v1.0.0...v1.1.3)

## 1.0.0 (2026-11-05)

The first Stable release. This section includes changes from 0.27.0-beta.6, which was built from an earlier commit and published on the same day.

### Highlights

- **Resource-scoped access control.** Capabilities, custom roles, and Media content access ([#1675](https://github.com/gbyo/tilecast/pull/1675)), with screen authorization centralized in one explicit policy ([#1713](https://github.com/gbyo/tilecast/pull/1713)).
- **Plugin Model V2.** Contribution-based plugins with versioned Player services ([#1685](https://github.com/gbyo/tilecast/pull/1685)). External plugin surfaces now run on Edge, Windows, and Android ([#1663](https://github.com/gbyo/tilecast/pull/1663), [#1664](https://github.com/gbyo/tilecast/pull/1664), [#1665](https://github.com/gbyo/tilecast/pull/1665), [#1667](https://github.com/gbyo/tilecast/pull/1667), [#1674](https://github.com/gbyo/tilecast/pull/1674), [#1676](https://github.com/gbyo/tilecast/pull/1676), [#1677](https://github.com/gbyo/tilecast/pull/1677), [#1679](https://github.com/gbyo/tilecast/pull/1679), [#1680](https://github.com/gbyo/tilecast/pull/1680), [#1682](https://github.com/gbyo/tilecast/pull/1682)). Countdown Bar moved to Plugin API v2 ([#1686](https://github.com/gbyo/tilecast/pull/1686)) and has a refreshed design ([#1855](https://github.com/gbyo/tilecast/pull/1855)).
- **Studio on official Base Nova.** Studio migrated to Base Nova ([#1695](https://github.com/gbyo/tilecast/pull/1695)) with standard resource context menus ([#1699](https://github.com/gbyo/tilecast/pull/1699), [#1698](https://github.com/gbyo/tilecast/pull/1698)). New weekly playback agenda ([#1856](https://github.com/gbyo/tilecast/pull/1856)), the login background on the sign-in and setup pages ([#1785](https://github.com/gbyo/tilecast/pull/1785)), and no white flash on refresh in dark mode ([#1799](https://github.com/gbyo/tilecast/pull/1799)).
- **Organization font library** for Layout text and Countdown Bar ([#1857](https://github.com/gbyo/tilecast/pull/1857)).
- **Phone setup.** A phone can give a new screen its server address ([#1728](https://github.com/gbyo/tilecast/pull/1728)), and Edge, Windows, and Android show the setup QR code ([#1731](https://github.com/gbyo/tilecast/pull/1731)).
- **Android Player.** Fixed the permanent black screen, live content updates, and zone validation ([#1653](https://github.com/gbyo/tilecast/pull/1653)). Rebuilt setup for unattended signage ([#1711](https://github.com/gbyo/tilecast/pull/1711), [#1715](https://github.com/gbyo/tilecast/pull/1715)) and fixed queued activations ([#1712](https://github.com/gbyo/tilecast/pull/1712), [#1741](https://github.com/gbyo/tilecast/pull/1741)).
- **Mixed Widget playlists in Layout zones**, across the Runtime ([#1655](https://github.com/gbyo/tilecast/pull/1655)), the Server ([#1656](https://github.com/gbyo/tilecast/pull/1656)), and the Studio preview ([#1657](https://github.com/gbyo/tilecast/pull/1657), [#1662](https://github.com/gbyo/tilecast/pull/1662)).
- **Widgets.** Canva slideshow autoplay mode ([#1666](https://github.com/gbyo/tilecast/pull/1666), [#1669](https://github.com/gbyo/tilecast/pull/1669)). Weather temperature and forecast display options ([#1705](https://github.com/gbyo/tilecast/pull/1705)). Typed percent values render as ratios ([#1768](https://github.com/gbyo/tilecast/pull/1768)). Agenda and Weather keep date-only values on their calendar day ([#1744](https://github.com/gbyo/tilecast/pull/1744)). Sandboxed Widgets get the full `WidgetResources` contract ([#1754](https://github.com/gbyo/tilecast/pull/1754)).
- **Playback and content integrity.** Fixes for playback, content deletion, proof of play, media jobs, Span, Campaign windows, and Studio feedback ([#1870](https://github.com/gbyo/tilecast/pull/1870)).
- **Security.** The Player client confirms the installation identity before each credentialed request ([#1722](https://github.com/gbyo/tilecast/pull/1722)). A package update is refused when the observed installation changed ([#1850](https://github.com/gbyo/tilecast/pull/1850)).

### Players

- **Android kiosk and power.** Honors `admin_session_minutes` for maintenance sessions ([#1769](https://github.com/gbyo/tilecast/pull/1769)), the foreground watchdog setting ([#1765](https://github.com/gbyo/tilecast/pull/1765)), launch after boot ([#1746](https://github.com/gbyo/tilecast/pull/1746)), the block overlays setting ([#1833](https://github.com/gbyo/tilecast/pull/1833)), and the Settings access maintenance policy ([#1821](https://github.com/gbyo/tilecast/pull/1821)). Exits lock task when Managed Kiosk is disabled ([#1766](https://github.com/gbyo/tilecast/pull/1766)) and restores system bars when immersive mode is off ([#1763](https://github.com/gbyo/tilecast/pull/1763)). Off-hours power effects apply once configuration loads ([#1756](https://github.com/gbyo/tilecast/pull/1756), [#1753](https://github.com/gbyo/tilecast/pull/1753), [#1840](https://github.com/gbyo/tilecast/pull/1840)), and unperformed Power Assist actions report as failed ([#1854](https://github.com/gbyo/tilecast/pull/1854)). Website `clearOnRestart` applies at startup ([#1819](https://github.com/gbyo/tilecast/pull/1819)).
- **Android capture, updates, and credentials.** Captures that miss a visible video surface are refused ([#1762](https://github.com/gbyo/tilecast/pull/1762)) and capture binds to the eligible window ([#1796](https://github.com/gbyo/tilecast/pull/1796), [#1797](https://github.com/gbyo/tilecast/pull/1797)). Credential clear is durable across the legacy slot ([#1747](https://github.com/gbyo/tilecast/pull/1747)). Scheduled installs recheck deployment cancellation ([#1805](https://github.com/gbyo/tilecast/pull/1805)) and Takeover is rechecked when a pending update is approved ([#1813](https://github.com/gbyo/tilecast/pull/1813)). Plugin surfaces clear on gate and waiting states ([#1808](https://github.com/gbyo/tilecast/pull/1808)).
- **Edge, Windows, and Linux.** Edge and Windows keep the presentation when recovery reactivation fails ([#1779](https://github.com/gbyo/tilecast/pull/1779)). Edge releases the preview slot when a WebKit snapshot times out ([#1761](https://github.com/gbyo/tilecast/pull/1761)), retries the startup website-data clear ([#1811](https://github.com/gbyo/tilecast/pull/1811)) and transient Presentation Network provisioning failures ([#1824](https://github.com/gbyo/tilecast/pull/1824)), rechecks protected state before upload ([#1823](https://github.com/gbyo/tilecast/pull/1823)), refreshes the resume binding after pairing ([#1814](https://github.com/gbyo/tilecast/pull/1814)), and honors deployment cancellation before activating staged updates ([#1835](https://github.com/gbyo/tilecast/pull/1835)). Windows posts activation presentation and plugins atomically ([#1847](https://github.com/gbyo/tilecast/pull/1847)). Linux Player fixes: recovery history ([#1784](https://github.com/gbyo/tilecast/pull/1784)), cache space checks ([#1773](https://github.com/gbyo/tilecast/pull/1773)), H.264 decoder fallback ([#1783](https://github.com/gbyo/tilecast/pull/1783)), maintenance windows over 24 hours ([#1803](https://github.com/gbyo/tilecast/pull/1803)), command intent ([#1804](https://github.com/gbyo/tilecast/pull/1804)), and staged updates after restart ([#1807](https://github.com/gbyo/tilecast/pull/1807)).
- **Player Core and storage.** Retry recovery acts in safe mode ([#1775](https://github.com/gbyo/tilecast/pull/1775)). The configured Automatic delivery threshold is honored ([#1771](https://github.com/gbyo/tilecast/pull/1771)). Reset cancels in-flight pairing work ([#1759](https://github.com/gbyo/tilecast/pull/1759)). Proven items clear when a renderer reconnects ([#1742](https://github.com/gbyo/tilecast/pull/1742)). Activation trial outcomes are durable and follow restored servers ([#1730](https://github.com/gbyo/tilecast/pull/1730)). Plugin-only manifest refresh no longer restarts playback ([#1651](https://github.com/gbyo/tilecast/pull/1651)). Cache fixes: space reserved across concurrent writers ([#1778](https://github.com/gbyo/tilecast/pull/1778)), every eligible object cleared ([#1770](https://github.com/gbyo/tilecast/pull/1770)), and an indivisible eviction pin check ([#1733](https://github.com/gbyo/tilecast/pull/1733)).
- **Browser Player.** Tracks the current item while offline ([#1780](https://github.com/gbyo/tilecast/pull/1780)), keeps one lock per identity record ([#1734](https://github.com/gbyo/tilecast/pull/1734)), recovers the binding when enrollment commits but its response is lost ([#1852](https://github.com/gbyo/tilecast/pull/1852)), and reloads after back-forward cache restore ([#1843](https://github.com/gbyo/tilecast/pull/1843)) and shared service worker activation ([#1841](https://github.com/gbyo/tilecast/pull/1841)).

### Server, content, and data

- **Media.** Reconciles upload offsets after an ambiguous chunk commit ([#1781](https://github.com/gbyo/tilecast/pull/1781)), keeps a private asset's blob after an ambiguous commit ([#1757](https://github.com/gbyo/tilecast/pull/1757)), and stops processing jobs from reviving deleted assets' files ([#1760](https://github.com/gbyo/tilecast/pull/1760)).
- **Playlists.** More reliable item reordering ([#1649](https://github.com/gbyo/tilecast/pull/1649)). Tag-driven playlists are no longer rejected as empty on assignment ([#1681](https://github.com/gbyo/tilecast/pull/1681)). Inspector item edits are serialized and merge stale snapshots ([#1755](https://github.com/gbyo/tilecast/pull/1755)).
- **Data Sources and plugins.** Refresh results are discarded after a configuration change ([#1845](https://github.com/gbyo/tilecast/pull/1845)). Output schemas above the Player dataset field limit are rejected ([#1836](https://github.com/gbyo/tilecast/pull/1836)). Declarative adapters must declare their output kind ([#1829](https://github.com/gbyo/tilecast/pull/1829)) and scaffold `requiresManifestV13` ([#1827](https://github.com/gbyo/tilecast/pull/1827)). Plugin job intervals survive active runs ([#1832](https://github.com/gbyo/tilecast/pull/1832)), and the package catalog rebuild retries after lifecycle failures ([#1828](https://github.com/gbyo/tilecast/pull/1828)).
- **Screens and scheduling.** Display Control schedules serialize with group admission ([#1795](https://github.com/gbyo/tilecast/pull/1795)). Hardware replacement under Display Control schedules is refused on non-Linux screens ([#1743](https://github.com/gbyo/tilecast/pull/1743)). Player configuration advances when a screen's location changes ([#1748](https://github.com/gbyo/tilecast/pull/1748)). Takeover activations serialize for overlapping screens ([#1842](https://github.com/gbyo/tilecast/pull/1842)). Span geometry recalculates when revocation detaches a member ([#1745](https://github.com/gbyo/tilecast/pull/1745)), and each panel shows its newest preparation ([#1740](https://github.com/gbyo/tilecast/pull/1740)). Fleet shows the right now-playing during takeovers ([#1673](https://github.com/gbyo/tilecast/pull/1673)). Studio session isolation, Player reporting, and schedule transitions were fixed ([#1720](https://github.com/gbyo/tilecast/pull/1720)).
- **Activity, notifications, and forms.** Content Health incident types are accepted by the incidents filter ([#1758](https://github.com/gbyo/tilecast/pull/1758)), and incident detail evidence read failures are shown ([#1777](https://github.com/gbyo/tilecast/pull/1777)). Duplicate notification sends are prevented after a batch lease expires ([#1846](https://github.com/gbyo/tilecast/pull/1846)). Forms read transition target eligibility under the transaction ([#1837](https://github.com/gbyo/tilecast/pull/1837)) and revoke abandoned image preview URLs ([#1848](https://github.com/gbyo/tilecast/pull/1848)).

### Studio and iOS

- **Studio.** Partial failures are reported when moving selected screens ([#1849](https://github.com/gbyo/tilecast/pull/1849)). Retrying a failed screen reopens its Player Updates deployment ([#1735](https://github.com/gbyo/tilecast/pull/1735)), and failed screen restores stay retryable after Undo ([#1767](https://github.com/gbyo/tilecast/pull/1767)). Plugin Store shows a failed marketplace refresh ([#1776](https://github.com/gbyo/tilecast/pull/1776)), and adding a custom repository retires the review when the URL changes ([#1749](https://github.com/gbyo/tilecast/pull/1749)). Creation galleries disable plugin providers until install state is known ([#1736](https://github.com/gbyo/tilecast/pull/1736)), and Connect Data offers only bindable Data Sources ([#1750](https://github.com/gbyo/tilecast/pull/1750)). The startup animation plays when active hours begin ([#1787](https://github.com/gbyo/tilecast/pull/1787)), selected weekdays are distinct from hover in Settings ([#1788](https://github.com/gbyo/tilecast/pull/1788)), and Data Source save toasts are localized ([#1732](https://github.com/gbyo/tilecast/pull/1732)). Studio is served correctly at `/assets` ([#1871](https://github.com/gbyo/tilecast/pull/1871)).
- **iOS.** A replacement deep link is delivered after the active one exits ([#1739](https://github.com/gbyo/tilecast/pull/1739)). Credentials and data stores are kept when the server directory is unreadable or fails to save ([#1774](https://github.com/gbyo/tilecast/pull/1774), [#1772](https://github.com/gbyo/tilecast/pull/1772)), and a pending sign-in no longer restores a removed server credential ([#1853](https://github.com/gbyo/tilecast/pull/1853)).

### Additional changes

- Widgets: hold sandboxed updates pending until the element announces ([#1838](https://github.com/gbyo/tilecast/pull/1838)).
- Preserve Browser Companion bridge on registration updates ([#1723](https://github.com/gbyo/tilecast/pull/1723)).
- Add the App Store link and iOS companion documentation to the website ([#1726](https://github.com/gbyo/tilecast/pull/1726)).
- Player Runtime: centre the idle subtitle and hide the raw reason code ([#1721](https://github.com/gbyo/tilecast/pull/1721)).

## 0.27.0-beta.6 (2026-11-05)

This preview was built on October 14 and published on November 5. Its changes are also included in 1.0.0.

### Studio and content

- Add resource-scoped access control, custom roles and Media access by folder and tag ([#1675](https://github.com/gbyo/tilecast/pull/1675)).
- Allow tag-driven playlists to be assigned when published content matches their tags ([#1681](https://github.com/gbyo/tilecast/pull/1681)).
- Rotate Widgets alongside media and other content in Layout playlist zones, including Studio previews ([#1655](https://github.com/gbyo/tilecast/pull/1655), [#1656](https://github.com/gbyo/tilecast/pull/1656), [#1657](https://github.com/gbyo/tilecast/pull/1657), [#1662](https://github.com/gbyo/tilecast/pull/1662)).
- Canva presentations can autoplay as slideshows ([#1666](https://github.com/gbyo/tilecast/pull/1666), [#1669](https://github.com/gbyo/tilecast/pull/1669)).
- Fix playlist item reordering ([#1649](https://github.com/gbyo/tilecast/pull/1649)).

### Players and extensions

- Fix permanent black screens and live content updates on Android ([#1653](https://github.com/gbyo/tilecast/pull/1653)).
- Plugin-only manifest refresh no longer resets playback ([#1651](https://github.com/gbyo/tilecast/pull/1651)).
- Add bounded realtime package jobs and authenticated plugin state and frame delivery ([#1652](https://github.com/gbyo/tilecast/pull/1652), [#1663](https://github.com/gbyo/tilecast/pull/1663), [#1664](https://github.com/gbyo/tilecast/pull/1664)).
- Enable external Plugin surfaces on Edge with isolated WPE frames; add native frame transport for Windows and Android ([#1665](https://github.com/gbyo/tilecast/pull/1665), [#1667](https://github.com/gbyo/tilecast/pull/1667), [#1674](https://github.com/gbyo/tilecast/pull/1674), [#1676](https://github.com/gbyo/tilecast/pull/1676), [#1677](https://github.com/gbyo/tilecast/pull/1677), [#1679](https://github.com/gbyo/tilecast/pull/1679), [#1680](https://github.com/gbyo/tilecast/pull/1680), [#1682](https://github.com/gbyo/tilecast/pull/1682)).

### Additional changes

- Canva test: expect the slideshow default #1669 set ([#1678](https://github.com/gbyo/tilecast/pull/1678)).
- Conformance: allow the known event-scroller Electron/WPE visual difference ([#1654](https://github.com/gbyo/tilecast/pull/1654)).

[Compare all changes](https://github.com/gbyo/tilecast/compare/v0.27.0-beta.3...v0.27.0-beta.6).

## 0.27.0-beta.3 (2026-10-12)

### Playback

- Keep a Mirror screen’s video mounted across synchronized loops instead of restarting its decoder at every boundary ([#1648](https://github.com/gbyo/tilecast/pull/1648)).
- Edge crossfades start from a ready video frame and no longer dip to black ([#1647](https://github.com/gbyo/tilecast/pull/1647)).

[Compare all changes](https://github.com/gbyo/tilecast/compare/v0.27.0-beta.2...v0.27.0-beta.3).

## 0.27.0-beta.2 (2026-10-12)

### Studio and monitoring

- Rework Player Updates around deployment review; expire stale deployments and archive terminal failures ([#1639](https://github.com/gbyo/tilecast/pull/1639), [#1640](https://github.com/gbyo/tilecast/pull/1640), [#1642](https://github.com/gbyo/tilecast/pull/1642)).
- Edge Watch Live negotiates 960 × 540 video at 10 frames per second ([#1645](https://github.com/gbyo/tilecast/pull/1645)).

[Compare all changes](https://github.com/gbyo/tilecast/compare/v0.27.0-beta.1...v0.27.0-beta.2).

## 0.27.0-beta.1 (2026-10-11)

### Studio and monitoring

- Rebuild Player Updates as a deployment console ([#1637](https://github.com/gbyo/tilecast/pull/1637)).
- Edge Live Preview and Watch Live capture the rendered WPE buffer, including hardware-decoded video under overlays ([#1638](https://github.com/gbyo/tilecast/pull/1638)).

[Compare all changes](https://github.com/gbyo/tilecast/compare/v0.26.0-beta.6...v0.27.0-beta.1).

## 0.26.0-beta.6 (2026-10-11)

### Studio and playback

- Add Event Scroller for scrolling event boards ([#1634](https://github.com/gbyo/tilecast/pull/1634)).
- Unsaved Settings actions remain visible above the viewport ([#1629](https://github.com/gbyo/tilecast/pull/1629)).
- Layout playlist zones wait for their media to be ready ([#1631](https://github.com/gbyo/tilecast/pull/1631)).
- Native Player health checks distinguish static content from moving media ([#1632](https://github.com/gbyo/tilecast/pull/1632)).
- Edge reports the renderer’s actual display backend ([#1633](https://github.com/gbyo/tilecast/pull/1633)).

[Compare all changes](https://github.com/gbyo/tilecast/compare/v0.26.0-beta.4...v0.26.0-beta.6).

## 0.26.0-beta.4 (2026-10-11)

### Tilecast Edge

- Migration accepts healthy static policy and idle screens without requiring new playback progress ([#1628](https://github.com/gbyo/tilecast/pull/1628)).

[Compare all changes](https://github.com/gbyo/tilecast/compare/v0.26.0-beta.3...v0.26.0-beta.4).

## 0.26.0-beta.3 (2026-10-10)

The first published coordinated release.

### Release distribution and playback

- Publish Server, Edge, Windows and Android together with versioned signed update files and checksums ([#1618](https://github.com/gbyo/tilecast/pull/1618)).
- Resume release drafts without replacing already-built assets, and repair Windows and Android release builds ([#1622](https://github.com/gbyo/tilecast/pull/1622), [#1623](https://github.com/gbyo/tilecast/pull/1623), [#1626](https://github.com/gbyo/tilecast/pull/1626), [#1627](https://github.com/gbyo/tilecast/pull/1627)).
- Fix recovery escalation outside active hours ([#1619](https://github.com/gbyo/tilecast/pull/1619)).
- Repair Canva links, previews and playback ([#1620](https://github.com/gbyo/tilecast/pull/1620)).

[Compare all changes](https://github.com/gbyo/tilecast/compare/edge-v0.2.2-preview.1...v0.26.0-beta.3).

## 2026-10-06 to 2026-10-10 - Plugin Store, Edge 0.2, and external packages

Published Player releases:

- Edge: [0.2.2-preview.1](https://github.com/gbyo/tilecast/releases/tag/edge-v0.2.2-preview.1), [0.2.1-preview.1](https://github.com/gbyo/tilecast/releases/tag/edge-v0.2.1-preview.1), [0.2.0-preview.2](https://github.com/gbyo/tilecast/releases/tag/edge-v0.2.0-preview.2).

Edge preview releases: 0.2.0-preview.2 (2026-10-07), 0.2.1-preview.1 (2026-10-08), and 0.2.2-preview.1 (2026-10-10).

- **Plugin Store.** A route-backed store workspace with a normalized store API ([#1339](https://github.com/gbyo/tilecast/pull/1339)), an extension package format with an installer and OCI verification ([#1340](https://github.com/gbyo/tilecast/pull/1340)), a GitHub-backed catalog and Explore listings ([#1341](https://github.com/gbyo/tilecast/pull/1341)), GitHub installs and package lifecycle ([#1344](https://github.com/gbyo/tilecast/pull/1344)), the effective catalog and removal blockers ([#1345](https://github.com/gbyo/tilecast/pull/1345)), and Player Widget-bundle delivery ([#1346](https://github.com/gbyo/tilecast/pull/1346)). Explore gained a card grid, a Featured carousel, and Marketplace artwork ([#1361](https://github.com/gbyo/tilecast/pull/1361)), and the detail page became product-style ([#1367](https://github.com/gbyo/tilecast/pull/1367), [#1369](https://github.com/gbyo/tilecast/pull/1369), [#1370](https://github.com/gbyo/tilecast/pull/1370)).
- **External packages.** Sandboxed external Widgets with Studio preview parity ([#1347](https://github.com/gbyo/tilecast/pull/1347)), a Wasm runtime with background jobs and Studio UI ([#1353](https://github.com/gbyo/tilecast/pull/1353)), sandboxed external Widget frames ([#1372](https://github.com/gbyo/tilecast/pull/1372)), a capability-scoped server Wasm Package API ([#1373](https://github.com/gbyo/tilecast/pull/1373)), and a versioned Player Capability model with Browser providers and a Companion foundation ([#1374](https://github.com/gbyo/tilecast/pull/1374)).
- **Browser Player** arrived as a shared Runtime host ([#1343](https://github.com/gbyo/tilecast/pull/1343)).
- **Edge 0.2.** Edge 0.2.0 ([#1357](https://github.com/gbyo/tilecast/pull/1357)), immutable WPE WebKit prebuilds so releases never recompile it ([#1358](https://github.com/gbyo/tilecast/pull/1358)), and a clearer split between Edge and the legacy Linux Player ([#1359](https://github.com/gbyo/tilecast/pull/1359)). Edge 0.2.1 is a dependency-closed release with a real WebKit sandbox and accurate migration diagnostics ([#1360](https://github.com/gbyo/tilecast/pull/1360)).
- **Edge readiness.** Remote diagnostics and recovery visibility ([#1389](https://github.com/gbyo/tilecast/pull/1389)), durable playlist resume ([#1390](https://github.com/gbyo/tilecast/pull/1390)), installation mismatch recovery and `tilecastctl unpair` ([#1391](https://github.com/gbyo/tilecast/pull/1391)), authenticated large-video streaming fallback ([#1392](https://github.com/gbyo/tilecast/pull/1392)), and external widget integration and conformance ([#1395](https://github.com/gbyo/tilecast/pull/1395)). Preview recovery ([#1371](https://github.com/gbyo/tilecast/pull/1371), [#1376](https://github.com/gbyo/tilecast/pull/1376)), safe command retries ([#1377](https://github.com/gbyo/tilecast/pull/1377)), automatic Watch Live stall recovery ([#1378](https://github.com/gbyo/tilecast/pull/1378)), safe rollback across schema-advancing updates ([#1379](https://github.com/gbyo/tilecast/pull/1379)), and renderer recovery defects ([#1380](https://github.com/gbyo/tilecast/pull/1380)) were fixed.
- **A broad correctness sweep** on 2026-10-09 serialized competing writes and closed races: the last active Owner ([#1411](https://github.com/gbyo/tilecast/pull/1411)), asset deletion against new playlist references ([#1567](https://github.com/gbyo/tilecast/pull/1567)), upload cancellation and finalization ([#1573](https://github.com/gbyo/tilecast/pull/1573)), media job leases ([#1587](https://github.com/gbyo/tilecast/pull/1587)), screen assignment and Display Group membership ([#1575](https://github.com/gbyo/tilecast/pull/1575)), backups ([#1564](https://github.com/gbyo/tilecast/pull/1564), [#1579](https://github.com/gbyo/tilecast/pull/1579), [#1580](https://github.com/gbyo/tilecast/pull/1580), [#1581](https://github.com/gbyo/tilecast/pull/1581)), and update deployments against release purge ([#1576](https://github.com/gbyo/tilecast/pull/1576)). Archived screens are refused as command, schedule, and Quick Present targets ([#1415](https://github.com/gbyo/tilecast/pull/1415), [#1565](https://github.com/gbyo/tilecast/pull/1565)). Many error and success messages were localized.
- **Engineering docs.** Agent development guidance ([#1382](https://github.com/gbyo/tilecast/pull/1382)), a refresh of the architecture reference ([#1383](https://github.com/gbyo/tilecast/pull/1383), [#1384](https://github.com/gbyo/tilecast/pull/1384)), and a CI check that keeps documentation tied to the source ([#1386](https://github.com/gbyo/tilecast/pull/1386)).
- **Studio redesigns.** Display Groups became a table index with a tabbed workspace ([#1330](https://github.com/gbyo/tilecast/pull/1330), [#1331](https://github.com/gbyo/tilecast/pull/1331)), the Widgets library and a single unified Widget editor were rebuilt ([#1332](https://github.com/gbyo/tilecast/pull/1332), [#1334](https://github.com/gbyo/tilecast/pull/1334), [#1335](https://github.com/gbyo/tilecast/pull/1335)), Alert Banner became a first-class strip-native Widget ([#1333](https://github.com/gbyo/tilecast/pull/1333)), and the Schedules library and editor were rebuilt, with a server next-run check ([#1336](https://github.com/gbyo/tilecast/pull/1336), [#1338](https://github.com/gbyo/tilecast/pull/1338)).

### Additional changes

- Show translated backup kinds, states, and job labels ([#1605](https://github.com/gbyo/tilecast/pull/1605)).
- Localize the Layout created success toast ([#1601](https://github.com/gbyo/tilecast/pull/1601)).
- Fix media in external Widgets on Edge ([#1616](https://github.com/gbyo/tilecast/pull/1616)).
- Report a failed Forms portal submissions request instead of an empty list ([#1600](https://github.com/gbyo/tilecast/pull/1600)).
- Announce Image Notice captions once to screen readers ([#1597](https://github.com/gbyo/tilecast/pull/1597)).
- Reject impossible dates in date pickers ([#1593](https://github.com/gbyo/tilecast/pull/1593)).
- Use the configured command expiry when queuing commands ([#1590](https://github.com/gbyo/tilecast/pull/1590)).
- Refuse package updates that redefine a Data Source still in use ([#1614](https://github.com/gbyo/tilecast/pull/1614)).
- Preserve Manual Table schema edits when an integration writes rows ([#1613](https://github.com/gbyo/tilecast/pull/1613)).
- Block archive and delete of assets that Tag-driven Playlists supply ([#1589](https://github.com/gbyo/tilecast/pull/1589)).
- Fail HTTP CSV parsing on malformed rows ([#1612](https://github.com/gbyo/tilecast/pull/1612)).
- Localize user editor failure alerts ([#1611](https://github.com/gbyo/tilecast/pull/1611)).
- Remove duplicate ptrString helper from scheduling tests ([#1610](https://github.com/gbyo/tilecast/pull/1610)).
- Do not list every response under Needs review without review states ([#1428](https://github.com/gbyo/tilecast/pull/1428)).
- Show refused record transitions in the Studio language ([#1609](https://github.com/gbyo/tilecast/pull/1609)).
- Name personal access token scopes by their labels in the list ([#1608](https://github.com/gbyo/tilecast/pull/1608)).
- Show translated global role names in the Forms access panel ([#1607](https://github.com/gbyo/tilecast/pull/1607)).
- Name the proof-of-play breakdown by its translated dimension ([#1606](https://github.com/gbyo/tilecast/pull/1606)).
- Treat declining the last-backup confirmation as a cancellation ([#1604](https://github.com/gbyo/tilecast/pull/1604)).
- Localize the activity retention saved toast ([#1603](https://github.com/gbyo/tilecast/pull/1603)).
- Localize the login-background saved and removed toasts ([#1602](https://github.com/gbyo/tilecast/pull/1602)).
- Localize the Layout and Data Source library success toasts ([#1599](https://github.com/gbyo/tilecast/pull/1599)).
- Localize the Quick Present success toast ([#1598](https://github.com/gbyo/tilecast/pull/1598)).
- Keep the query and fragment when the Forms portal sends visitors to sign-in ([#1596](https://github.com/gbyo/tilecast/pull/1596)).
- Stop showing the previous authenticator QR code when the URI changes ([#1595](https://github.com/gbyo/tilecast/pull/1595)).
- Say when recovery codes cannot be copied to the clipboard ([#1594](https://github.com/gbyo/tilecast/pull/1594)).
- Refresh the saved Data Source list after in-place creation ([#1592](https://github.com/gbyo/tilecast/pull/1592)).
- Move manual Data Source cell values when a column key is renamed ([#1591](https://github.com/gbyo/tilecast/pull/1591)).
- Count pending media uploads toward disk-space limits ([#1588](https://github.com/gbyo/tilecast/pull/1588)).
- Retry removal of cancelled upload files ([#1586](https://github.com/gbyo/tilecast/pull/1586)).
- Exclude deleted playlists from asset usage checks ([#1585](https://github.com/gbyo/tilecast/pull/1585)).
- Keep unsaved form data from moving between Forms ([#1584](https://github.com/gbyo/tilecast/pull/1584)).
- Wait for saved Countdown Bar settings before opening the editor ([#1583](https://github.com/gbyo/tilecast/pull/1583)).
- Keep the weather alert monitor Save action disabled until settings load ([#1582](https://github.com/gbyo/tilecast/pull/1582)).
- Disable schedules and stop Quick Presents when a Display Group is deleted ([#1578](https://github.com/gbyo/tilecast/pull/1578)).
- Prevent schedule target changes from racing screen changes ([#1577](https://github.com/gbyo/tilecast/pull/1577)).
- Prevent Layout draft saves from racing Data Source deletion ([#1574](https://github.com/gbyo/tilecast/pull/1574)).
- Keep fixed-time schedules within Campaign dates ([#1572](https://github.com/gbyo/tilecast/pull/1572)).
- Count published Layout items as playable in Content Health ([#1571](https://github.com/gbyo/tilecast/pull/1571)).
- Prevent Campaign saves and publishing from racing each other ([#1570](https://github.com/gbyo/tilecast/pull/1570)).
- Refresh Media details as the selected asset changes ([#1569](https://github.com/gbyo/tilecast/pull/1569)).
- Show Forms creation only to roles the server accepts ([#1568](https://github.com/gbyo/tilecast/pull/1568)).
- Purge expired dashboard sessions and MFA challenges ([#1566](https://github.com/gbyo/tilecast/pull/1566)).
- Keep Widget edits made while the create request is pending ([#1477](https://github.com/gbyo/tilecast/pull/1477)).
- Keep Forms edits made while a save is pending ([#1474](https://github.com/gbyo/tilecast/pull/1474)).
- Release abandoned Browser Player preparation cache pins ([#1430](https://github.com/gbyo/tilecast/pull/1430)).
- Remap Data Source fields inside nested repeating groups ([#1426](https://github.com/gbyo/tilecast/pull/1426)).
- Retry failed playback checkpoint saves ([#1421](https://github.com/gbyo/tilecast/pull/1421)).
- Remove Browser Player wake listeners after a polling timeout ([#1416](https://github.com/gbyo/tilecast/pull/1416)).
- Preserve OAuth approval parameters through login ([#1368](https://github.com/gbyo/tilecast/pull/1368)).
- Fix docs logo hover sizing ([#1366](https://github.com/gbyo/tilecast/pull/1366)).
- Animate docs logo on hover ([#1365](https://github.com/gbyo/tilecast/pull/1365)).

## 2026-09-26 to 2026-10-05 - Edge 1, extensions, iOS, and Player Core

Published Player releases:

- Edge: [0.1.0-preview.1](https://github.com/gbyo/tilecast/releases/tag/edge-v0.1.0-preview.1).

Edge 0.1.0-preview.1 was tagged on 2026-09-26.

- **Tilecast Edge 1.** A native Linux Player in ten milestones: the `tilecastd` foundation with a WPE renderer, SQLite state, and a content-addressed store ([#526](https://github.com/gbyo/tilecast/pull/526)); server presence, manifest reconciliation, and content playback ([#530](https://github.com/gbyo/tilecast/pull/530)); durable commands and player configuration ([#644](https://github.com/gbyo/tilecast/pull/644)); pairing a fresh installation with Avahi discovery ([#645](https://github.com/gbyo/tilecast/pull/645)); resilience qualification, synchronized playback, and presentation parity ([#646](https://github.com/gbyo/tilecast/pull/646)); a production installer and one-way Electron migration with automatic rollback ([#654](https://github.com/gbyo/tilecast/pull/654)); proof of play, telemetry, and live preview ([#667](https://github.com/gbyo/tilecast/pull/667)); hardware parity with CEC and DDC/CI display control ([#669](https://github.com/gbyo/tilecast/pull/669)); and signed atomic updates with provisional activation and automatic rollback ([#681](https://github.com/gbyo/tilecast/pull/681)). Remote web isolation followed ([#699](https://github.com/gbyo/tilecast/pull/699)). The shared Tilecast Player Runtime, hosted by Electron and WPE, landed with it ([#641](https://github.com/gbyo/tilecast/pull/641)).
- **Plugin API v1.** Countdown Bar, Emergency Alerts, and Forms moved out of core into plugins, Brand Bug and Noise Meter were removed, generic Player runtime surfaces were added, and the API was frozen ([#686](https://github.com/gbyo/tilecast/pull/686), [#687](https://github.com/gbyo/tilecast/pull/687), [#690](https://github.com/gbyo/tilecast/pull/690), [#691](https://github.com/gbyo/tilecast/pull/691), [#695](https://github.com/gbyo/tilecast/pull/695), [#700](https://github.com/gbyo/tilecast/pull/700), [#701](https://github.com/gbyo/tilecast/pull/701)).
- **Widgets V2.** A source-aware extension foundation and a Studio authoring shell with live previews ([#706](https://github.com/gbyo/tilecast/pull/706), [#726](https://github.com/gbyo/tilecast/pull/726), [#727](https://github.com/gbyo/tilecast/pull/727)), and a rebuilt Widget catalog: data display, domain displays, feeds, Google products, information Widgets, and essentials ([#729](https://github.com/gbyo/tilecast/pull/729), [#730](https://github.com/gbyo/tilecast/pull/730), [#731](https://github.com/gbyo/tilecast/pull/731), [#732](https://github.com/gbyo/tilecast/pull/732), [#745](https://github.com/gbyo/tilecast/pull/745), [#757](https://github.com/gbyo/tilecast/pull/757), [#767](https://github.com/gbyo/tilecast/pull/767)). Declarative Data Source modules arrived with static plugin Widget composition ([#735](https://github.com/gbyo/tilecast/pull/735), [#737](https://github.com/gbyo/tilecast/pull/737)).
- **Programmable control plane.** An authenticated API foundation, the `tilecast` CLI, plugin automation, and an MCP server ([#708](https://github.com/gbyo/tilecast/pull/708), [#709](https://github.com/gbyo/tilecast/pull/709), [#711](https://github.com/gbyo/tilecast/pull/711)). CLI credentials are stored securely and durably ([#723](https://github.com/gbyo/tilecast/pull/723)).
- **Android on the shared Runtime.** A shared runtime host, playback and remote-web cutover, and manifest components rendered through the shared Player Runtime ([#743](https://github.com/gbyo/tilecast/pull/743), [#746](https://github.com/gbyo/tilecast/pull/746), [#792](https://github.com/gbyo/tilecast/pull/792)). Later, the Android Player Core adapter went to production in three steps ([#1306](https://github.com/gbyo/tilecast/pull/1306), [#1307](https://github.com/gbyo/tilecast/pull/1307), [#1308](https://github.com/gbyo/tilecast/pull/1308)).
- **Player Core extraction.** Ownership was defined first ([#1217](https://github.com/gbyo/tilecast/pull/1217)), the Rust workspace moved to the repository root ([#1218](https://github.com/gbyo/tilecast/pull/1218)), and shared types, durable state, the content store, the server client, native selection, commands, Activity sessions, recovery policy, and server reconciliation moved into shared crates ([#1219](https://github.com/gbyo/tilecast/pull/1219), [#1220](https://github.com/gbyo/tilecast/pull/1220), [#1221](https://github.com/gbyo/tilecast/pull/1221), [#1222](https://github.com/gbyo/tilecast/pull/1222), [#1223](https://github.com/gbyo/tilecast/pull/1223), [#1224](https://github.com/gbyo/tilecast/pull/1224), [#1268](https://github.com/gbyo/tilecast/pull/1268)). Edge became the native composition root ([#1288](https://github.com/gbyo/tilecast/pull/1288)), and a Windows Player and Edge ARM64 builds followed ([#1305](https://github.com/gbyo/tilecast/pull/1305)). The Presentation Model foundation was extracted ([#1196](https://github.com/gbyo/tilecast/pull/1196), [#1198](https://github.com/gbyo/tilecast/pull/1198)).
- **iOS and iPadOS app.** The host foundation with server profiles and isolated WebKit storage ([#881](https://github.com/gbyo/tilecast/pull/881)), a native bridge, Studio navigation, and iPhone tabs and an iPad sidebar ([#897](https://github.com/gbyo/tilecast/pull/897)), native API authentication ([#918](https://github.com/gbyo/tilecast/pull/918)), native presentations ([#932](https://github.com/gbyo/tilecast/pull/932)), platform integrations and native media intake ([#955](https://github.com/gbyo/tilecast/pull/955)), and hybrid pairing with a native QR scanner ([#1225](https://github.com/gbyo/tilecast/pull/1225)).
- **Server and operations.** A Stable release channel with build identity and published-image installs ([#875](https://github.com/gbyo/tilecast/pull/875)), a Studio Overview redesigned as an operational home ([#951](https://github.com/gbyo/tilecast/pull/951)), per-screen map positions and Fleet maps ([#1246](https://github.com/gbyo/tilecast/pull/1246)), the Playback Plan inspection API ([#1206](https://github.com/gbyo/tilecast/pull/1206), [#1207](https://github.com/gbyo/tilecast/pull/1207), [#1208](https://github.com/gbyo/tilecast/pull/1208), [#1211](https://github.com/gbyo/tilecast/pull/1211)), screen scope enforced across screen-backed resources and Activity ([#862](https://github.com/gbyo/tilecast/pull/862), [#1127](https://github.com/gbyo/tilecast/pull/1127)), and a Screen detail redesign around operator workflows ([#1278](https://github.com/gbyo/tilecast/pull/1278), [#1285](https://github.com/gbyo/tilecast/pull/1285)).
- **Studio quality.** A mobile-first pass across Fleet, Settings, schedules, the Layout editor, the Content Picker, and review inboxes ([#915](https://github.com/gbyo/tilecast/pull/915), [#981](https://github.com/gbyo/tilecast/pull/981), [#982](https://github.com/gbyo/tilecast/pull/982), [#983](https://github.com/gbyo/tilecast/pull/983), [#986](https://github.com/gbyo/tilecast/pull/986), [#987](https://github.com/gbyo/tilecast/pull/987), [#989](https://github.com/gbyo/tilecast/pull/989), [#990](https://github.com/gbyo/tilecast/pull/990), [#991](https://github.com/gbyo/tilecast/pull/991), [#992](https://github.com/gbyo/tilecast/pull/992), [#994](https://github.com/gbyo/tilecast/pull/994), [#996](https://github.com/gbyo/tilecast/pull/996), [#997](https://github.com/gbyo/tilecast/pull/997), [#1000](https://github.com/gbyo/tilecast/pull/1000), [#1002](https://github.com/gbyo/tilecast/pull/1002)), a localization sweep of errors, success messages, and number and date formats ([#1036](https://github.com/gbyo/tilecast/pull/1036), [#1037](https://github.com/gbyo/tilecast/pull/1037), [#1062](https://github.com/gbyo/tilecast/pull/1062), [#1063](https://github.com/gbyo/tilecast/pull/1063), [#1065](https://github.com/gbyo/tilecast/pull/1065), [#1069](https://github.com/gbyo/tilecast/pull/1069), [#1071](https://github.com/gbyo/tilecast/pull/1071)), shared unsaved-changes blocking for editors ([#1259](https://github.com/gbyo/tilecast/pull/1259), [#1260](https://github.com/gbyo/tilecast/pull/1260)), and paginated libraries instead of silent caps ([#916](https://github.com/gbyo/tilecast/pull/916), [#1083](https://github.com/gbyo/tilecast/pull/1083), [#1094](https://github.com/gbyo/tilecast/pull/1094)).
- **Brand and docs.** The new Tilecast logo everywhere ([#883](https://github.com/gbyo/tilecast/pull/883)), the animated cast mark ([#1233](https://github.com/gbyo/tilecast/pull/1233)), a privacy page ([#954](https://github.com/gbyo/tilecast/pull/954)), a Setup Advisor with deployment guides ([#1270](https://github.com/gbyo/tilecast/pull/1270)), and navigation reorganized around reader tasks ([#1319](https://github.com/gbyo/tilecast/pull/1319)).
- **Developer workflow.** A one-command local environment and fast validation targets ([#1059](https://github.com/gbyo/tilecast/pull/1059)), sharded and scoped CI ([#1053](https://github.com/gbyo/tilecast/pull/1053), [#1052](https://github.com/gbyo/tilecast/pull/1052), [#1048](https://github.com/gbyo/tilecast/pull/1048), [#1314](https://github.com/gbyo/tilecast/pull/1314)), and isolated integration databases for parallel server tests ([#1050](https://github.com/gbyo/tilecast/pull/1050)).

### Additional changes

- Fix trackpad zooming and panning in Studio maps on macOS ([#1327](https://github.com/gbyo/tilecast/pull/1327)).
- Consolidate Media library controls in a compact toolbar ([#1329](https://github.com/gbyo/tilecast/pull/1329)).
- Give the Media workspace its own title and controls ([#1328](https://github.com/gbyo/tilecast/pull/1328)).
- Keep the map visible when its container resizes ([#1326](https://github.com/gbyo/tilecast/pull/1326)).
- Screens: one compact fleet toolbar, summary row, Filters popover/drawer ([#1325](https://github.com/gbyo/tilecast/pull/1325)).
- Android: adaptive launcher icon and TV banner from official artwork ([#1323](https://github.com/gbyo/tilecast/pull/1323)).
- Fix My Account routing and mobile layout ([#1318](https://github.com/gbyo/tilecast/pull/1318)).
- Size loading placeholders to match the Overview content ([#1322](https://github.com/gbyo/tilecast/pull/1322)).
- Studio: reveal Overview content when it first loads ([#1320](https://github.com/gbyo/tilecast/pull/1320)).
- Show preview freshness on Screens grid cards ([#1304](https://github.com/gbyo/tilecast/pull/1304)).
- Polish overview fleet sparklines ([#1301](https://github.com/gbyo/tilecast/pull/1301)).
- Replace Overview page header with a one-sentence fleet recap ([#1300](https://github.com/gbyo/tilecast/pull/1300)).
- Keep overview sparklines clear of metric text ([#1295](https://github.com/gbyo/tilecast/pull/1295)).
- Honor skip-when-empty for fullscreen components ([#1032](https://github.com/gbyo/tilecast/pull/1032)).
- Ignore obsolete Widget placement overrides ([#1030](https://github.com/gbyo/tilecast/pull/1030)).
- Keep typed fields in structured previews ([#941](https://github.com/gbyo/tilecast/pull/941)).
- Align layout zone playback timing ([#1003](https://github.com/gbyo/tilecast/pull/1003)).
- Keep a created Presentation Network visible after a failed assignment save ([#1284](https://github.com/gbyo/tilecast/pull/1284)).
- Include declared Widget dependencies in the dependency graph and Content Health ([#1213](https://github.com/gbyo/tilecast/pull/1213)).
- Fix responsive Fleet table layout and text overlap ([#1230](https://github.com/gbyo/tilecast/pull/1230)).
- Make screen assignment saves and failures explicit ([#1250](https://github.com/gbyo/tilecast/pull/1250)).
- Fix Countdown Bar weekday selection visibility ([#1249](https://github.com/gbyo/tilecast/pull/1249)).
- Proxy OpenFreeMap resources through Tilecast Server ([#1277](https://github.com/gbyo/tilecast/pull/1277)).
- Keep Studio visible behind mobile drawers ([#1276](https://github.com/gbyo/tilecast/pull/1276)).
- Use a shared map component with recovery after loading failures ([#1274](https://github.com/gbyo/tilecast/pull/1274)).
- Allow map resources through Studio’s content security policy ([#1272](https://github.com/gbyo/tilecast/pull/1272)).
- Fix maps failing to load after an update to MapLibre ([#1271](https://github.com/gbyo/tilecast/pull/1271)).
- Explain server-owned playback selection in Screen Overview ([#1212](https://github.com/gbyo/tilecast/pull/1212)).
- Show retry actions when a list fails to load instead of an empty state ([#1256](https://github.com/gbyo/tilecast/pull/1256)).
- Rebuild Fleet bulk actions with shared controls ([#1255](https://github.com/gbyo/tilecast/pull/1255)).
- Redesign the Screen health tab and scope editor ([#1254](https://github.com/gbyo/tilecast/pull/1254)).
- Show the pulse logo outside active hours on Tilecast Edge ([#1251](https://github.com/gbyo/tilecast/pull/1251)).
- Use the Cast animation in the outside-hours bouncing logo ([#1248](https://github.com/gbyo/tilecast/pull/1248)).
- Fix oversized branding logo on Player fallback screens ([#1247](https://github.com/gbyo/tilecast/pull/1247)).
- Make navigation between iOS tabs more responsive ([#1245](https://github.com/gbyo/tilecast/pull/1245)).
- Refine iOS loading indicators and native interface ([#1241](https://github.com/gbyo/tilecast/pull/1241)).
- Keep the iOS loading animation continuous ([#1240](https://github.com/gbyo/tilecast/pull/1240)).
- Use animated cast mark for iOS loading states ([#1235](https://github.com/gbyo/tilecast/pull/1235)).
- Fix previous-page flash in iOS native navigation ([#1232](https://github.com/gbyo/tilecast/pull/1232)).
- Correct the playback index database check at startup ([#1229](https://github.com/gbyo/tilecast/pull/1229)).
- Prevent the playback cleanup migration from blocking startup ([#1228](https://github.com/gbyo/tilecast/pull/1228)).
- Resolve nested Widget Data Source fields ([#937](https://github.com/gbyo/tilecast/pull/937)).
- Display durations and timestamps consistently across Studio ([#1193](https://github.com/gbyo/tilecast/pull/1193)).
- Allow the Data Source editor to fit narrow screens ([#1093](https://github.com/gbyo/tilecast/pull/1093)).
- Select Website/YouTube fallback images through the Media picker ([#1080](https://github.com/gbyo/tilecast/pull/1080)).
- Refresh Widget readiness after content updates ([#953](https://github.com/gbyo/tilecast/pull/953)).
- Show recorded Playback Plan evidence even if the current configuration changes ([#1205](https://github.com/gbyo/tilecast/pull/1205)).
- Queue confirmation dialogs across native iOS and web Studio ([#1170](https://github.com/gbyo/tilecast/pull/1170)).
- Translate location error messages ([#1136](https://github.com/gbyo/tilecast/pull/1136)).
- Show an error instead of an empty approvals list when loading fails ([#1125](https://github.com/gbyo/tilecast/pull/1125)).
- Reduce Media library toolbar and organizer density ([#1112](https://github.com/gbyo/tilecast/pull/1112)).
- Redesign Activity reports for narrow screens ([#1110](https://github.com/gbyo/tilecast/pull/1110)).
- Show translated Archived Screens load errors ([#1105](https://github.com/gbyo/tilecast/pull/1105)).
- Move user creation behind an explicit action instead of a permanent form ([#1100](https://github.com/gbyo/tilecast/pull/1100)).
- Rebuild the Widgets and Data Sources library toolbars ([#1096](https://github.com/gbyo/tilecast/pull/1096)).
- Keep the V2 Widget live preview visible while editing long configurations ([#1092](https://github.com/gbyo/tilecast/pull/1092)).
- Translate OAuth revocation errors ([#1064](https://github.com/gbyo/tilecast/pull/1064)).
- Translate Forms library load errors ([#1061](https://github.com/gbyo/tilecast/pull/1061)).
- Translate Content Review load errors ([#1060](https://github.com/gbyo/tilecast/pull/1060)).
- Activity: preserve sessions across reconnects ([#1043](https://github.com/gbyo/tilecast/pull/1043)).
- Support media fields from Widget definitions ([#936](https://github.com/gbyo/tilecast/pull/936)).
- Studio: centralize Playlist queries across editor and preview ([#1189](https://github.com/gbyo/tilecast/pull/1189)).
- Unify clipboard actions and translated feedback in Studio ([#1186](https://github.com/gbyo/tilecast/pull/1186)).
- Studio: trap focus in widget gallery ([#1041](https://github.com/gbyo/tilecast/pull/1041)).
- Studio: preserve focus across Connect Data steps ([#1039](https://github.com/gbyo/tilecast/pull/1039)).
- Exclude zero-duration items from Proof of Play ([#1181](https://github.com/gbyo/tilecast/pull/1181)).
- Studio: localize bulk delete success toast ([#1038](https://github.com/gbyo/tilecast/pull/1038)).
- Media: honor preview dates across source adapters ([#946](https://github.com/gbyo/tilecast/pull/946)).
- Load regional settings before saving Widgets ([#956](https://github.com/gbyo/tilecast/pull/956)).
- Generate missing Widget thumbnails ([#957](https://github.com/gbyo/tilecast/pull/957)).
- Preserve Data Source roles in Player content ([#978](https://github.com/gbyo/tilecast/pull/978)).
- Preserve typed datasets in Widget previews ([#979](https://github.com/gbyo/tilecast/pull/979)).
- Use the same Layout playlist-zone timing in previews and playback ([#995](https://github.com/gbyo/tilecast/pull/995)).
- Recover stale playback incidents from healthy player status ([#1132](https://github.com/gbyo/tilecast/pull/1132)).
- Studio: localize submission inbox errors ([#1135](https://github.com/gbyo/tilecast/pull/1135)).
- Select widget media through the paginated Media picker ([#1130](https://github.com/gbyo/tilecast/pull/1130)).
- Show an error instead of an empty form records list when loading fails ([#1124](https://github.com/gbyo/tilecast/pull/1124)).
- Show an error instead of an empty OAuth grants list when loading fails ([#1123](https://github.com/gbyo/tilecast/pull/1123)).
- Show a load-error state when settings fail to load ([#1122](https://github.com/gbyo/tilecast/pull/1122)).
- Use Studio locale for submission inbox dates ([#1121](https://github.com/gbyo/tilecast/pull/1121)).
- Show an error when the plugin catalog cannot load ([#1119](https://github.com/gbyo/tilecast/pull/1119)).
- Use Studio locale for forms approvals dates ([#1118](https://github.com/gbyo/tilecast/pull/1118)).
- Show an error when Forms cannot load ([#1116](https://github.com/gbyo/tilecast/pull/1116)).
- Use Studio locale for content review dates ([#1115](https://github.com/gbyo/tilecast/pull/1115)).
- Translate page error messages ([#1114](https://github.com/gbyo/tilecast/pull/1114)).
- Show unsaved Settings changes in collapsed navigation groups ([#1108](https://github.com/gbyo/tilecast/pull/1108)).
- Show Data Source load errors rather than an empty library ([#1107](https://github.com/gbyo/tilecast/pull/1107)).
- Make Archived Screens more compact on mobile ([#1103](https://github.com/gbyo/tilecast/pull/1103)).
- Rearrange the Overview into two columns ([#1102](https://github.com/gbyo/tilecast/pull/1102)).
- Make Screen detail navigation compact on narrow screens ([#1101](https://github.com/gbyo/tilecast/pull/1101)).
- Localize system operation errors ([#1099](https://github.com/gbyo/tilecast/pull/1099)).
- Split screen-scope management out of the already-long User editor dialog ([#1098](https://github.com/gbyo/tilecast/pull/1098)).
- Organize Display Group details into navigable sections ([#1097](https://github.com/gbyo/tilecast/pull/1097)).
- Fix Layout preview local date ([#1091](https://github.com/gbyo/tilecast/pull/1091)).
- Keep Save reachable in long generic Data Source editors ([#1090](https://github.com/gbyo/tilecast/pull/1090)).
- Keep Player policy save actions visible while scrolling ([#1089](https://github.com/gbyo/tilecast/pull/1089)).
- Give Account Security navigable tabbed sections ([#1087](https://github.com/gbyo/tilecast/pull/1087)).
- Search Data Sources when setting an integration token’s scope ([#1082](https://github.com/gbyo/tilecast/pull/1082)).
- Resolve Screen Content Chain dependencies by ID ([#1079](https://github.com/gbyo/tilecast/pull/1079)).
- Load the Layout Editor Recent shelf from actually recent pools ([#1078](https://github.com/gbyo/tilecast/pull/1078)).
- Keep website/YouTube page-editor save actions reachable ([#1075](https://github.com/gbyo/tilecast/pull/1075)).
- Localize Display Group action feedback ([#1074](https://github.com/gbyo/tilecast/pull/1074)).
- Search for screens and groups when assigning Presentation Networks ([#1073](https://github.com/gbyo/tilecast/pull/1073)).
- Translate Forms output errors ([#1066](https://github.com/gbyo/tilecast/pull/1066)).
- Fix Edge playback and queued reporting errors ([#1045](https://github.com/gbyo/tilecast/pull/1045)).
- Report Widget errors inside Layout zones ([#980](https://github.com/gbyo/tilecast/pull/980)).
- Keep a Widget preview capture alive when the library re-renders ([#1126](https://github.com/gbyo/tilecast/pull/1126)).
- Refine the Overview desktop layout ([#1086](https://github.com/gbyo/tilecast/pull/1086)).
- Use the selected Preview Time when previewing Data Sources ([#942](https://github.com/gbyo/tilecast/pull/942)).
- Studio: retry announcement layout setup ([#879](https://github.com/gbyo/tilecast/pull/879)).
- Keep layout shortcuts out of focused controls ([#896](https://github.com/gbyo/tilecast/pull/896)).
- Recover Activity sequences after Player state loss ([#923](https://github.com/gbyo/tilecast/pull/923)).
- Make CLI and MCP pairing checks match the Server ([#922](https://github.com/gbyo/tilecast/pull/922)).
- Keep failed Studio saves retryable ([#920](https://github.com/gbyo/tilecast/pull/920)).
- Localize Integration Tokens success toasts ([#868](https://github.com/gbyo/tilecast/pull/868)).
- Harden takeover expiry and player command queue limits ([#864](https://github.com/gbyo/tilecast/pull/864)).
- Use the new mark as the favicon in Studio and the docs site ([#998](https://github.com/gbyo/tilecast/pull/998)).
- Refresh Layout thumbnails when their dependencies change ([#930](https://github.com/gbyo/tilecast/pull/930)).
- Fix operations dashboard loading states ([#926](https://github.com/gbyo/tilecast/pull/926)).
- Return errors for incomplete Activity reports ([#921](https://github.com/gbyo/tilecast/pull/921)).
- Recover failed Presentation Network saves without duplicate records ([#919](https://github.com/gbyo/tilecast/pull/919)).
- Fix Fleet health badges on mobile ([#906](https://github.com/gbyo/tilecast/pull/906)).
- Studio: show Playlist library load errors ([#905](https://github.com/gbyo/tilecast/pull/905)).
- Handle Display Group detail load failures ([#902](https://github.com/gbyo/tilecast/pull/902)).
- Set initial keyboard focus in the content picker ([#898](https://github.com/gbyo/tilecast/pull/898)).
- Distinguish missing branding assets from lookup failures ([#895](https://github.com/gbyo/tilecast/pull/895)).
- Report failures when stopping an AirPlay session ([#892](https://github.com/gbyo/tilecast/pull/892)).
- Allow Widget saves even if the thumbnail fails to render ([#882](https://github.com/gbyo/tilecast/pull/882)).
- Restrict bulk changes to authorized users ([#878](https://github.com/gbyo/tilecast/pull/878)).
- Surface Display Group mutation failures ([#876](https://github.com/gbyo/tilecast/pull/876)).
- Show retry state when preferences fail to load ([#874](https://github.com/gbyo/tilecast/pull/874)).
- Use consistent animation for shared Studio controls ([#873](https://github.com/gbyo/tilecast/pull/873)).
- Honor disabled enrollment buttons ([#871](https://github.com/gbyo/tilecast/pull/871)).
- Show Integration Tokens query errors instead of empty states ([#867](https://github.com/gbyo/tilecast/pull/867)).
- Keep Activity events when Player sequence numbers reset ([#866](https://github.com/gbyo/tilecast/pull/866)).
- Localize playlist picker metadata ([#863](https://github.com/gbyo/tilecast/pull/863)).
- Retry failed live stream preview ([#861](https://github.com/gbyo/tilecast/pull/861)).
- Show notification settings query errors ([#860](https://github.com/gbyo/tilecast/pull/860)).
- Start playlist preview timing after content is ready ([#843](https://github.com/gbyo/tilecast/pull/843)).
- Size Studio dialogs to the visible browser viewport ([#842](https://github.com/gbyo/tilecast/pull/842)).
- Keep long Studio dialogs inside the viewport ([#840](https://github.com/gbyo/tilecast/pull/840)).
- Fix shared dialog widths ([#839](https://github.com/gbyo/tilecast/pull/839)).
- Show Widget library load errors ([#835](https://github.com/gbyo/tilecast/pull/835)).
- Keep Data Source creation dialogs usable on small screens ([#834](https://github.com/gbyo/tilecast/pull/834)).
- Native back bar for drill-in pages (screen detail, Layout, and more) ([#945](https://github.com/gbyo/tilecast/pull/945)).
- Native alerts for the media confirmations ([#944](https://github.com/gbyo/tilecast/pull/944)).
- Native iOS alerts, and incident and update deployment sheets ([#938](https://github.com/gbyo/tilecast/pull/938)).
- Port Studio's web sheets onto iOS native presentations ([#935](https://github.com/gbyo/tilecast/pull/935)).
- iOS: use Studio's Geist typeface and Lucide navigation icons ([#904](https://github.com/gbyo/tilecast/pull/904)).
- Redesign OAuth authorization screen ([#894](https://github.com/gbyo/tilecast/pull/894)).
- iOS: use system authentication for Studio sign-in ([#890](https://github.com/gbyo/tilecast/pull/890)).
- iOS: use the Tilecast Icon Composer app icon ([#888](https://github.com/gbyo/tilecast/pull/888)).
- Polish Studio motion ([#870](https://github.com/gbyo/tilecast/pull/870)).
- Layout editor: canvas-first add flow, merged header, and pan/zoom viewport ([#841](https://github.com/gbyo/tilecast/pull/841)).
- Open Layout previews in a separate window ([#829](https://github.com/gbyo/tilecast/pull/829)).
- Make Studio Widget previews match Player rendering ([#777](https://github.com/gbyo/tilecast/pull/777)).
- Studio: harden live and device error states ([#753](https://github.com/gbyo/tilecast/pull/753)).
- Countdown Bar: preserve weekly target seconds ([#809](https://github.com/gbyo/tilecast/pull/809)).
- Studio: port navigation, focus, and accessibility fixes ([#752](https://github.com/gbyo/tilecast/pull/752)).
- Studio: reset content picker selection between openings ([#653](https://github.com/gbyo/tilecast/pull/653)).
- Fix notification count badge positioning ([#808](https://github.com/gbyo/tilecast/pull/808)).
- Fix Forms Outputs crashing when views are unused ([#763](https://github.com/gbyo/tilecast/pull/763)).
- Fix V2 Widget thumbnails and Layout previews ([#766](https://github.com/gbyo/tilecast/pull/766)).
- Add Edge Watch Live support through the live-stream protocol ([#761](https://github.com/gbyo/tilecast/pull/761)).
- Scale Widget previews to the editor viewport ([#764](https://github.com/gbyo/tilecast/pull/764)).
- Smooth home uptime range transitions ([#760](https://github.com/gbyo/tilecast/pull/760)).
- Studio: port remaining stale-PR fixes ([#754](https://github.com/gbyo/tilecast/pull/754)).
- Fix scheduling, device discovery and regional settings on the Server ([#751](https://github.com/gbyo/tilecast/pull/751)).
- Fix Player validation and telemetry errors ([#750](https://github.com/gbyo/tilecast/pull/750)).
- Fix duplicate Fleet page actions ([#744](https://github.com/gbyo/tilecast/pull/744)).
- Fix CLI OAuth login opening the wrong authorization page ([#719](https://github.com/gbyo/tilecast/pull/719)).
- Fix generic plugin operations through the CLI and MCP ([#724](https://github.com/gbyo/tilecast/pull/724)).
- Optimize homepage SEO ([#696](https://github.com/gbyo/tilecast/pull/696)).
- Redesign the Dependency Graph as a Dependency Explorer ([#623](https://github.com/gbyo/tilecast/pull/623)).

## 2026-09-16 to 2026-09-25 - A new Studio foundation, localization, and the docs site

Android Player 0.26.0 to 0.29.2 and Linux Player 0.18.0 were tagged on 2026-09-22 and 2026-09-23. Windows Player 0.18.0 was tagged on 2026-09-22.

- **Studio design system.** A playlist editor rebuilt around a timeline workflow ([#509](https://github.com/gbyo/tilecast/pull/509)). An attempt to adopt shadcn Vega was reverted ([#523](https://github.com/gbyo/tilecast/pull/523)), then the Studio was migrated in phases to the Rhea primitives: content library, Widgets, Data Source editors, presentations, scheduling, plugins, administration, and auth, followed by a purge of legacy UI and dead CSS ([#527](https://github.com/gbyo/tilecast/pull/527), [#531](https://github.com/gbyo/tilecast/pull/531), [#533](https://github.com/gbyo/tilecast/pull/533), [#534](https://github.com/gbyo/tilecast/pull/534), [#535](https://github.com/gbyo/tilecast/pull/535), [#536](https://github.com/gbyo/tilecast/pull/536), [#537](https://github.com/gbyo/tilecast/pull/537), [#538](https://github.com/gbyo/tilecast/pull/538), [#539](https://github.com/gbyo/tilecast/pull/539), [#540](https://github.com/gbyo/tilecast/pull/540), [#544](https://github.com/gbyo/tilecast/pull/544), [#547](https://github.com/gbyo/tilecast/pull/547), [#548](https://github.com/gbyo/tilecast/pull/548), [#549](https://github.com/gbyo/tilecast/pull/549)). The shell then moved to Base Vega ([#551](https://github.com/gbyo/tilecast/pull/551), [#554](https://github.com/gbyo/tilecast/pull/554), [#562](https://github.com/gbyo/tilecast/pull/562), [#572](https://github.com/gbyo/tilecast/pull/572), [#587](https://github.com/gbyo/tilecast/pull/587), [#588](https://github.com/gbyo/tilecast/pull/588), [#591](https://github.com/gbyo/tilecast/pull/591)), and a canonical secondary sidebar was used for Settings ([#610](https://github.com/gbyo/tilecast/pull/610)).
- **Localization.** Studio is localized in English, Spanish, and Russian with react-i18next, one area per pull request ([#553](https://github.com/gbyo/tilecast/pull/553), [#589](https://github.com/gbyo/tilecast/pull/589)). Organization regional formatting applies in Studio and in Player playback ([#592](https://github.com/gbyo/tilecast/pull/592), [#593](https://github.com/gbyo/tilecast/pull/593), [#596](https://github.com/gbyo/tilecast/pull/596), [#624](https://github.com/gbyo/tilecast/pull/624)), and the layout is prepared for right-to-left interfaces ([#628](https://github.com/gbyo/tilecast/pull/628)).
- **Sign-in.** Passkey sign-in no longer collides with conditional WebAuthn ([#595](https://github.com/gbyo/tilecast/pull/595), [#598](https://github.com/gbyo/tilecast/pull/598), [#603](https://github.com/gbyo/tilecast/pull/603)).
- **Docs site.** The Tilecast docs site was built on Astro and Starlight, with a product workflow guide, an Edge guide, troubleshooting, deployment, and platform reference ([#622](https://github.com/gbyo/tilecast/pull/622), [#629](https://github.com/gbyo/tilecast/pull/629), [#630](https://github.com/gbyo/tilecast/pull/630), [#634](https://github.com/gbyo/tilecast/pull/634), [#638](https://github.com/gbyo/tilecast/pull/638), [#670](https://github.com/gbyo/tilecast/pull/670), [#672](https://github.com/gbyo/tilecast/pull/672)).
- **Demo Mode.** A seeded, disposable installation with a player simulator and an end-to-end test foundation ([#664](https://github.com/gbyo/tilecast/pull/664), [#665](https://github.com/gbyo/tilecast/pull/665)).
- Built-in plugins became installable ([#545](https://github.com/gbyo/tilecast/pull/545)), Pair screen opens as a dialog ([#659](https://github.com/gbyo/tilecast/pull/659)), and playlist published status was fixed after publish ([#663](https://github.com/gbyo/tilecast/pull/663)).

### Additional changes

- Website: reduce header logo size ([#679](https://github.com/gbyo/tilecast/pull/679)).
- Use the organization default image duration when adding an image to a playlist ([#543](https://github.com/gbyo/tilecast/pull/543)).
- Localize settings (en, es, ru) ([#571](https://github.com/gbyo/tilecast/pull/571)).
- Localize forms (en, es, ru) ([#569](https://github.com/gbyo/tilecast/pull/569)).
- Localize screens (en, es, ru) ([#570](https://github.com/gbyo/tilecast/pull/570)).
- Localize activity (en, es, ru) ([#568](https://github.com/gbyo/tilecast/pull/568)).
- Localize playlists (en, es, ru) ([#567](https://github.com/gbyo/tilecast/pull/567)).
- Localize plugins (en, es, ru) ([#566](https://github.com/gbyo/tilecast/pull/566)).
- Localize schedules (en, es, ru) ([#565](https://github.com/gbyo/tilecast/pull/565)).
- Localize account (en, es, ru) ([#560](https://github.com/gbyo/tilecast/pull/560)).
- Localize alerts (en, es, ru) ([#564](https://github.com/gbyo/tilecast/pull/564)).
- Localize review (en, es, ru) ([#563](https://github.com/gbyo/tilecast/pull/563)).
- Localize auth (en, es, ru) ([#561](https://github.com/gbyo/tilecast/pull/561)).
- Localize errors (en, es, ru) ([#559](https://github.com/gbyo/tilecast/pull/559)).
- Localize common (en, es, ru) ([#558](https://github.com/gbyo/tilecast/pull/558)).
- Localize navigation (en, es, ru) ([#555](https://github.com/gbyo/tilecast/pull/555)).
- Use the Tilecast wordmark in the Studio sidebar ([#542](https://github.com/gbyo/tilecast/pull/542)).
- Rebuild Studio shell from canonical shadcn Vega output ([#520](https://github.com/gbyo/tilecast/pull/520)).

## 2026-08-01 to 2026-08-17 - Display Groups, AirPlay, and Span

Published Player releases:

- Android: [0.25.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.25.0), [0.24.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.24.0), [0.23.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.23.0), [0.22.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.22.0).
- Legacy Linux: [0.17.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.17.0), [0.16.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.16.0), [0.15.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.15.0), [0.14.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.14.0), [0.13.1](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.13.1), [0.13.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.13.0), [0.12.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.12.0), [0.11.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.11.0), [0.10.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.10.0).

Android Player 0.23.0 to 0.25.0 (2026-08-01 to 2026-08-03) and Linux Player 0.10.0 to 0.17.0 (2026-07-31 to 2026-08-10) were released.

- **Display Groups** with Mirror mode ([#399](https://github.com/gbyo/tilecast/pull/399)), integrated with Quick Present and Display Control ([#410](https://github.com/gbyo/tilecast/pull/410)), plus **Span video walls** with viewport rendering ([#407](https://github.com/gbyo/tilecast/pull/407)).
- **Quick Present** for temporary presentations ([#402](https://github.com/gbyo/tilecast/pull/402)) and provider-based **Display Control** ([#403](https://github.com/gbyo/tilecast/pull/403)).
- **AirPlay Present** for Linux players ([#398](https://github.com/gbyo/tilecast/pull/398)), with Presentation Networks ([#442](https://github.com/gbyo/tilecast/pull/442)), a one-command Linux install from the server ([#409](https://github.com/gbyo/tilecast/pull/409)), and hardening ([#414](https://github.com/gbyo/tilecast/pull/414), [#418](https://github.com/gbyo/tilecast/pull/418), [#421](https://github.com/gbyo/tilecast/pull/421), [#423](https://github.com/gbyo/tilecast/pull/423), [#426](https://github.com/gbyo/tilecast/pull/426)).
- **Screen replacement** with hardware history ([#401](https://github.com/gbyo/tilecast/pull/401)).
- **Draft, Review, and Publish** editorial workflow and Campaigns ([#433](https://github.com/gbyo/tilecast/pull/433)).
- **Account.** Account settings were consolidated into My Account ([#397](https://github.com/gbyo/tilecast/pull/397), [#412](https://github.com/gbyo/tilecast/pull/412)).
- **Reliability.** 21 audited reliability, integrity, and player parity findings were fixed ([#424](https://github.com/gbyo/tilecast/pull/424)), Player updates no longer require playback to finish ([#431](https://github.com/gbyo/tilecast/pull/431)), and updates that finished now report it ([#430](https://github.com/gbyo/tilecast/pull/430)). Player update download progress reports live ([#393](https://github.com/gbyo/tilecast/pull/393), [#394](https://github.com/gbyo/tilecast/pull/394)).
- **Docs.** ASD-STE100 checks were applied across the documentation and the wiki ([#439](https://github.com/gbyo/tilecast/pull/439), [#440](https://github.com/gbyo/tilecast/pull/440)).
- **Plugins and Widgets.** The Noise Meter plugin ([#455](https://github.com/gbyo/tilecast/pull/455)) and an expanded Widget app integration catalog ([#450](https://github.com/gbyo/tilecast/pull/450), [#451](https://github.com/gbyo/tilecast/pull/451)).

### Additional changes

- Correct the Player update repository source ([#456](https://github.com/gbyo/tilecast/pull/456)).
- Keep playlist revision history compact ([#444](https://github.com/gbyo/tilecast/pull/444)).
- Fix campaign creation button ([#445](https://github.com/gbyo/tilecast/pull/445)).
- Fix adding content to folders and collections ([#446](https://github.com/gbyo/tilecast/pull/446)).
- Show full width for superwide content previews ([#447](https://github.com/gbyo/tilecast/pull/447)).
- Fix unquoted flow-mapping scalars splitting on commas in openapi.yaml ([#437](https://github.com/gbyo/tilecast/pull/437)).
- Fix grouped Linux video judder at loop boundaries ([#434](https://github.com/gbyo/tilecast/pull/434)).
- Keep Settings saves working after a setting is retired ([#432](https://github.com/gbyo/tilecast/pull/432)).
- Studio: style the in-panel empty state ([#429](https://github.com/gbyo/tilecast/pull/429)).
- Give Fleet bulk changes a distinct workflow and a back action ([#428](https://github.com/gbyo/tilecast/pull/428)).
- Display screen IP addresses without a network mask ([#425](https://github.com/gbyo/tilecast/pull/425)).
- Studio: compact layout and playlist picker search ([#422](https://github.com/gbyo/tilecast/pull/422)).
- Studio: repair playlist picker previews ([#420](https://github.com/gbyo/tilecast/pull/420)).
- Fix AirPlay styling and Show now content pickers ([#419](https://github.com/gbyo/tilecast/pull/419)).
- Studio: simplify AirPlay action label ([#417](https://github.com/gbyo/tilecast/pull/417)).
- Studio: restore Show now modal behavior ([#416](https://github.com/gbyo/tilecast/pull/416)).
- Serve the pinned UxPlay package through Tilecast ([#415](https://github.com/gbyo/tilecast/pull/415)).
- Studio: style hardware history and Show now ([#413](https://github.com/gbyo/tilecast/pull/413)).
- Studio: stop a flipped popover stretching to the viewport top ([#408](https://github.com/gbyo/tilecast/pull/408)).
- Identify the missing dependency when AirPlay is unavailable ([#406](https://github.com/gbyo/tilecast/pull/406)).
- Record an idle Player’s AirPlay capabilities ([#405](https://github.com/gbyo/tilecast/pull/405)).
- Keep reliability reports within PostgreSQL’s parameter limit ([#404](https://github.com/gbyo/tilecast/pull/404)).
- Recover a broken Legacy Linux AppImage launcher ([#396](https://github.com/gbyo/tilecast/pull/396)).

- Retry failed Player release synchronization ([#460](https://github.com/gbyo/tilecast/pull/460)).

## 2026-07-14 to 2026-07-31 - Studio redesign, Widgets, Activity, and the Linux Player

Published Player releases:

- Android: [0.21.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.21.0), [0.20.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.20.0), [0.19.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.19.0), [0.18.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.18.0), [0.17.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.17.0), [0.16.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.16.0), [0.15.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.15.0), [0.14.11](https://github.com/gbyo/tilecast/releases/tag/player-v0.14.11), [0.14.9](https://github.com/gbyo/tilecast/releases/tag/player-v0.14.9), [0.14.10](https://github.com/gbyo/tilecast/releases/tag/player-v0.14.10), [0.14.8](https://github.com/gbyo/tilecast/releases/tag/player-v0.14.8), [0.14.7](https://github.com/gbyo/tilecast/releases/tag/player-v0.14.7), [0.14.6](https://github.com/gbyo/tilecast/releases/tag/player-v0.14.6), [0.14.5](https://github.com/gbyo/tilecast/releases/tag/player-v0.14.5), [0.14.4](https://github.com/gbyo/tilecast/releases/tag/player-v0.14.4), [0.14.3](https://github.com/gbyo/tilecast/releases/tag/player-v0.14.3), [0.14.2](https://github.com/gbyo/tilecast/releases/tag/player-v0.14.2), [0.14.1](https://github.com/gbyo/tilecast/releases/tag/player-v0.14.1), [0.14.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.14.0), [0.13.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.13.0), [0.12.1](https://github.com/gbyo/tilecast/releases/tag/player-v0.12.1), [0.12.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.12.0), [0.11.4](https://github.com/gbyo/tilecast/releases/tag/player-v0.11.4), [0.11.3](https://github.com/gbyo/tilecast/releases/tag/player-v0.11.3), [0.11.2](https://github.com/gbyo/tilecast/releases/tag/player-v0.11.2), [0.11.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.11.0), [0.10.1](https://github.com/gbyo/tilecast/releases/tag/player-v0.10.1).
- Legacy Linux: [0.9.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.9.0), [0.8.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.8.0), [0.7.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.7.0), [0.6.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.6.0), [0.5.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.5.0), [0.4.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.4.0), [0.3.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.3.0), [0.2.7](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.2.7), [0.2.6](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.2.6), [0.2.5](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.2.5), [0.2.4](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.2.4), [0.2.3](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.2.3), [0.2.2](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.2.2), [0.2.1](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.2.1), [0.1.0](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.1.0), [0.2.0-beta.1](https://github.com/gbyo/tilecast/releases/tag/player-linux-v0.2.0-beta.1).

Android Player 0.11.0 (2026-07-14) through 0.21.0 (2026-07-31) and Linux Player 0.1.0 (2026-07-21) through 0.9.0 (2026-07-31) were released.

- **Tilecast Signal design system and Studio redesign.** A redesigned sign-in, an operations dashboard and operator Overview ([#15](https://github.com/gbyo/tilecast/pull/15), [#16](https://github.com/gbyo/tilecast/pull/16), [#17](https://github.com/gbyo/tilecast/pull/17), [#19](https://github.com/gbyo/tilecast/pull/19)), a standardized design system ([#109](https://github.com/gbyo/tilecast/pull/109)), grouped sidebar navigation ([#110](https://github.com/gbyo/tilecast/pull/110), [#276](https://github.com/gbyo/tilecast/pull/276), [#277](https://github.com/gbyo/tilecast/pull/277)), a refreshed utility header and controls ([#111](https://github.com/gbyo/tilecast/pull/111), [#114](https://github.com/gbyo/tilecast/pull/114)), and universal search with cmdk ([#291](https://github.com/gbyo/tilecast/pull/291), [#292](https://github.com/gbyo/tilecast/pull/292)).
- **Widgets and Data Sources.** Apps were split into Widgets and Data Sources ([#56](https://github.com/gbyo/tilecast/pull/56)), then expanded into a declarative widget runtime and a release-defined catalog ([#72](https://github.com/gbyo/tilecast/pull/72), [#76](https://github.com/gbyo/tilecast/pull/76), [#78](https://github.com/gbyo/tilecast/pull/78), [#79](https://github.com/gbyo/tilecast/pull/79), [#80](https://github.com/gbyo/tilecast/pull/80), [#264](https://github.com/gbyo/tilecast/pull/264)). Data Sources can be created from inside the Widget and Layout editors ([#232](https://github.com/gbyo/tilecast/pull/232)), and detected fields are typed ([#332](https://github.com/gbyo/tilecast/pull/332), [#334](https://github.com/gbyo/tilecast/pull/334)). Native Widgets render with live data in the Layout preview ([#67](https://github.com/gbyo/tilecast/pull/67)).
- **Layouts and playlists.** The Layout builder gained autosave and a content library ([#74](https://github.com/gbyo/tilecast/pull/74), [#75](https://github.com/gbyo/tilecast/pull/75)), Layout items in playlists ([#86](https://github.com/gbyo/tilecast/pull/86)), a visual playlist library ([#280](https://github.com/gbyo/tilecast/pull/280)), optional crossfades ([#173](https://github.com/gbyo/tilecast/pull/173)), and a popup playlist preview ([#223](https://github.com/gbyo/tilecast/pull/223)). Content availability and tag-driven playlists were added ([#256](https://github.com/gbyo/tilecast/pull/256)), plus empty-widget autoskip ([#337](https://github.com/gbyo/tilecast/pull/337)).
- **Content library.** Media organization with folders, collections, and tags ([#165](https://github.com/gbyo/tilecast/pull/165), [#166](https://github.com/gbyo/tilecast/pull/166)), right-click actions ([#258](https://github.com/gbyo/tilecast/pull/258)), and a dependency graph that is walkable both ways and drawn as a node graph ([#233](https://github.com/gbyo/tilecast/pull/233), [#379](https://github.com/gbyo/tilecast/pull/379), [#381](https://github.com/gbyo/tilecast/pull/381)).
- **Activity.** Proof-of-play workflow ([#63](https://github.com/gbyo/tilecast/pull/63)), an Activity page redesigned around measured change ([#299](https://github.com/gbyo/tilecast/pull/299)), reliability reporting ([#303](https://github.com/gbyo/tilecast/pull/303)), accurate reporting ([#321](https://github.com/gbyo/tilecast/pull/321)), and diagnostic player telemetry ([#389](https://github.com/gbyo/tilecast/pull/389)).
- **Screens.** Reusable locations and a redesigned Screens workspace ([#282](https://github.com/gbyo/tilecast/pull/282)), Sync Groups redesigned ([#295](https://github.com/gbyo/tilecast/pull/295)), synchronized playback across groups ([#95](https://github.com/gbyo/tilecast/pull/95)), live previews requested from the Screens grid ([#322](https://github.com/gbyo/tilecast/pull/322)), and ephemeral live player streaming ([#373](https://github.com/gbyo/tilecast/pull/373)).
- **Linux Player.** The Electron-based Linux Player ([#193](https://github.com/gbyo/tilecast/pull/193)) with Studio-managed updates ([#202](https://github.com/gbyo/tilecast/pull/202)), live preview capture ([#203](https://github.com/gbyo/tilecast/pull/203)), synchronized group playback ([#201](https://github.com/gbyo/tilecast/pull/201), [#304](https://github.com/gbyo/tilecast/pull/304), [#306](https://github.com/gbyo/tilecast/pull/306)), kiosk reliability settings ([#326](https://github.com/gbyo/tilecast/pull/326)), and a Studio-installed autostart ([#331](https://github.com/gbyo/tilecast/pull/331)).
- **Forms.** Form Data Sources from the backend foundation through Studio passes for creating and publishing, submissions and approvals, and workflow, views, outputs, and access ([#181](https://github.com/gbyo/tilecast/pull/181), [#182](https://github.com/gbyo/tilecast/pull/182), [#215](https://github.com/gbyo/tilecast/pull/215), [#221](https://github.com/gbyo/tilecast/pull/221)), then moved into Plugins ([#359](https://github.com/gbyo/tilecast/pull/359)).
- **Plugins.** Built-in Countdown Bar with recurring countdowns, urgency stages, and confetti ([#344](https://github.com/gbyo/tilecast/pull/344), [#229](https://github.com/gbyo/tilecast/pull/229), [#390](https://github.com/gbyo/tilecast/pull/390), [#367](https://github.com/gbyo/tilecast/pull/367)), a Brand Bug watermark ([#355](https://github.com/gbyo/tilecast/pull/355)), and Emergency Alerts with built-in live NWS displays ([#314](https://github.com/gbyo/tilecast/pull/314), [#342](https://github.com/gbyo/tilecast/pull/342), [#351](https://github.com/gbyo/tilecast/pull/351), [#362](https://github.com/gbyo/tilecast/pull/362)).
- **Sign-in and users.** Multi-factor authentication and passkeys ([#309](https://github.com/gbyo/tilecast/pull/309), [#310](https://github.com/gbyo/tilecast/pull/310)), multi-user management ([#36](https://github.com/gbyo/tilecast/pull/36)), GitHub OAuth setup guided in Studio ([#52](https://github.com/gbyo/tilecast/pull/52)), and permanent user deletion ([#327](https://github.com/gbyo/tilecast/pull/327)).
- **Operations.** Automated backups with restore tooling and Studio management ([#178](https://github.com/gbyo/tilecast/pull/178), [#179](https://github.com/gbyo/tilecast/pull/179)), expanded notifications with priority tiers ([#180](https://github.com/gbyo/tilecast/pull/180)), and an operational feature set with notifications, content health, bulk changes, integration tokens, and content review ([#370](https://github.com/gbyo/tilecast/pull/370)).
- **Docs.** Documentation and the wiki were rewritten in Simplified Technical English ([#365](https://github.com/gbyo/tilecast/pull/365), [#366](https://github.com/gbyo/tilecast/pull/366)).
- **Players.** Offline self-heal with real liveness ([#83](https://github.com/gbyo/tilecast/pull/83), [#84](https://github.com/gbyo/tilecast/pull/84)), recovery of missed screen control commands ([#87](https://github.com/gbyo/tilecast/pull/87)), Android reliability for unattended operation ([#90](https://github.com/gbyo/tilecast/pull/90)), outside-active-hours display options and a Fire TV that stays awake ([#102](https://github.com/gbyo/tilecast/pull/102), [#103](https://github.com/gbyo/tilecast/pull/103)), and no black flash between playlist items or before websites render ([#169](https://github.com/gbyo/tilecast/pull/169), [#170](https://github.com/gbyo/tilecast/pull/170)).
- **Branding and server images.** Branding settings with image uploads ([#13](https://github.com/gbyo/tilecast/pull/13)), the server image is published ([#7](https://github.com/gbyo/tilecast/pull/7)), and CI and CodeQL are split by application ([#14](https://github.com/gbyo/tilecast/pull/14)).

### Additional changes

- Prevent concurrent Linux self-updates from using the same staging path ([#395](https://github.com/gbyo/tilecast/pull/395)).
- Improve content library archive flow ([#387](https://github.com/gbyo/tilecast/pull/387)).
- Simplify screen management workspace ([#386](https://github.com/gbyo/tilecast/pull/386)).
- Show live player update download progress ([#385](https://github.com/gbyo/tilecast/pull/385)).
- Fix the Player Updates platform reset and history table layout ([#377](https://github.com/gbyo/tilecast/pull/377)).
- Report per-screen status for each Player update deployment ([#376](https://github.com/gbyo/tilecast/pull/376)).
- Use a shared popover for anchored Studio controls ([#363](https://github.com/gbyo/tilecast/pull/363)).
- Require a three-second hold before taking over every screen ([#354](https://github.com/gbyo/tilecast/pull/354)).
- Add a draining background countdown and build the Countdown Bar for Android ([#350](https://github.com/gbyo/tilecast/pull/350)).
- Shrink and restructure the Countdown Bar target picker ([#348](https://github.com/gbyo/tilecast/pull/348)).
- Fix branding asset cards rendering with no border or surface ([#349](https://github.com/gbyo/tilecast/pull/349)).
- Fix Countdown Bar weekday saving and rebuild its editor on Signal ([#347](https://github.com/gbyo/tilecast/pull/347)).
- Fix Countdown Bar timezone round trip and form validation ([#345](https://github.com/gbyo/tilecast/pull/345)).
- Keep empty Widget skipping stable when its option is malformed ([#339](https://github.com/gbyo/tilecast/pull/339)).
- Clarify emergency management playlists ([#336](https://github.com/gbyo/tilecast/pull/336)).
- Preview Widgets at a chosen date and time ([#335](https://github.com/gbyo/tilecast/pull/335)).
- Fix the Data format example layout in the Widget editor ([#333](https://github.com/gbyo/tilecast/pull/333)).
- Match numeric preview formatting and gate temporal selectors ([#328](https://github.com/gbyo/tilecast/pull/328)).
- Guide the first sign-in and lift menus above modal dialogs ([#320](https://github.com/gbyo/tilecast/pull/320)).
- Fix blank Clock, Date, and World Clock Widgets on the Linux Player ([#318](https://github.com/gbyo/tilecast/pull/318)).
- Make custom Widget scale and content margins actually work ([#316](https://github.com/gbyo/tilecast/pull/316)).
- Lay out the Widget gallery like a video gallery ([#317](https://github.com/gbyo/tilecast/pull/317)).
- Remove duplicate Locations headings, add Settings icons and create Widgets inline ([#313](https://github.com/gbyo/tilecast/pull/313)).
- Quiet the Screens filter chip row ([#312](https://github.com/gbyo/tilecast/pull/312)).
- Drop portal-injected Activity tab from screen activity panel ([#300](https://github.com/gbyo/tilecast/pull/300)).
- Layout editor right-click actions, real content pickers, and a tag icon for tag-driven playlists ([#298](https://github.com/gbyo/tilecast/pull/298)).
- Show Activity tab on player detail page ([#297](https://github.com/gbyo/tilecast/pull/297)).
- Remove black edge from generated layout previews ([#296](https://github.com/gbyo/tilecast/pull/296)).
- Focus universal search input on open ([#294](https://github.com/gbyo/tilecast/pull/294)).
- Prevent topbar search and notification overlap ([#293](https://github.com/gbyo/tilecast/pull/293)).
- Fix Screens controls and Media detail drawer ([#290](https://github.com/gbyo/tilecast/pull/290)).
- Align playlist and layout libraries with design tokens ([#289](https://github.com/gbyo/tilecast/pull/289)).
- Fix mobile screen tabs and card focus ring ([#288](https://github.com/gbyo/tilecast/pull/288)).
- Align Screens with the Studio design system ([#287](https://github.com/gbyo/tilecast/pull/287)).
- Fix layout publish state and compact navigation ([#286](https://github.com/gbyo/tilecast/pull/286)).
- Archive revoked screens and detach their live configuration ([#284](https://github.com/gbyo/tilecast/pull/284)).
- Fix Screens page alignment, spacing, and hierarchy ([#285](https://github.com/gbyo/tilecast/pull/285)).
- Redesign the layouts library ([#283](https://github.com/gbyo/tilecast/pull/283)).
- Animate sidebar navigation transitions ([#278](https://github.com/gbyo/tilecast/pull/278)).
- Rebuild the Player updates settings page ([#275](https://github.com/gbyo/tilecast/pull/275)).
- Show preview capture age ([#274](https://github.com/gbyo/tilecast/pull/274)).
- Fix Linux Player Studio self-updates ([#273](https://github.com/gbyo/tilecast/pull/273)).
- Fix Linux live screen preview uploads ([#268](https://github.com/gbyo/tilecast/pull/268)).
- Fix Linux socket heartbeat liveness and uptime ([#267](https://github.com/gbyo/tilecast/pull/267)).
- Measure uptime for all Players ([#265](https://github.com/gbyo/tilecast/pull/265)).
- Add uptime graphs to the System overview ([#263](https://github.com/gbyo/tilecast/pull/263)).
- Fix the form submission experience ([#260](https://github.com/gbyo/tilecast/pull/260)).
- Fill in missing Widget library previews ([#259](https://github.com/gbyo/tilecast/pull/259)).
- Refine playlist creation and editor layout ([#257](https://github.com/gbyo/tilecast/pull/257)).
- Restore dashboard card spacing ([#255](https://github.com/gbyo/tilecast/pull/255)).
- Compact playlist usage summary ([#254](https://github.com/gbyo/tilecast/pull/254)).
- Fix Widget data modal surface ([#253](https://github.com/gbyo/tilecast/pull/253)).
- Normalize individual Widget editor layouts ([#252](https://github.com/gbyo/tilecast/pull/252)).
- Fix data selection and simplify Widget creation ([#251](https://github.com/gbyo/tilecast/pull/251)).
- Include playlist Data Sources in screen content dependencies ([#247](https://github.com/gbyo/tilecast/pull/247)).
- Make Widget editors easier to understand ([#249](https://github.com/gbyo/tilecast/pull/249)).
- Improve Content navigation and data selection ([#246](https://github.com/gbyo/tilecast/pull/246)).
- Simplify widget creation and fix inline data chooser ([#245](https://github.com/gbyo/tilecast/pull/245)).
- Resolve Widget preview bindings against the source they name ([#244](https://github.com/gbyo/tilecast/pull/244)).
- Give every Studio select control an accessible name ([#243](https://github.com/gbyo/tilecast/pull/243)).
- Guide new users through setting up their first screen ([#235](https://github.com/gbyo/tilecast/pull/235)).
- Stop two stale dependency declarations from driving bad bot updates ([#236](https://github.com/gbyo/tilecast/pull/236)).
- Organize Studio navigation by task instead of by record type ([#234](https://github.com/gbyo/tilecast/pull/234)).
- Repair Widget preview rendering under the content security policy ([#231](https://github.com/gbyo/tilecast/pull/231)).
- Fix unattended schedule transitions ([#228](https://github.com/gbyo/tilecast/pull/228)).
- Store rendered content previews and expand Countdowns ([#227](https://github.com/gbyo/tilecast/pull/227)).
- Match Widget editor and playlist previews ([#226](https://github.com/gbyo/tilecast/pull/226)).
- Render all widgets in playlist preview ([#225](https://github.com/gbyo/tilecast/pull/225)).
- Fix preview crossfade and widget timing ([#224](https://github.com/gbyo/tilecast/pull/224)).
- Studio: snap layout items before clamping so edge placement saves ([#217](https://github.com/gbyo/tilecast/pull/217)).
- Fix stale Linux screen presence and show the Player platform in Studio ([#216](https://github.com/gbyo/tilecast/pull/216)).
- Fix outside-hours logo display on Linux ([#200](https://github.com/gbyo/tilecast/pull/200)).
- Move personal preferences into the account menu ([#177](https://github.com/gbyo/tilecast/pull/177)).
- Fix crossfade flash in Player 0.14.10 ([#175](https://github.com/gbyo/tilecast/pull/175)).
- Align command buttons on the screen Commands tab ([#168](https://github.com/gbyo/tilecast/pull/168)).
- Stop thumbnail drags from re-uploading media ([#167](https://github.com/gbyo/tilecast/pull/167)).
- Fix crashes on detail pages when breadcrumb caches collide ([#164](https://github.com/gbyo/tilecast/pull/164)).
- Prevent Studio crashes when screen data is incomplete ([#162](https://github.com/gbyo/tilecast/pull/162)).
- Harden dashboard rendering for partial player data ([#161](https://github.com/gbyo/tilecast/pull/161)).
- Fix Studio’s content security policy for Cloudflare deployments ([#160](https://github.com/gbyo/tilecast/pull/160)).
- Fix layout and playlist editor loading ([#159](https://github.com/gbyo/tilecast/pull/159)).
- Limit visible Player releases ([#158](https://github.com/gbyo/tilecast/pull/158)).
- Polish Player Updates settings layout ([#155](https://github.com/gbyo/tilecast/pull/155)).
- Center-align the sign-in modal ([#153](https://github.com/gbyo/tilecast/pull/153)).
- Fix reliability issues across the Server, Studio and Players ([#119](https://github.com/gbyo/tilecast/pull/119)).
- Fix light mode control theming ([#118](https://github.com/gbyo/tilecast/pull/118)).
- Handle API data from older Server versions in Studio ([#117](https://github.com/gbyo/tilecast/pull/117)).
- Expand the global Create menu ([#116](https://github.com/gbyo/tilecast/pull/116)).
- Handle unknown screen statuses ([#113](https://github.com/gbyo/tilecast/pull/113)).
- Prevent crashes when a screen has incomplete Sync Group data ([#112](https://github.com/gbyo/tilecast/pull/112)).
- Simplify timezone selector ([#101](https://github.com/gbyo/tilecast/pull/101)).
- Move user management into Settings and fix Activity page white-screen crash ([#98](https://github.com/gbyo/tilecast/pull/98)).
- Restore a screen’s own content when it leaves a Sync Group ([#97](https://github.com/gbyo/tilecast/pull/97)).
- Fix Website Widget name validation ([#85](https://github.com/gbyo/tilecast/pull/85)).
- Polish player pairing screen colors and logo alignment ([#82](https://github.com/gbyo/tilecast/pull/82)).
- Add compact Studio sidebar ([#77](https://github.com/gbyo/tilecast/pull/77)).
- Fix Layout font rendering ([#73](https://github.com/gbyo/tilecast/pull/73)).
- Improve content workflows and responsive UI ([#71](https://github.com/gbyo/tilecast/pull/71)).
- Improve content workflows and previews ([#70](https://github.com/gbyo/tilecast/pull/70)).
- Add responsive Widget text sizing ([#69](https://github.com/gbyo/tilecast/pull/69)).
- Fix menu/CSV widgets showing "No items available" in the Layout preview ([#68](https://github.com/gbyo/tilecast/pull/68)).
- Fix UX and styling in structured Data Source creator forms ([#66](https://github.com/gbyo/tilecast/pull/66)).
- Align Data Source pages with Tilecast Signal ([#59](https://github.com/gbyo/tilecast/pull/59)).
- Improve Data Source creation flow ([#58](https://github.com/gbyo/tilecast/pull/58)).
- Correct Assets action placement ([#53](https://github.com/gbyo/tilecast/pull/53)).
- Fix user modal sizing and Assets action alignment ([#51](https://github.com/gbyo/tilecast/pull/51)).
- Tighten Overview layout and fix light-theme contrast ([#22](https://github.com/gbyo/tilecast/pull/22)).
- Refine operations dashboard layout ([#18](https://github.com/gbyo/tilecast/pull/18)).
- Fix Player update release discovery ([#11](https://github.com/gbyo/tilecast/pull/11)).
- Fix reliability issues in Studio and the Android Player ([#6](https://github.com/gbyo/tilecast/pull/6)).

### Earlier direct commits

- Added the visual Layout editor, reusable native Apps, structured data, calendar event sources, content organization and synchronized playback groups ([a2c1518bd](https://github.com/gbyo/tilecast/commit/a2c1518bd2115f6a90dd19143eb073bab91f98bd), [4a7fab71b](https://github.com/gbyo/tilecast/commit/4a7fab71bfe81a2f789b5c06a934c64736d263d1), [320f51656](https://github.com/gbyo/tilecast/commit/320f51656d3af6796a62f3d748544bc430697d45), [ff0510012](https://github.com/gbyo/tilecast/commit/ff0510012650e35c1076655bf25b18f4545149d4), [7a0711125](https://github.com/gbyo/tilecast/commit/7a0711125ed8fe3328b5326f9d0ae20bd16ed06e), [3ffa97af9](https://github.com/gbyo/tilecast/commit/3ffa97af921992fe35d0db68e7742661d3406e8c), [2026c1884](https://github.com/gbyo/tilecast/commit/2026c18846f3f1f7c11c16181f72102d26be8ad9), [d7ba08317](https://github.com/gbyo/tilecast/commit/d7ba08317039c5408e4ba8cd358fde6584792b83), [8ed1e59a5](https://github.com/gbyo/tilecast/commit/8ed1e59a593c89077c43acf2a6d9e0358e0a28a6)).
- Android gained unattended self-updates and Studio gained GitHub device authorization for updates ([b1441faf6](https://github.com/gbyo/tilecast/commit/b1441faf6131c5ea391d3fb1af15052d8b17f946), [2333fba61](https://github.com/gbyo/tilecast/commit/2333fba61c61e83f8ed73b0ecf04fc9d2c5a0c31)).
- Corrected times displayed in schedules, timezone selection and local-time settings ([6631eb486](https://github.com/gbyo/tilecast/commit/6631eb486cb5557bc492be4ae40c73f7c1ba37ca), [4b27e8369](https://github.com/gbyo/tilecast/commit/4b27e8369d9026250fa7b1c19c1f9ab1b179266e), [ac9e65805](https://github.com/gbyo/tilecast/commit/ac9e658058ef1ec9daff44353fbe8c02cdaa849f)).
- Fixed lunch menu data and stale default Menu Widget fields ([400d04041](https://github.com/gbyo/tilecast/commit/400d040419b27fd65919f13b66de70b47ac73b8f), [22f475d00](https://github.com/gbyo/tilecast/commit/22f475d002aee3856a7058fb35dd2d745c06ec17)).
- Fixed dynamic Android Layout bindings and CSV Layout bindings ([b309814b5](https://github.com/gbyo/tilecast/commit/b309814b5258877d3162b75223026176606fc0e7), [ceaf8b14c](https://github.com/gbyo/tilecast/commit/ceaf8b14ce490551626cb12b9c7c7186e2958f3b)).
- Hardened APK certificate digest parsing and repaired Player deployment persistence ([f99b80e98](https://github.com/gbyo/tilecast/commit/f99b80e980ad51e16fc2e26bb27323216ed37821), [e9e446d58](https://github.com/gbyo/tilecast/commit/e9e446d588aaf58e2fca4816cdbcda9e2b792ecf), [8ef80ff0c](https://github.com/gbyo/tilecast/commit/8ef80ff0c6a8810d08b9e6bac34c0f621cc1f1c3), [21495da51](https://github.com/gbyo/tilecast/commit/21495da51f59012748f61a74dc909914c6c4e0e9), [74822d939](https://github.com/gbyo/tilecast/commit/74822d939882c599fe1b7207bcd2baab68569306)).
- Corrected a duplicate Server database migration version ([c448e92e7](https://github.com/gbyo/tilecast/commit/c448e92e739fbf97270c0c1a2b7cea285dd2c214)).

## 2026-07-11 to 2026-07-13 - Foundation

The first commits went straight to `main`, in ten milestones.

- **Milestones 1 to 3** (2026-07-11): the Go and Chi Server on PostgreSQL, one-time organization and Owner setup, local accounts with Argon2id and revocable sessions, the React Studio dashboard, Docker Compose deployment, player pairing and enrollment with per-device credentials, WebSocket presence and computed screen status, the Android TV Player with LAN discovery, and media upload and processing.
- **Milestone 5**: playlists and offline scheduled playback.
- **Milestone 6**: secure website playback and reliability controls.
- **Milestone 7**: emergency takeover and persistent player commands.
- **Milestone 8**: a typed settings registry and player policies.
- **Milestone 9**: GitHub-backed Player update management.
- **Milestone 10**: Android kiosk reliability and Power Assist (2026-07-13).
- **After the milestones** (2026-07-13): the Tilecast Signal visual system, a rebuilt Studio settings experience, Website and YouTube Sources, a reusable Content Picker, direct and automated signed Player releases, hardening for unattended operation, and on-demand live player previews ([#5](https://github.com/gbyo/tilecast/pull/5)).
- The first pull request fixed code scanning ([#2](https://github.com/gbyo/tilecast/pull/2)). Android Player 0.10.1 was tagged on 2026-07-13.

### Early reliability fixes

- Fixed pairing recovery and credential replacement, playlist looping, Player command polling and heartbeat reporting ([9ce150783](https://github.com/gbyo/tilecast/commit/9ce150783b5567a5b4a6b1cebb8533c3a11b4c19), [8a9953593](https://github.com/gbyo/tilecast/commit/8a9953593d5c0cf2597a7d3fff84af261f5ba9d9), [1958364fb](https://github.com/gbyo/tilecast/commit/1958364fbaa65843653de5de47d49616b5293506), [82750d636](https://github.com/gbyo/tilecast/commit/82750d636c30ee5d6cc11a8e97ab6ae12b68f02f)).
- Added Fire TV guidance for enabling accessibility via ADB when the device did not expose the necessary controls ([67d494d93](https://github.com/gbyo/tilecast/commit/67d494d93941ac311eb15944ce88eadea19179fe), [b1a125e95](https://github.com/gbyo/tilecast/commit/b1a125e9589cc39709f027bb95f2fe15db22392b), [7128fe5df](https://github.com/gbyo/tilecast/commit/7128fe5dfa365bc356141ac670122d756230b39f)).
- Fixed screen commissioning status and PIN progression ([ec92ea0c2](https://github.com/gbyo/tilecast/commit/ec92ea0c2d70cc95498cfca23d74ccd0d96c4267), [3ff68c23f](https://github.com/gbyo/tilecast/commit/3ff68c23f561c89d986c6628c2ba2043d737444f)).
