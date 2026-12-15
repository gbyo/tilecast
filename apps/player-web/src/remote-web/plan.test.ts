import { describe, expect, it } from "vitest";
import type {
  RemoteWebPageContentV1,
  RemoteWebYouTubeContentV1,
} from "@tilecast/player-runtime/host-contract";
import {
  BAD_CONTENT,
  UNSUPPORTED_DATA_POLICY,
  UNSUPPORTED_SCROLL,
  UNSUPPORTED_USER_AGENT,
  containerResponse,
  planSurface,
  validFramePlan,
  validFrameSource,
} from "./plan";
import { RemoteWebContainers, CONTAINER_TTL_MS } from "./containers";

const TOKEN = "0123456789abcdef0123456789abcdef";
const ORIGIN = "https://tilecast.example";
const both = { credentialless: true };

const page = (
  overrides: Partial<RemoteWebPageContentV1> = {},
): RemoteWebPageContentV1 => ({
  kind: "page",
  url: "https://board.example.org/today",
  allowedHosts: ["cdn.example.org"],
  javascriptEnabled: true,
  domStorageEnabled: true,
  cookiePolicy: "first_party",
  userAgent: "",
  zoomPercent: 100,
  scrollX: 0,
  scrollY: 0,
  backgroundColor: "#101010",
  ...overrides,
});

const youtube = (
  overrides: Partial<RemoteWebYouTubeContentV1> = {},
): RemoteWebYouTubeContentV1 => ({
  kind: "youtube",
  videoId: "dQw4w9WgXcQ",
  playlistId: null,
  startSeconds: 0,
  endSeconds: null,
  loop: false,
  muted: false,
  volume: 70,
  captions: false,
  captionLanguage: "",
  controls: false,
  ...overrides,
});

describe("remote web plans", () => {
  it("confines a page to its exact hosts with a sandbox that never grants escape", () => {
    const planned = planSurface({ content: page() }, TOKEN, ORIGIN, both);
    expect(planned).toEqual({
      ok: true,
      plan: {
        kind: "page",
        token: TOKEN,
        src: "https://board.example.org/today",
        sandbox: "allow-scripts allow-same-origin allow-forms",
        credentialless: true,
        zoomPercent: 100,
        background: "#101010",
      },
      frameSources: ["https://board.example.org", "https://cdn.example.org"],
    });
  });

  it("maps scripting, storage and cookie settings onto enforceable frame attributes", () => {
    const strict = planSurface(
      { content: page({ javascriptEnabled: false, domStorageEnabled: false }) },
      TOKEN,
      ORIGIN,
      both,
    );
    expect(
      strict.ok && strict.plan.kind === "page" && strict.plan.sandbox,
    ).toBe("allow-forms");
    const open = planSurface(
      { content: page({ cookiePolicy: "first_and_third_party" }) },
      TOKEN,
      ORIGIN,
      { credentialless: false },
    );
    expect(
      open.ok && open.plan.kind === "page" && open.plan.credentialless,
    ).toBe(false);
  });

  it("refuses what a browser cannot enforce instead of weakening it", () => {
    const refused = (content: RemoteWebPageContentV1, features = both) => {
      const planned = planSurface({ content }, TOKEN, ORIGIN, features);
      return planned.ok ? "ok" : planned.code;
    };
    expect(refused(page(), { credentialless: false })).toBe(
      UNSUPPORTED_DATA_POLICY,
    );
    expect(
      refused(page({ cookiePolicy: "disabled" }), { credentialless: false }),
    ).toBe(UNSUPPORTED_DATA_POLICY);
    expect(refused(page({ userAgent: "Signage/1" }))).toBe(
      UNSUPPORTED_USER_AGENT,
    );
    expect(refused(page({ scrollY: 40 }))).toBe(UNSUPPORTED_SCROLL);
  });

  it("refuses anything that could widen or break the frame policy", () => {
    for (const content of [
      page({ url: "javascript:alert(1)" }),
      page({ url: "https://user:pw@board.example.org/" }),
      page({ url: "https://board.example.org:8443/" }),
      page({ url: "https://exa mple.org/" }),
      page({ allowedHosts: ["*.example.org"] }),
      page({ allowedHosts: ["example.org; script-src *"] }),
      page({ allowedHosts: ["example.org https:"] }),
      page({ zoomPercent: 2000 }),
    ]) {
      const planned = planSurface({ content }, TOKEN, ORIGIN, both);
      expect(planned).toEqual({ ok: false, code: BAD_CONTENT });
    }
  });

  it("builds a YouTube embed with the documented API parameters and this origin", () => {
    const planned = planSurface(
      { content: youtube({ loop: true, startSeconds: 5, endSeconds: 60 }) },
      TOKEN,
      ORIGIN,
      both,
    );
    if (!planned.ok || planned.plan.kind !== "youtube")
      throw new Error("refused");
    const src = new URL(planned.plan.src);
    expect(src.origin).toBe("https://www.youtube-nocookie.com");
    expect(src.pathname).toBe("/embed/dQw4w9WgXcQ");
    expect(Object.fromEntries(src.searchParams)).toMatchObject({
      enablejsapi: "1",
      origin: ORIGIN,
      autoplay: "0",
      mute: "1",
      start: "5",
      end: "60",
      loop: "1",
      playlist: "dQw4w9WgXcQ",
    });
    expect(planned.frameSources).toEqual([
      "https://www.youtube-nocookie.com",
      "https://www.youtube.com",
    ]);
  });

  it("refuses malformed YouTube identifiers", () => {
    for (const content of [
      youtube({ videoId: "short" }),
      youtube({ videoId: 'dQw4w9WgXcQ"><' }),
      youtube({ videoId: null }),
      youtube({ playlistId: "PL123" }),
      youtube({ startSeconds: 30, endSeconds: 10 }),
    ])
      expect(planSurface({ content }, TOKEN, ORIGIN, both).ok).toBe(false);
  });
});

