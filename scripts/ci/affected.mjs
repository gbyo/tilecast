import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
function registeredPlayerCrates(cwd) {
  try {
    return new Set(
      JSON.parse(
        execFileSync(
          "python3",
          [
            fileURLToPath(
              new URL("./check-player-architecture.py", import.meta.url),
            ),
            "--registered-crates",
            cwd,
          ],
          { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
        ),
      ),
    );
  } catch {
    // An unreadable registry must keep unknown crates conservative.
    return new Set();
  }
}

// Edges name consumers, not directories. A catalog reaches Studio and the
// server; a renderer reaches its hosts without rebuilding installer images.
export const graph = {
  dashboard: ["container", "e2e"],
  server: ["container", "e2e"],
  cli: [],
  // Tilecast Managed runs the Server image; nothing builds against it.
  supervisor: [],
  plugins: [],
  ci: [],
  widgets: ["dashboard", "runtime", "server", "docs"],
  sources: ["dashboard", "server", "plugins", "docs"],
  // Browser Player bundles the production Runtime, so a Runtime change
  // rebuilds it and reruns its end-to-end lifecycle.
  runtime: [
    "linux",
    "edge_runtime",
    "edge_wpe",
    "edge_conformance",
    "windows",
    "browser_player",
  ],
  browser_player: [],
  // The phone setup relay is a separate Cloudflare Worker. Nothing builds
  // against it; Players and Studio follow its documented contract.
  setup_relay: [],
  // Mosaic's collector is a separate Cloudflare Worker. The Server embeds a
  // copy of its metric registry, so the contract selects both lanes below.
  mosaic: [],
  // Legacy host edits use the dedicated Linux workflow, not Edge CI.
  linux: [],
  protocol: ["server", "android", "runtime", "edge_rust", "edge_server"],
  activity: ["protocol", "edge_activity"],
  android: [],
  // The iOS host embeds Studio at runtime from the configured server, so a
  // Studio change never requires an iOS build. Its build inputs are its own
  // sources and the contracts it compiles or tests against: the server
  // address corpus, the native bridge schema, Studio's navigation icon
  // mapping, from which its icons are generated, and the OpenAPI contract.
  // Add an edge here only when the app starts consuming a new contract at
  // build time.
  ios: [],
  docs: [],
  // Supervisor integration builds and runs the actual Server container.
  container: ["supervisor"],
  e2e: [],
  edge_rust: [],
  edge_wpe: [],
  edge_runtime: [],
  edge_conformance: [],
  edge_server: [],
  edge_migration: [],
  edge_activity: [],
  player_core: [
    "android",
    "ci",
    "edge_rust",
    "edge_wpe",
    "edge_conformance",
    "edge_server",
    "edge_migration",
    "edge_activity",
    "windows",
  ],
  windows: [],
};
export const areas = Object.keys(graph);
const edgeAreas = areas.filter((area) => area.startsWith("edge_"));

// Rules compose: a protocol file inside the server selects both rules.
const rules = [
  [/^apps\/dashboard\//, ["dashboard"]],
  // The Studio accessibility suite runs in the Dashboard workflow.
  [/^e2e\/accessibility\//, ["dashboard"]],
  [/^apps\/server\//, ["server"]],
  [/^(apps\/cli|packages\/api-client)\//, ["cli"]],
  [/^apps\/supervisor\//, ["supervisor"]],
  [/^apps\/player-android\//, ["android"]],
  // Browser Player and the server code that authenticates and serves it.
  [/^apps\/player-web\//, ["browser_player"]],
  // The optional Companion extension and its page protocol ride the
  // Browser Player lane: the validator tests and builds them together.
  [
    /^(apps\/browser-companion|packages\/companion-protocol)\//,
    ["browser_player"],
  ],
  [
    /^apps\/server\/internal\/(web\/player|httpapi\/browser_player|devices\/browser)/,
    ["browser_player"],
  ],
  [/^scripts\/ci\/browser-player-architecture\.test\.mjs$/, ["browser_player"]],
  // The Browser Player capability matrix generates its Host, server, Studio
  // and documentation consumers, and `player-contracts:check` verifies them.
  [
    /^(apps\/player-web\/capabilities\.json|scripts\/generate-browser-capabilities\.mjs)$/,
    ["browser_player", "server", "dashboard", "docs", "ci"],
  ],
  // Each native host test compares its packaged renderer profile with the
  // support snapshot, and `player-contracts:check` renders the matrix from it.
  [
    /^(packages\/player-contracts\/fixtures\/packaged-renderer-profiles\.json|scripts\/generate-player-support-matrix\.mjs)$/,
    ["player_core", "edge_rust", "windows", "android", "docs", "ci"],
  ],
  // Pure Player policy shared by the TypeScript Players. The Activity package
  // also shares the Activity contract verified by the real-server Edge test. The
  // active-hours cases are pinned against Player Core as well.
  [
    /^packages\/player-activity\//,
    ["linux", "browser_player", "edge_activity"],
  ],
  [/^packages\/player-active-hours\//, ["linux", "browser_player"]],
  [
    /^packages\/settings-schema\/active-hours-fixtures\.json$/,
    ["player_core", "linux", "browser_player"],
  ],
  // The release version ordering is one rule written in Go (the server), Rust
  // (Edge, and the WebView host the Windows and macOS Players share) and
  // Python (the release scripts and the Edge release build). Each runs the
  // shared corpus, so the corpus selects every one of them. The Python
  // implementation also feeds the Edge release build, whose tests run in the
  // Edge Rust lane.
  [
    /^packages\/player-contracts\/fixtures\/release-versions\.json$/,
    ["server", "edge_rust", "windows", "ci"],
  ],
  // The release-signature corpus and pinned policy are consumed by both
  // the Go release verifier and the shared native Player release verifier.
  [
    /^(packages\/player-contracts\/fixtures\/release-ml-dsa-65\.json|apps\/server\/internal\/releasesignature\/player-release-policy\.txt)$/,
    ["server", "player_core", "ci"],
  ],
  [/^apps\/server\/internal\/releasesignature\//, ["ci"]],
  [/^scripts\/release\/release_version\.py$/, ["ci", "edge_rust"]],
  [/^scripts\/release\//, ["ci"]],
  // Which components a hotfix may carry forward unchanged is decided from each
  // build's real inputs: scripts/release/test_release_inputs.py reads the Cargo,
  // Go, npm, Gradle and Docker graphs. These files define those graphs and
  // otherwise select only their own area, so they also select that check. The
  // root manifests, the lockfiles and the workflows already select it.
  [
    /^(deploy\/docker\/Dockerfile|apps\/server\/go\.mod|apps\/player-android\/(app\/)?(build|settings)\.gradle\.kts|apps\/(edge|player-windows|player-android\/native)(\/.+)?\/Cargo\.toml|apps\/(dashboard|player-web)\/package\.json|packages\/player-runtime\/package\.json)$/,
    ["ci"],
  ],
  // The release pipeline test builds the server's release verifier and runs
  // the real importer over signed assets, so the importer selects it.
  [/^apps\/server\/(internal\/updates|cmd\/tilecast-release-verify)\//, ["ci"]],
  [/^apps\/ios\//, ["ios"]],
  [/^apps\/setup-relay\//, ["setup_relay"]],
  [/^apps\/mosaic\//, ["mosaic"]],
  // The registry is the collector's inbound schema and the Server's outbound
  // allowlist; a drift test keeps the two copies identical.
  [/^apps\/mosaic\/contract\//, ["server"]],
  [/^apps\/server\/internal\/mosaic\/metrics\.json$/, ["mosaic"]],
  // The maintainer page serves the shared token stylesheets.
  [/^packages\/design-tokens\/(colors|semantic|typography)\.css$/, ["mosaic"]],
  // The phone setup envelope vectors are opened by Player Core and by the
  // relay's WebCrypto reference.
  [
    /^packages\/player-contracts\/fixtures\/phone-setup-envelope\.json$/,
    ["player_core", "setup_relay"],
  ],
  // The setup page takes its logo from Studio's logo component.
  [/^apps\/dashboard\/src\/components\/TilecastLogo\.tsx$/, ["setup_relay"]],
  // The iOS app and the phone setup page run the shared server-address
  // corpus in their tests.
  [
    /^packages\/player-contracts\/fixtures\/server-url-policy\.json$/,
    ["ios", "setup_relay"],
  ],
  // The v19 sandbox-frame fixture is pinned by player-types, edge-protocol,
  // tilecast-windows, and player-runtime; Android and WPE mirror it in
  // their own suites. It rides the protocol lane plus the shared crates.
  [
    /^packages\/player-contracts\/fixtures\/widget-frames\.json$/,
    ["protocol", "player_core"],
  ],
  // The generic entry fixture belongs to the manifest contract and is
  // projected by all three native hosts through Player Core frame claims.
  [
    /^packages\/manifest-schema\/external-plugin-entry-fixture\.json$/,
    ["protocol", "player_core"],
  ],
  // The plugin state entry fixture is replayed by the server, the shared
  // Runtime and plugin SDK, and every native host's frame-claim tests.
  [
    /^packages\/manifest-schema\/plugin-state-entry-fixture\.json$/,
    ["protocol", "player_core", "server", "plugins", "runtime"],
  ],
  // The plugin event fixture and the Player service vocabulary are replayed
  // by Player Core, the shared Runtime, and the plugin SDK.
  [
    /^packages\/player-contracts\/fixtures\/plugin-events\.json$/,
    ["player_core", "plugins", "runtime"],
  ],
  // The generated native contribution registry is linked by every native
  // Player host and regenerated from plugin manifests.
  [/^packages\/plugin-native-registry\//, ["plugins", "player_core"]],
  // External Widget conformance fixtures are executed by the shared Widget
  // SDK and projected by the Runtime, then exercised by native hosts.
  // Keep each changed fixture on the relevant cross-player validation lanes.
  [
    /^packages\/player-contracts\/fixtures\/widget-package\//,
    ["widgets", "protocol", "player_core"],
  ],
  // The shared external extension security corpus runs on every host
  // adapter. The sandbox frame templates and the executor are what those
  // adapters deliver, so they select the same lanes.
  [
    /^(packages\/player-contracts\/fixtures\/extension-security\/|apps\/server\/internal\/extensions\/sandbox\/|packages\/widget-sdk\/src\/(sandboxed-executor|sandbox-bridge)\.ts$)/,
    ["browser_player", "widgets", "protocol", "player_core", "windows"],
  ],
  // The native security adapters inject the shared security host into the
  // production Runtime. WebView2 runs it in the Windows lane.
  [
    /^packages\/player-runtime\/(conformance\/security|vite\.security\.config\.ts$)/,
    ["windows"],
  ],
  // The Studio preview adapter of the same corpus runs in the Browser Player
  // lane under the Server preview frame policy, the Studio policy, and
  // Studio's preview media reader.
  [
    /^(apps\/server\/internal\/httpapi\/(preview_frame|middleware)\.go|apps\/dashboard\/src\/content\/(previewMedia|WidgetPreviewHost)\.tsx?)$/,
    ["browser_player"],
  ],
  // The versioned Player Capability registry is replayed by the server
  // drift test, imported by the Browser Player providers, and mirrored
  // in player-types.
  [
    /^packages\/player-contracts\/player-capabilities\.json$/,
    ["browser_player", "server", "player_core"],
  ],
  // The Watch Live profile and TCLS v2 vectors are replayed by the server's
  // relay, Studio's WebCodecs parser and Player Core's live-stream client.
  [
    /^packages\/player-contracts\/fixtures\/watch-live\.json$/,
    ["server", "dashboard", "player_core"],
  ],
  // The iOS app's navigation icons are generated from Studio's icon mapping.
  [/^apps\/dashboard\/src\/navigation\/NavigationIcon\.tsx$/, ["ios"]],
  // Studio and the iOS app both run the native bridge contract's fixtures.
  // Studio's own bridge code is ordinary dashboard code.
  [/^packages\/native-bridge-schema\//, ["dashboard", "ios"]],
  [
    /^scripts\/(build-player-release|extract-apksigner-sha256)\.sh$/,
    ["android"],
  ],
  [
    /^(apps\/player-linux\/|scripts\/(build-linux-player-release\.sh|verify-linux-player-release\.mjs)$)/,
    ["linux"],
  ],
  // The Runtime's plugin-capability test pins the shared ABI constant and the
  // WPE bridge flag. It also scans the Windows and Android host sources; those
  // trees are not mapped here because each would select every Runtime
  // dependent. Whoever enables the ABI in a host edits that test anyway.
  [
    /^(crates\/player-types\/src\/frames\.rs|apps\/edge\/renderer-wpe\/web\/tilecast-bridge\.js)$/,
    ["runtime"],
  ],
  [/^packages\/player-runtime\//, ["runtime"]],
  [/^packages\/presentation-model\//, ["dashboard", "runtime"]],
  [/^(widgets|packages\/widget-sdk|packages\/widget-kit)\//, ["widgets"]],
  [/^(data-sources|packages\/data-source-sdk)\//, ["sources"]],
  [/^packages\/design-tokens\//, ["dashboard", "docs"]],
  // The primitives, theme, marketplace and Widget gallery that Studio and the
  // public website share.
  [/^packages\/(ui|catalog)\//, ["dashboard", "docs"]],
  // The public plugin and Widget directories read Studio's English copy, the
  // curated catalog, included plugins' Store presentation and the definitions
  // of the built-in web Widgets and Data Sources.
  [
    /^apps\/dashboard\/src\/locales\/en\/(common|content|plugins)\.json$/,
    ["docs"],
  ],
  [/^marketplace\//, ["server", "docs"]],
  [
    /^plugins\/[^/]+\/(tilecast\.store\.json$|store\/)/,
    ["plugins", "server", "docs"],
  ],
  [/^apps\/server\/internal\/contentdefs\/definitions\//, ["docs"]],
  [
    /^(packages\/manifest-schema\/presentation-capabilities\.json|packages\/player-contracts\/fixtures\/server-url-policy\.json|scripts\/generate-player-contracts\.mjs|packages\/player-runtime\/src\/compat\/projection\/presentation-capabilities\.gen\.ts|apps\/player-android\/app\/src\/main\/java\/org\/tilecast\/player\/network\/PresentationCapabilities\.gen\.kt|apps\/edge\/tilecastd\/src\/presentation_capabilities\.rs|apps\/server\/internal\/presentationcaps\/capabilities\.gen\.go)$/,
    ["protocol", "ci"],
  ],
  // These packages contain transport JSON, not shared application code.
  // README/metadata edits do not change the player wire contract.
  [
    /^packages\/(layout-schema|manifest-schema|settings-schema)\/(schema-v\d+|schedule-fixtures|data-document-value-fixtures|date-selection-fixtures|player-config-v\d+)\.json$/,
    ["protocol", "dashboard"],
  ],
  [
    /^packages\/(api-schema|layout-schema|manifest-schema|settings-schema)\/package\.json$/,
    ["server", "dashboard", "cli", "docs"],
  ],
  [/^packages\/api-schema\/activity\//, ["activity"]],
  // Generated OpenAPI TypeScript is consumed by Studio. The source OpenAPI
  // files have their own broader consumer rule below; generated output alone
  // must not fan out to native Players.
  [/^packages\/api-schema\/generated\//, ["dashboard"]],
  [
    /^apps\/server\/internal\/(devices|manifestchanges|previews|settings|presentnet)\//,
    ["protocol"],
  ],
  // The manifest builder and playback validation are shared with Players.
  // Editorial CRUD/list previews remain ordinary server/Studio contracts.
  [
    /^apps\/server\/internal\/playlists\/(service|types|presentation|capabilities|component|invalidation|source_availability)(_[^/]+)?\.go$/,
    ["protocol"],
  ],
  [
    /^apps\/server\/internal\/layouts\/(types|validate)(_[^/]+)?\.go$/,
    ["protocol"],
  ],
  [
    /^apps\/server\/internal\/scheduling\/(engine|display_mode)(_[^/]+)?\.go$/,
    ["protocol"],
  ],
  // Files with authenticated Player endpoints, their decoders, or shared
  // routing/authentication. A contract test audits every Player handler.
  [
    /^apps\/server\/internal\/httpapi\/(devices|player_socket|player_manifest|player_config|player_media|player_packages|player_plugin_frames|heartbeat_decode|heartbeat_json|pairing_json|manifest_integration|retired_heartbeat_integration|operations|display_control|airplay|airplay_reconcile|live_stream|span|previews|updates|presentation_networks|presentation_overrides|routes|server|middleware|principal)(_[^/]+)?\.go$/,
    ["protocol"],
  ],
  [
    /^apps\/server\/internal\/httpapi\/(activity|telemetry|incident|expected_playback)(_[^/]+)?\.go$/,
    ["activity"],
  ],
  [/^apps\/server\/internal\/(activity|telemetry)\//, ["activity"]],
  [/^plugins\/[^/]+\/studio\//, ["plugins", "dashboard"]],
  [/^plugins\/[^/]+\/runtime\//, ["plugins", "runtime"]],
  [
    /^plugins\/[^/]+\/(widgets|data-sources)\//,
    ["plugins", "widgets", "sources"],
  ],
  [/^plugins\/.*\.go$/, ["plugins", "server"]],
  [/^plugins\/[^/]+\/(migrations|api)\//, ["plugins", "server", "docs", "cli"]],
  [
    /^plugins\/[^/]+\/tilecast\.plugin\.json$/,
    ["plugins", "widgets", "sources", "runtime"],
  ],
  [
    /^packages\/(plugin-sdk|config-schema)\//,
    [
      "plugins",
      "server",
      "dashboard",
      "runtime",
      "widgets",
      "sources",
      "docs",
      "cli",
    ],
  ],
  // Surface ABI fixtures run on the Runtime and each native host.
  [
    /^packages\/package-sdk\/test-fixtures\/player-surface-probe\.js$/,
    ["protocol", "player_core"],
  ],
  [/^packages\/package-sdk\//, ["plugins", "server", "docs"]],
  // The reference Wasm guest SDK, its samples, and the starter template ride
  // the package lanes: plugins tests the guests and checks that each
  // committed module matches its source, and the server suite runs the
  // modules through the real host.
  [
    /^(packages\/package-guest-sdk|packages\/package-samples|packages\/package-template)\//,
    ["plugins", "server"],
  ],
  [/^packages\/edge-protocol\//, edgeAreas],
  [/^apps\/player-windows\//, ["windows"]],
  // The WebView host shared by the Windows and macOS Players. The shared
  // Rust matrix also builds and tests it on every host OS through
  // player_core, because cargo-player.sh selects every crate below crates/.
  [/^crates\/webview-host\//, ["player_core", "windows"]],
  [/^apps\/edge\/(tilecastd|tilecastctl|crates)\//, ["edge_rust"]],
  // These shared CI images also feed the real-server, migration and Activity jobs.
  [
    /^apps\/edge\/renderer-wpe\/ci\/Dockerfile(?:\.edge)?$/,
    [
      "edge_wpe",
      "edge_conformance",
      "edge_server",
      "edge_migration",
      "edge_activity",
    ],
  ],
  [
    /^apps\/edge\/(renderer-wpe|web-renderer-wpe|session-bridge|desktop-session)\//,
    ["edge_wpe", "edge_conformance", "edge_server"],
  ],
  [
    /^apps\/edge\/(packaging|release|tilecast-edge-migrate|tilecast-edge-update)\//,
    ["edge_rust", "edge_migration"],
  ],
  [
    /^apps\/edge\/tilecastd\/.*(server_link|manifest|pairing|config_sync|commands|network|media|ipc)/,
    ["edge_server"],
  ],
  [
    /^apps\/edge\/tilecastd\/.*(activity|telemetry|playback|presentation)/,
    ["edge_activity", "edge_wpe"],
  ],
  [/^apps\/edge\/tilecastd\/.*(legacy|update)/, ["edge_migration"]],
  [/^apps\/edge\/ci\//, edgeAreas],
  [/^apps\/edge\/[^/]+$/, edgeAreas],
  // Root Rust inputs select every native Rust consumer. Unknown root crates
  // still fail conservatively below until an owner is registered.
  [
    /^(Cargo\.(toml|lock)|rust-toolchain(\.toml)?|rustfmt\.toml|\.cargo\/.*)$/,
    ["player_core", "windows", ...edgeAreas],
  ],
  [/^docs\/player-core\.md$/, ["ci"]],
  [/^deploy\/docker\/(install\.sh|compose\.yml)$/, ["docs"]],
  // The Managed layout test reads the Container Compose file so that adoption
  // keeps the same volumes and mount points.
  [/^deploy\/docker\/compose\.yml$/, ["supervisor"]],
  // The Managed installer and release inputs are tested by the Supervisor
  // package test, and the Supervisor reads the release tooling fixture.
  [/^deploy\/managed\//, ["supervisor"]],
  [
    /^scripts\/release\/(managed_inventory\.py|testdata\/managed\/)/,
    ["supervisor"],
  ],
  [/^deploy\/docker\//, ["container", "e2e"]],
  // The app-platform definitions are checked against the Container Compose
  // file by the CI contract tests.
  [/^deploy\/catalog\//, ["ci"]],
  [/^deploy\/docker\/compose\.yml$/, ["ci"]],
  [/^\.dockerignore$/, ["container", "e2e"]],
  [/^\.(prettierignore|prettierrc(?:\.[^/]+)?)$/, ["dashboard", "docs"]],
  [/^(e2e\/|scripts\/demo-reset\.sh$)/, ["e2e"]],
  [
    /^(apps\/docs\/|docs\/|wiki\/|\.github\/logos\/)|(^|\/)README\.md$|^CONTRIBUTING\.md$|^scripts\/check-docs-ste\.sh$/,
    ["docs"],
  ],
  // The iOS app generates its API client from the composed contract.
  [/^docs\/(openapi\/|openapi\.yaml$)/, ["plugins", "cli", "server", "ios"]],
  [
    /^(package(-lock)?\.json|go\.work(\.sum)?|Makefile|\.github\/CODEOWNERS)$|^\.github\/(workflows|actions)\/|^scripts\/ci\//,
    areas,
  ],
];

const linuxReleaseContractRules = [
  // Changes to the CI contract itself must exercise the full package path.
  /^\.github\/workflows\//,
  /^scripts\/ci\//,
  /^(?:package\.json|package-lock\.json|Makefile)$/,
  /^scripts\/(?:build-linux-player-release\.sh|verify-linux-player-release\.mjs)$/,
  /^apps\/player-linux\/src\/core\/(?:autostart|identifiers|self-update)\.ts$/,
  /^packages\/player-runtime\//,
];

export function linuxReleaseContractRequired(paths, { full = false } = {}) {
  if (full) return true;

  return paths.some((path) => {
    if (/^apps\/player-linux\/README\.md$/.test(path)) return false;
    if (
      /^apps\/player-linux\/(?:conformance|helper)\//.test(path) ||
      /^packages\/player-runtime\/(?:README\.md|conformance\/)/.test(path) ||
      /^packages\/player-runtime\/.*\.test\.(?:[cm]?ts|tsx)$/.test(path)
    )
      return false;
    if (linuxReleaseContractRules.some((pattern) => pattern.test(path)))
      return true;

    if (/^apps\/player-linux\//.test(path)) {
      // Normal TypeScript implementation and test changes use the fast build.
      // Update and installation code is kept on the packaged release contract.
      if (/^apps\/player-linux\/src\//.test(path)) {
        if (/\.test\.(?:[cm]?ts|tsx)$/.test(path)) return false;
        if (/\.(?:[cm]?ts|tsx)$/.test(path)) return false;
      }
      // Package configuration and non-source files include Electron Builder
      // inputs and any present or future static assets.
      return true;
    }

    return false;
  });
}

// The production Server embeds Browser Player. Track its actual build
// inputs separately from the browser test lane (which includes Companion
// extension tests and Runtime conformance fixtures).
function browserImageInput(path) {
  if (
    /\.(?:test|spec)\.[^/]+$|\/(?:__tests__|test-support|tests?|e2e|conformance)\//.test(
      path,
    ) ||
    /\/(?:vitest\.config|vite\.(?:conformance|security)\.config)\.[^/]+$/.test(
      path,
    )
  )
    return false;
  return /^(apps\/player-web|packages\/(player-runtime|player-activity|player-active-hours|companion-protocol))\//.test(
    path,
  );
}

export function affected(
  paths,
  { full = false, fullEdge = false, cwd = repoRoot } = {},
) {
  const selected = new Set(full ? areas : []);
  const playerCrates = paths.some((path) =>
    /^crates\/player-[^/]+\//.test(path),
  )
    ? registeredPlayerCrates(cwd)
    : new Set();
  for (const path of paths) {
    // Package READMEs explain a contract; they do not compile into it.
    if (/(^|\/)README\.md$/.test(path)) {
      selected.add("docs");
      continue;
    }
    if (browserImageInput(path)) {
      selected.add("container");
      selected.add("e2e");
    }
    const crate = path.match(/^(crates\/player-[^/]+)\//)?.[1];
    let matched = playerCrates.has(crate);
    if (matched) selected.add("player_core");
    for (const [pattern, targets] of rules) {
      if (!pattern.test(path)) continue;
      matched = true;
      for (const target of targets) selected.add(target);
    }
    // A new shared package needs an explicit ownership rule. Failing the
    // tiny classifier is safer than silently spending every platform runner:
    // the author gets a direct instruction to register the package's actual
    // consumers instead of an accidental all-repository validation fan-out.
    if (!matched && /^packages\//.test(path)) {
      throw new Error(
        `Unowned shared package path: ${path}. Add its consumers to scripts/ci/affected.mjs.`,
      );
    }
    // Native crates, plugins and Edge paths remain conservative until their
    // dependency boundaries are registered more precisely.
    if (!matched && /^(crates|plugins|apps\/edge)\//.test(path)) {
      for (const area of areas) selected.add(area);
    }
  }
  for (const area of selected) {
    for (const consumer of graph[area]) selected.add(consumer);
  }
  if (fullEdge && edgeAreas.some((area) => selected.has(area))) {
    for (const area of edgeAreas) selected.add(area);
  }
  return Object.fromEntries(areas.map((area) => [area, selected.has(area)]));
}

export function changedPaths(base, head, { cwd } = {}) {
  if (!base || !head) throw new Error("Both --base and --head are required.");
  // NUL delimiters preserve spaces/newlines. Three dots excludes base-branch
  // changes from stacked PRs and includes renamed/deleted source paths.
  return execFileSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", `${base}...${head}`],
    { encoding: "utf8", cwd },
  )
    .split("\0")
    .filter(Boolean);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const value = (flag) =>
    args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
  const paths = args.includes("--full")
    ? []
    : args.includes("--base")
      ? changedPaths(value("--base"), value("--head"))
      : args.filter((arg) => !["--github-output", "--edge-full"].includes(arg));
  const result = affected(paths, {
    full: args.includes("--full"),
    fullEdge: args.includes("--edge-full"),
  });
  if (args.includes("--github-output")) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(result)
        .map(([key, value]) => `${key}=${value}\n`)
        .join("") +
        `linux_release_contract=${linuxReleaseContractRequired(paths, { full: args.includes("--full") })}\n`,
    );
  }
  console.log(JSON.stringify(result, null, 2));
}
