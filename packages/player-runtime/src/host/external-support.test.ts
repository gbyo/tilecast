import { expect, it } from "vitest";
import { runtimeSupport } from "./support";

const frames = import.meta.glob<string>(
  "../../../../crates/player-types/src/frames.rs",
  { query: "?raw", import: "default", eager: true },
);
const wpeBridge = import.meta.glob<string>(
  "../../../../apps/edge/renderer-wpe/web/tilecast-bridge.js",
  { query: "?raw", import: "default", eager: true },
);
// Native hosts that announce the plugin ABI.
const nativeHosts = import.meta.glob<string>(
  [
    "../../../../crates/webview-host/src/presentation.rs",
    "../../../../apps/player-android/app/src/main/java/org/tilecast/player/runtime/HostChannel.kt",
  ],
  { query: "?raw", import: "default", eager: true },
);

it("advertises plugin execution only when the host separately qualifies it", () => {
  expect(
    runtimeSupport({}, false, true).declarativeCapabilities,
  ).not.toHaveProperty("plugin.external-runtime");
  expect(
    runtimeSupport({}, false, false, true).declarativeCapabilities[
      "plugin.external-runtime"
    ],
  ).toBe(1);
  expect(
    runtimeSupport({}, false, false, true).widgetComponents,
  ).not.toHaveProperty("widget.external-runtime");
});

it("announces the plugin ABI version the native hosts report, only when the bridge enables it", () => {
  // The Edge heartbeat reports this constant and the packaged WPE bridge
  // enables the Runtime path; the three must change together.
  const [frameSource] = Object.values(frames);
  const version = Number(
    /EXTERNAL_PLUGIN_RUNTIME_VERSION: u32 = (\d+);/.exec(
      frameSource ?? "",
    )?.[1],
  );
  expect(
    runtimeSupport({}, false, false, true).declarativeCapabilities[
      "plugin.external-runtime"
    ],
  ).toBe(version);
  const [bridge] = Object.values(wpeBridge);
  expect(bridge).toMatch(/^\s*externalPluginFrames: true,$/m);
});

it("announces the plugin ABI from every native host that serves verified plugin frames", () => {
  // Windows sets it in its Runtime host capabilities and Android in its
  // install script. Edge sets it in the packaged WPE bridge (tested above).
  const needle = /externalPluginFrames\s*(:|")/;
  const windows = Object.entries(nativeHosts).filter(([path]) =>
    path.endsWith("webview-host/src/presentation.rs"),
  );
  const android = Object.entries(nativeHosts).filter(([path]) =>
    path.endsWith("runtime/HostChannel.kt"),
  );
  expect(windows).toHaveLength(1);
  expect(android).toHaveLength(1);
  for (const [path, text] of [...windows, ...android])
    expect(text, path).toMatch(needle);
});
