// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type {
  RemoteWebEventV1,
  RemoteWebSurfaceSpecV1,
} from "@tilecast/player-runtime/host-contract";
import { BrowserRemoteWeb, LIMIT_EXCEEDED, UNAVAILABLE } from "./host";
import { COMMAND_TYPE, EVENT_TYPE } from "./messages";
import { MAX_SURFACES, UNSUPPORTED_DATA_POLICY } from "./plan";

const ORIGIN = "https://tilecast.example";

function setup(register = vi.fn(async () => true), credentialless = true) {
  const target = new EventTarget();
  const win = {
    location: { origin: ORIGIN },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
  } as unknown as Window;
  const delivered: RemoteWebEventV1[] = [];
  const remote = new BrowserRemoteWeb(
    (event) => delivered.push(event),
    register,
    { credentialless },
    win,
  );
  const message = (data: unknown, source: unknown, origin = ORIGIN) =>
    target.dispatchEvent(
      new MessageEvent("message", {
        data,
        origin,
        source: source as MessageEventSource,
      }),
    );
  return { remote, members: remote.members(), delivered, message, register };
}

const spec = (
  surfaceId: string,
  url = "https://board.example.org/",
): RemoteWebSurfaceSpecV1 => ({
  surfaceId,
  content: {
    kind: "page",
    url,
    allowedHosts: [],
    javascriptEnabled: true,
    domStorageEnabled: true,
    cookiePolicy: "first_party",
    userAgent: "",
    zoomPercent: 100,
    scrollX: 0,
    scrollY: 0,
    backgroundColor: "#000",
  },
  viewport: { x: 0, y: 0, width: 640, height: 360, deviceScale: 1 },
  muted: true,
  visible: true,
});

const tokenOf = (uri: string) => uri.split("/").pop()!;

describe("Browser remote web host", () => {
  it("registers a single-use container and returns a frame target", async () => {
    const { members, register } = setup();
    const result = await members.create!(spec("rw-1"));
    if (!result.ok || result.target.kind !== "frame-uri")
      throw new Error("refused");
    expect(result.target.uri).toMatch(/^\/player\/remote-web\/[a-f0-9]{32}$/);
    const [token, plan, sources] = register.mock.calls[0]! as unknown as [
      string,
      { src: string },
      string[],
    ];
    expect(tokenOf(result.target.uri)).toBe(token);
    expect(plan.src).toBe("https://board.example.org/");
    expect(sources).toEqual(["https://board.example.org"]);
  });

  it("refuses what it cannot enforce, past its limit, or without the worker", async () => {
    expect(await setup(undefined, false).members.create!(spec("rw-1"))).toEqual(
      { ok: false, code: UNSUPPORTED_DATA_POLICY },
    );
    expect(
      await setup(vi.fn(async () => false)).members.create!(spec("rw-1")),
    ).toEqual({ ok: false, code: UNAVAILABLE });
    const { members } = setup();
    for (let i = 0; i < MAX_SURFACES; i++)
      expect((await members.create!(spec(`rw-${i}`))).ok).toBe(true);
    expect(await members.create!(spec("rw-x"))).toEqual({
      ok: false,
      code: LIMIT_EXCEEDED,
    });
  });

  it("binds a container on its first event and relays only its events", async () => {
    const { members, delivered, message } = setup();
    const result = await members.create!(spec("rw-1"));
    if (!result.ok || result.target.kind !== "frame-uri")
      throw new Error("refused");
    const token = tokenOf(result.target.uri);
    const container = { postMessage: vi.fn() };
    const intruder = { postMessage: vi.fn() };
    const event = (kind: string) => ({ type: EVENT_TYPE, token, kind });

    message(event("loaded"), intruder, "null");
    message({ ...event("loaded"), token: "f".repeat(32) }, intruder);
    expect(delivered).toEqual([]);

    message(event("stream-ready"), container);
    // The container learns the Runtime's state on binding.
    expect(container.postMessage.mock.calls).toEqual([
      [{ type: COMMAND_TYPE, token, command: "show" }, ORIGIN],
      [{ type: COMMAND_TYPE, token, command: "mute" }, ORIGIN],
    ]);
    message(event("loaded"), intruder);
    message(event("loaded"), container);
    expect(delivered).toEqual([
      { surfaceId: "rw-1", kind: "stream-ready" },
      { surfaceId: "rw-1", kind: "loaded" },
    ]);
    // A container that saw only a frame load says so; the qualifier belongs
    // to loads alone.
    message({ ...event("loaded"), presentation: "unverifiable" }, container);
    message({ ...event("failed"), presentation: "unverifiable" }, container);
    message({ ...event("loaded"), presentation: "verified" }, container);
    expect(delivered.splice(2)).toEqual([
      { surfaceId: "rw-1", kind: "loaded", presentation: "unverifiable" },
    ]);

    members.setMuted!("rw-1", false);
    members.reload!("rw-1");
    members.destroy!("rw-1");
    expect(
      container.postMessage.mock.calls.slice(2).map(([data]) => data.command),
    ).toEqual(["unmute", "reload", "dispose"]);
    message(event("loaded"), container);
    expect(delivered).toHaveLength(2);
  });
});