describe("container documents", () => {
  it("serves the exact frame policy and never inline script", () => {
    const planned = planSurface({ content: page() }, TOKEN, ORIGIN, both);
    if (!planned.ok) throw new Error("refused");
    const { html, headers } = containerResponse(
      planned.plan,
      planned.frameSources,
    );
    expect(headers["Content-Security-Policy"]).toBe(
      "default-src 'none'; script-src 'self'; frame-src https://board.example.org https://cdn.example.org; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; object-src 'none'",
    );
    expect(headers["Referrer-Policy"]).toBe("no-referrer");
    expect(headers["Permissions-Policy"]).toContain("autoplay=(self)");
    expect(headers["Permissions-Policy"]).toContain("camera=()");
    expect(html).toContain('<script src="/player/remote-web.js"></script>');
    expect(html.match(/<script/g)).toHaveLength(2);
  });

  it("identifies the embedding origin to YouTube and delegates only to it", () => {
    const planned = planSurface({ content: youtube() }, TOKEN, ORIGIN, both);
    if (!planned.ok) throw new Error("refused");
    const { headers } = containerResponse(planned.plan, planned.frameSources);
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["Permissions-Policy"]).toContain(
      'autoplay=(self "https://www.youtube-nocookie.com")',
    );
  });

  it("cannot end its data block early", () => {
    const planned = planSurface(
      {
        content: page({
          url: "https://board.example.org/</script><script>x()</script>",
        }),
      },
      TOKEN,
      ORIGIN,
      both,
    );
    if (!planned.ok) throw new Error("refused");
    const { html } = containerResponse(planned.plan, planned.frameSources);
    expect(html.match(/<\/script>/g)).toHaveLength(2);
  });

  it("accepts only sources and plans this module produces", () => {
    expect(validFrameSource("https://cdn.example.org")).toBe(true);
    for (const bad of [
      "https:",
      "*",
      "https://*.x.org",
      "https://x.org/p",
      "https://x.org; script-src *",
    ])
      expect(validFrameSource(bad)).toBe(false);
    const planned = planSurface({ content: page() }, TOKEN, ORIGIN, both);
    if (!planned.ok) throw new Error("refused");
    expect(validFramePlan(planned.plan, TOKEN, planned.frameSources)).toBe(
      true,
    );
    expect(
      validFramePlan(planned.plan, "f".repeat(32), planned.frameSources),
    ).toBe(false);
    // The page's own host must be one of its sources.
    expect(
      validFramePlan(planned.plan, TOKEN, ["https://cdn.example.org"]),
    ).toBe(false);
    expect(
      validFramePlan(
        { ...planned.plan, sandbox: "allow-scripts allow-popups" },
        TOKEN,
        planned.frameSources,
      ),
    ).toBe(false);
    expect(
      validFramePlan(
        { ...planned.plan, extra: 1 },
        TOKEN,
        planned.frameSources,
      ),
    ).toBe(false);
    const video = planSurface({ content: youtube() }, TOKEN, ORIGIN, both);
    if (!video.ok) throw new Error("refused");
    expect(validFramePlan(video.plan, TOKEN, video.frameSources)).toBe(true);
    expect(
      validFramePlan(
        { ...video.plan, src: "https://evil.example/embed/x" },
        TOKEN,
        video.frameSources,
      ),
    ).toBe(false);
  });
});

describe("pending containers", () => {
  const registration = () => {
    const planned = planSurface({ content: page() }, TOKEN, ORIGIN, both);
    if (!planned.ok) throw new Error("refused");
    return {
      token: TOKEN,
      plan: planned.plan,
      frameSources: planned.frameSources,
    };
  };

  it("serves a registered container exactly once", async () => {
    const containers = new RemoteWebContainers(() => 0);
    expect(containers.register(registration())).toBe(true);
    expect(containers.register(registration())).toBe(false);
    const response = containers.take(`/player/remote-web/${TOKEN}`)!;
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Security-Policy")).toContain(
      "frame-src https://board.example.org https://cdn.example.org",
    );
    expect(await response.text()).toContain(TOKEN);
    expect(containers.take(`/player/remote-web/${TOKEN}`)).toBeNull();
  });

  it("forgets containers nobody requested and refuses tampered registrations", () => {
    let now = 0;
    const containers = new RemoteWebContainers(() => now);
    containers.register(registration());
    now = CONTAINER_TTL_MS;
    expect(containers.take(`/player/remote-web/${TOKEN}`)).toBeNull();
    expect(
      containers.register({ ...registration(), frameSources: ["https:"] }),
    ).toBe(false);
    expect(containers.register({ ...registration(), token: "../x" })).toBe(
      false,
    );
  });
});
