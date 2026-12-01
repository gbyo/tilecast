import { expect, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import sharp from "sharp";

// The browser build of the recorder, beside the package entry point.
const recorderSource = readFileSync(
  resolve(dirname(require.resolve("@rrweb/record")), "record.umd.min.cjs"),
  "utf8",
);

export const output = resolve(__dirname, "../../apps/docs/public/product-tour");
export const publicPath = "/product-tour";

// Only Demo Mode chrome differs from an ordinary Studio. The notice is hidden
// as it is in the documentation screenshots; status, data, and the preview
// frames' own "Demo simulation" label stay visible.
const demoChrome =
  '[data-testid="demo-mode-banner"], [data-testid="demo-badge"] { display: none !important; }';

declare global {
  interface Window {
    rrwebRecord: { record: (options: Record<string, unknown>) => () => void };
    __tourEvents: unknown[];
    __tourStop?: () => void;
  }
}

export async function hideDemoChrome(page: Page) {
  await page.addStyleTag({ content: demoChrome });
}

// The recorder runs from document start on every page, so it observes the
// fonts Studio registers through the FontFace API (library fonts in Layouts)
// while the page loads. startRecording then cuts the recording at a fresh
// full snapshot: only the chapter is replayed, with those fonts.
// The UMD bundle registers its global on `this`, which is the window here.
const recorderInit = `(function () {\n${recorderSource}\n}).call(window);
(() => {
  window.__tourEvents = [];
  window.__tourStop = window.rrwebRecord.record({
    emit: (event) => window.__tourEvents.push(event),
    inlineStylesheet: true,
    collectFonts: true,
    slimDOMOptions: "all",
    maskInputOptions: { password: true },
    sampling: { mousemove: 16, scroll: 50, input: "last", media: 800 },
  });
})();`;

export async function installRecorder(page: Page) {
  await page.addInitScript({ content: recorderInit });
}

/** Marks the chapter start on a settled page; everything after is replayed. */
export async function startRecording(page: Page) {
  await page.evaluate(() => {
    const record = window.rrwebRecord.record as unknown as {
      takeFullSnapshot: (checkout?: boolean) => void;
    };
    (window as unknown as { __tourMark: number }).__tourMark =
      window.__tourEvents.length;
    record.takeFullSnapshot(true);
    // Watch Live streams multipart JPEG into an <img>, which a DOM recording
    // cannot carry. This adapter mirrors the stream into a positioned copy a
    // few times a second; the mirror's frames become ordinary images.
    const canvas = document.createElement("canvas");
    window.setInterval(() => {
      for (const stream of document.querySelectorAll<HTMLImageElement>(
        'img[src*="/live-stream/"]',
      )) {
        if (!stream.complete || !stream.naturalWidth || !stream.offsetParent)
          continue;
        let mirror = stream.nextElementSibling as HTMLImageElement | null;
        if (!mirror?.hasAttribute("data-tour-live-frame")) {
          mirror = document.createElement("img");
          mirror.setAttribute("data-tour-live-frame", "");
          mirror.alt = "";
          stream.after(mirror);
        }
        Object.assign(mirror.style, {
          position: "absolute",
          pointerEvents: "none",
          objectFit: getComputedStyle(stream).objectFit,
          left: `${stream.offsetLeft}px`,
          top: `${stream.offsetTop}px`,
          width: `${stream.offsetWidth}px`,
          height: `${stream.offsetHeight}px`,
          borderRadius: getComputedStyle(stream).borderRadius,
        });
        canvas.width = stream.naturalWidth;
        canvas.height = stream.naturalHeight;
        canvas.getContext("2d")?.drawImage(stream, 0, 0);
        mirror.src = canvas.toDataURL("image/jpeg", 0.78);
      }
    }, 300);
  });
}

type RecordedEvent = {
  type: number;
  timestamp: number;
  data: { source?: number };
};

export async function stopRecording(page: Page): Promise<unknown[]> {
  const { events, mark } = await page.evaluate(() => {
    window.__tourStop?.();
    return {
      events: window.__tourEvents as RecordedEvent[],
      mark: (window as unknown as { __tourMark: number }).__tourMark,
    };
  });
  const chapter = events.slice(mark);
  const start = chapter[0].timestamp;
  // Font registrations from page load move to the chapter start.
  // Their relative sources become absolute so packaging localizes them.
  const origin = new URL(page.url()).origin;
  const fonts = events
    .slice(0, mark)
    .filter((event) => event.type === 3 && event.data.source === 10)
    .map((event) => {
      const data = event.data as { fontSource?: string };
      const fontSource = data.fontSource?.replace(
        /url\((["']?)\//g,
        `url($1${origin}/`,
      );
      return {
        ...event,
        timestamp: start,
        data: { ...event.data, fontSource },
      };
    });
  if (chapter[0]?.type !== 4 || chapter[1]?.type !== 2)
    throw new Error("The chapter does not start with a full snapshot.");
  return [chapter[0], chapter[1], ...fonts, ...chapter.slice(2)];
}

type Packaged = {
  file: string;
  duration: number;
  bytes: number;
  assets: string[];
};

/**
 * Makes a recording self-contained: every URL of the demo Server is
 * downloaded once with the recording session, optimized, stored under a
 * content hash, and rewritten to the docs site. Stream URLs are dropped (the
 * adapter's frames replace them), large inline frames become files, and the
 * result is audited for anything that could identify or authenticate.
 */
export async function packageRecording(
  page: Page,
  name: string,
  events: unknown[],
  secrets: string[],
): Promise<Packaged> {
  expect(events.length, "the recording has events").toBeGreaterThan(2);
  await mkdir(`${output}/assets`, { recursive: true });
  const origin = new URL(page.url()).origin;
  let json = JSON.stringify(events);
  const assets = new Set<string>();
  const store = async (data: Buffer, contentType: string) => {
    let body = data;
    let extension = extensionFor(contentType);
    if (
      /^image\/(jpeg|png|webp)/.test(contentType) &&
      data.length > 24 * 1024
    ) {
      body = await sharp(data)
        .resize({ width: 1600, withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
      extension = "webp";
    }
    const file = `${createHash("sha256").update(body).digest("hex").slice(0, 20)}.${extension}`;
    await writeFile(`${output}/assets/${file}`, body);
    assets.add(file);
    return `${publicPath}/assets/${file}`;
  };
  // Live frames from the adapter.
  const frames = [
    ...new Set(
      json.match(/data:image\/jpeg;base64,[A-Za-z0-9+/=]{2048,}/g) ?? [],
    ),
  ];
  for (const frame of frames) {
    json = json
      .split(frame)
      .join(
        await store(
          Buffer.from(frame.slice(frame.indexOf(",") + 1), "base64"),
          "image/jpeg",
        ),
      );
  }
  const pattern = new RegExp(
    `${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[^\\s"'()\\\\,]*`,
    "g",
  );
  const urls = [...new Set(json.match(pattern) ?? [])];
  const replacements = new Map<string, string>();
  for (const url of urls) {
    let replacement = "";
    // The Studio root itself (a base or canonical URL) carries no content.
    if (!/\/live-stream\//.test(url) && new URL(url).pathname !== "/") {
      const response = await page.request.get(url);
      expect(response.ok(), `${url} is available for the recording`).toBe(true);
      replacement = await store(
        await response.body(),
        response.headers()["content-type"] ?? "application/octet-stream",
      );
    }
    replacements.set(url, replacement);
  }
  // One pass over exact tokens, so a URL never rewrites part of a longer one.
  json = json.replace(pattern, (url) => replacements.get(url) ?? "");
  // Nothing of the installation may remain: no origin, no credentials.
  expect(json.includes(origin), "no demo Server URL remains").toBe(false);
  expect(json, "no device credential").not.toMatch(
    /tc_device_|Bearer\s|Pairing\s[A-Za-z0-9]/,
  );
  for (const secret of secrets.filter((value) => value.length >= 8)) {
    expect(json.includes(secret), "no session secret").toBe(false);
  }
  const file = `${name}.json`;
  await writeFile(`${output}/${file}`, json);
  const timestamps = (events as { timestamp: number }[]).map(
    (event) => event.timestamp,
  );
  return {
    file,
    duration: Math.max(...timestamps) - Math.min(...timestamps),
    bytes: json.length,
    assets: [...assets],
  };
}

function extensionFor(contentType: string) {
  const type = contentType.split(";")[0].trim();
  return (
    (
      {
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp",
        "image/svg+xml": "svg",
        "image/gif": "gif",
        "font/woff2": "woff2",
        "font/woff": "woff",
        "font/ttf": "ttf",
        "application/font-woff2": "woff2",
        "text/css": "css",
      } as Record<string, string>
    )[type] ?? "bin"
  );
}
