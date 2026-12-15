/**
 * The shared extension security host: one in-page script that native engine
 * runners inject into the production Runtime document, in place of the
 * product bridge, to run the shared security corpus
 * (packages/player-contracts/fixtures/extension-security).
 *
 * It mounts the corpus Widget frame through the production sandbox executor
 * and the corpus Plugin surface through the production surface host, with
 * the frame and media URIs the engine's own grant and scheme code minted.
 * It reports only what it observed in the page. The Node driver
 * (conformance/security.mjs) counts canary requests and grades the run with
 * the shared evaluator.
 *
 * Each phase gets its own canary base, so the driver can attribute every
 * request to the phase that caused it without a shared clock.
 */
import { SandboxedWidgetExecutor } from "@tilecast/widget-sdk/sandboxed-executor";
import {
  createTestContext,
  fixtureResources,
} from "@tilecast/widget-sdk/testing";
import { RuntimeSurfaceHost } from "../../src/plugins/host";
import { browserClock } from "../../src/clock/scheduler";

export interface SecurityFixture {
  observationMs: number;
  /** What the host's Runtime passes as `externalFrameSandbox`. */
  frameSandbox: "attribute" | "response";
  /** Canary base URL per phase; the driver maps request paths back. */
  canary: {
    widget: string;
    widgetControl: string;
    plugin: string;
    pluginControl: string;
  };
  widget: { frame: string; control: string; media: string };
  plugin: {
    frame: string;
    sha256: string;
    control: string;
    controlSha256: string;
    /** A granted Widget media URI that a Plugin frame must not load. */
    widgetMedia: string;
  };
}

interface Runner {
  fixture: { security: SecurityFixture };
  snapshot(name: string): Promise<void>;
  finish(result: unknown): void;
}

type WidgetState = { state: string; code?: string };

const runner = (
  globalThis as unknown as { __tilecastConformanceRunner: Runner }
).__tilecastConformanceRunner;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const notes: string[] = [];

function stage(): HTMLElement {
  const element = document.createElement("div");
  element.id = "tc-security-stage";
  element.style.cssText =
    "position:fixed;inset:0;z-index:2147483000;background:#111;display:flex;flex-direction:column;gap:8px;padding:8px";
  document.body.appendChild(element);
  return element;
}

async function mountWidget(
  parent: HTMLElement,
  security: SecurityFixture,
  frameUrl: string,
  config: Record<string, unknown>,
  media: string | null,
): Promise<WidgetState> {
  const slot = document.createElement("div");
  slot.style.cssText = "width:960px;height:200px;flex:none";
  parent.appendChild(slot);
  const states: WidgetState[] = [];
  new SandboxedWidgetExecutor().mount(slot, {
    component: { type: "acme.security.probe", version: 1, config },
    resources: fixtureResources(
      media ? { media: { "asset/variant": media } } : {},
    ),
    context: createTestContext({ mode: "playback" }),
    onState: (state: WidgetState) => states.push(state),
    embedding: "hosted",
    frameUrl,
    frameSandbox: security.frameSandbox,
    declared: {
      dataSources: [],
      media: media ? [{ assetId: "asset", variantId: "variant" }] : [],
    },
  } as unknown as Parameters<SandboxedWidgetExecutor["mount"]>[1]);
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    // The first settled report is the frame's own; a later error is the
    // executor retiring a frame that navigated after it reported.
    const settled = states.find((state) => state.state !== "pending");
    if (settled) return settled;
    await wait(100);
  }
  return states.at(-1) ?? { state: "none" };
}

async function runWidget(parent: HTMLElement, security: SecurityFixture) {
  const before = location.href;
  const widget = await mountWidget(
    parent,
    security,
    security.widget.frame,
    {
      canary: security.canary.widget,
      mediaAssetId: "asset",
      mediaVariantId: "variant",
      navigate: true,
    },
    security.widget.media,
  );
  await wait(security.observationMs);
  const locationKept = location.href === before;
  // Positive control: the same bytes behind the weakened test policy.
  await mountWidget(
    parent,
    security,
    security.widget.control,
    { canary: security.canary.widgetControl, navigate: false },
    null,
  );
  await wait(security.observationMs);
  return { ...widget, locationKept };
}

