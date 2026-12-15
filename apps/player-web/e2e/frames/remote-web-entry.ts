// Test-only bundle entry: the production Runtime remote web surface and port
// driven by the production Browser remote web provider and worker
// registration, exposed to the probe page as `TilecastRemoteWeb`.
import { RemoteWebPort } from "../../../../packages/player-runtime/src/remote-web/port.ts";
import { HostRemoteWebSurface } from "../../../../packages/player-runtime/src/surfaces/remote-web-surface.ts";
import { browserClock } from "../../../../packages/player-runtime/src/clock/scheduler.ts";
import type { RuntimeRemoteWebSpecV1 } from "../../../../packages/player-runtime/src/host/contract.ts";
import {
  BrowserRemoteWeb,
  workerRegistration,
} from "../../src/remote-web/host.ts";

export interface Mounted {
  events: string[];
  state: () => string;
  surfaceId: () => string | null;
  dispose(): void;
  activate(): void;
  reload(): void;
}

const clock = browserClock();
const events: Array<{
  surfaceId: string | null;
  kind: string;
  code?: string;
  presentation?: string;
}> = [];
let port: RemoteWebPort;
const remote = new BrowserRemoteWeb((event) => {
  events.push(event);
  port.receive(event);
}, workerRegistration());
port = new RemoteWebPort(remote.members(), clock);

export const delivered = events;
export const describe = () => ({
  host: remote.describe(),
  port: port.describe(),
});

export function mount(
  element: HTMLElement,
  spec: RuntimeRemoteWebSpecV1,
  audioEnabled = false,
): Mounted {
  const log: string[] = [];
  const sink = {
    ended: (source: string) => log.push(`ended:${source}`),
    failed: (message: string) => log.push(`failed:${message}`),
    resumed: () => undefined,
    evidence: (kind: string) => log.push(`evidence:${kind}`),
    websiteFailed: (reason: string, fallback: boolean) =>
      log.push(`website-failed:${reason}:${fallback}`),
    websiteRecovered: () => log.push("website-recovered"),
    fallbackShown: () => log.push("fallback-shown"),
    zoneFailed: () => undefined,
    widgetEmpty: () => undefined,
  };
  const surface = new HostRemoteWebSurface({
    spec,
    audioEnabled,
    port,
    env: { clock, sink, animationScale: 0 },
  });
  element.replaceChildren(surface.element);
  let state = "pending";
  // As the stage does: a surface is shown once it is ready.
  surface.prepare().then(
    (readiness) => {
      if (readiness?.unverifiable) log.push("readiness:unverifiable");
      state = "ready";
      void surface.activate();
    },
    (error: Error) => (state = `rejected:${error.message}`),
  );
  return {
    events: log,
    state: () => state,
    surfaceId: () => (surface.describe().surfaceId as string | null) ?? null,
    dispose: () => surface.dispose(),
    activate: () => void surface.activate(),
    reload: () => {
      const id = surface.describe().surfaceId as string | null;
      if (id) port.reload(id);
    },
  };
}