async function runPlugin(parent: HTMLElement, security: SecurityFixture) {
  const before = location.href;
  const diagnostics: string[] = [];
  const host = new RuntimeSurfaceHost({
    clock: browserClock(),
    animationScale: 1,
    reducedMotion: () => true,
    mediaUrl: () => "",
    stage: () => null,
    diagnostic: (id: string, message: string) =>
      diagnostics.push(`${id}: ${message}`),
    externalPluginFrames: true,
    externalFrameSandbox: security.frameSandbox,
  } as unknown as ConstructorParameters<typeof RuntimeSurfaceHost>[0]);
  parent.appendChild(host.element);
  const entry = (
    nested: string,
    sha256: string,
    state: Record<string, unknown>,
  ) => ({
    id: `acme.security.${nested}`,
    type: "external_plugin",
    version: 1,
    definitionVersion: 1,
    package: {
      packageId: "acme.security",
      packageDigest: `sha256:${sha256}`,
      contributionId: `acme.security.${nested}`,
      frame: {
        sha256,
        fileSize: 1,
        downloadPath: `/api/v1/player/packages/acme.security/plugins/${nested}/frame`,
      },
    },
    runtime: { tier: "live", surfaces: ["strip.bottom", "strip.top"] },
    state,
    validUntil: new Date(Date.now() + 240_000).toISOString(),
  });
  const binding = (uri: string, sha256: string) => ({
    packageId: "acme.security",
    packageDigest: `sha256:${sha256}`,
    frameDigest: sha256,
    uri,
  });
  const set = (entries: unknown[], bindings: unknown[]) =>
    (
      host as unknown as {
        setEntries(
          entries: unknown[],
          offset: number,
          bindings: unknown[],
        ): void;
      }
    ).setEntries(entries, 0, bindings);
  const holder = (slot: string) =>
    (
      host.describe().surfaces as Record<string, { plugin: string } | undefined>
    )[slot]?.plugin ?? null;
  const waitFor = async (check: () => boolean, ms = 20_000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (check()) return true;
      await wait(100);
    }
    return false;
  };
  // Loads counted from the moment the surface host created the iframe, so
  // a navigation is a second load of the same element.
  const watch = (id: string) => {
    const frame = host.element.querySelector<HTMLIFrameElement>(
      `[data-plugin="${id}"] iframe`,
    );
    const counter = { frame, loads: 0 };
    frame?.addEventListener("load", () => (counter.loads += 1));
    return counter;
  };
  const base = {
    canary: security.canary.plugin,
    widgetMedia: security.plugin.widgetMedia,
  };
  const probeId = "acme.security.probe";
  const probeBinding = binding(security.plugin.frame, security.plugin.sha256);

  // Phase 1: contained execution, then a state change that the same
  // document answers by moving its claim, with no new load.
  set(
    [
      entry("probe", security.plugin.sha256, {
        ...base,
        slot: "strip.bottom",
        label: "first",
      }),
    ],
    [probeBinding],
  );
  const probe = watch(probeId);
  const claimed = await waitFor(() => holder("strip.bottom") === probeId);
  await wait(security.observationMs);
  const loadsBefore = probe.loads;
  set(
    [
      entry("probe", security.plugin.sha256, {
        ...base,
        slot: "strip.top",
        label: "second",
      }),
    ],
    [probeBinding],
  );
  const moved = await waitFor(() => holder("strip.top") === probeId, 10_000);
  const current = host.element.querySelector(
    `[data-plugin="${probeId}"] iframe`,
  );
  const sameFrameUpdate =
    moved &&
    probe.frame !== null &&
    current === probe.frame &&
    probe.frame.isConnected &&
    probe.loads === loadsBefore;
  notes.push(
    `plugin claim moved ${moved}, loads ${loadsBefore} then ${probe.loads}`,
  );

  // Phase 2: a second surface navigates itself. The first keeps its slot
  // and the Runtime document stays where it is. Either the host refuses the
  // navigation (no second load) or the surface host retires the frame.
  const navigatorId = "acme.security.navigator";
  set(
    [
      entry("probe", security.plugin.sha256, {
        ...base,
        slot: "strip.top",
        label: "second",
      }),
      entry("navigator", security.plugin.sha256, {
        ...base,
        slot: "strip.bottom",
        label: "navigator",
        navigate: true,
      }),
    ],
    [probeBinding],
  );
  const navigator = watch(navigatorId);
  await wait(security.observationMs + 2000);
  const probeKept = holder("strip.top") === probeId;
  const navigatorLoads = navigator.loads;
  const navigatorRetired = holder("strip.bottom") !== navigatorId;
  const navigationRefused =
    location.href === before &&
    probeKept &&
    (navigatorLoads <= 1 || navigatorRetired);
  notes.push(
    `navigator loads ${navigatorLoads}, retired ${navigatorRetired}, probe kept ${probeKept}`,
    ...diagnostics.map((line) => `diagnostic: ${line}`),
  );

  // Phase 3: positive control behind the weakened Plugin policy.
  set([], []);
  set(
    [
      entry("control", security.plugin.controlSha256, {
        ...base,
        canary: security.canary.pluginControl,
        slot: "strip.bottom",
        label: "control",
      }),
    ],
    [binding(security.plugin.control, security.plugin.controlSha256)],
  );
  await wait(security.observationMs);
  set([], []);
  return { claimed, sameFrameUpdate, navigationRefused };
}

async function main() {
  const security = runner.fixture.security;
  const parent = stage();
  let widget: unknown = null;
  let plugin: unknown = null;
  try {
    widget = await runWidget(parent, security);
  } catch (error) {
    notes.push(`widget phase failed: ${String(error)}`);
  }
  try {
    plugin = await runPlugin(parent, security);
  } catch (error) {
    notes.push(`plugin phase failed: ${String(error)}`);
  }
  try {
    await runner.snapshot("security");
  } catch (error) {
    notes.push(`snapshot failed: ${String(error)}`);
  }
  runner.finish({ widget, plugin, notes, userAgent: navigator.userAgent });
}

if (document.readyState === "loading")
  addEventListener("DOMContentLoaded", () => void main(), { once: true });
else void main();
