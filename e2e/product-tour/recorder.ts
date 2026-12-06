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

// A replay has no focus and no native control state, so the recording carries
// them as attributes the adapters below maintain, and this sheet draws them
// the way Studio and the browser do: the focus ring of a text field, and the
// highlighted segment of a time field while it is typed into.
const replayState = `
input[data-tour-focus]:not([type=checkbox]):not([type=radio]):not([data-slot=command-input]), textarea[data-tour-focus] {
  border-color: var(--ring) !important;
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--ring) 50%, transparent) !important;
}
input[data-tour-segment=hour]::-webkit-datetime-edit-hour-field,
input[data-tour-segment=minute]::-webkit-datetime-edit-minute-field,
input[data-tour-segment=meridiem]::-webkit-datetime-edit-ampm-field {
  background-color: Highlight;
  color: HighlightText;
  border-radius: 2px;
}
[data-tour-live-source] { visibility: hidden; }`;

// The recorder runs from document start on every page, so it observes the
// fonts Studio registers through the FontFace API (library fonts in Layouts)
// while the page loads. startRecording then cuts the recording at a fresh
// full snapshot: only the chapter is replayed, with those fonts as CSS.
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
    sampling: { mousemove: 16, scroll: 16, media: 800 },
  });
  // rrweb follows the pointer with mousemove. When Studio cancels a
  // pointerdown, as the Layout canvas does to drag and resize, the browser
  // sends no mousemove until the button is released, and the replayed cursor
  // would stand still while the layer moves. Those pointer moves are recorded
  // as rrweb mouse samples here.
  let mouseMoves = false;
  let last = 0;
  document.addEventListener("pointerdown", () => (mouseMoves = false), true);
  document.addEventListener("mousemove", () => (mouseMoves = true), true);
  document.addEventListener("pointermove", (event) => {
    if (mouseMoves || !event.buttons || event.pointerType !== "mouse") return;
    const now = Date.now();
    if (now - last < 16) return;
    last = now;
    window.__tourEvents.push({
      type: 3,
      timestamp: now,
      data: {
        source: 1,
        positions: [{
          x: event.clientX,
          y: event.clientY,
          id: window.rrwebRecord.record.mirror.getId(event.target),
          timeOffset: 0,
        }],
      },
    });
  }, true);
})();`;

export async function installRecorder(page: Page) {
  await page.addInitScript({ content: recorderInit });
}

/** Marks the chapter start on a settled page; everything after is replayed. */
export async function startRecording(page: Page) {
  await page.evaluate((css) => {
    const record = window.rrwebRecord.record as unknown as {
      takeFullSnapshot: (checkout?: boolean) => void;
    };
    (window as unknown as { __tourMark: number }).__tourMark =
      window.__tourEvents.length;
    const sheet = document.createElement("style");
    sheet.setAttribute("data-tour-replay-state", "");
    sheet.textContent = css;
    document.head.append(sheet);
    // rrweb replays a registered font by adding a FontFace of the host page to
    // the replay frame. Chromium can load it without laying the text out again,
    // so the replay keeps the fallback font. An @font-face rule in the snapshot
    // belongs to the frame and has no such race.
    const fonts = document.createElement("style");
    fonts.setAttribute("data-tour-fonts", "");
    fonts.textContent = (
      window.__tourEvents as {
        type: number;
        data: {
          source?: number;
          family?: string;
          fontSource?: string;
          descriptors?: { weight?: string; style?: string };
        };
      }[]
    )
      .filter((event) => event.type === 3 && event.data.source === 10)
      .map(({ data }) => {
        const source = data.fontSource?.replace(
          /url\((["']?)\//g,
          `url($1${location.origin}/`,
        );
        return `@font-face { font-family: "${data.family}"; src: ${source}; font-weight: ${data.descriptors?.weight ?? "400"}; font-style: ${data.descriptors?.style ?? "normal"}; font-display: block; }`;
      })
      .join("\n");
    document.head.append(fonts);
    // Focus is not part of the DOM, so it is mirrored into one.
    const field = (target: EventTarget | null) =>
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement
        ? target
        : null;
    document.addEventListener("focusin", (event) =>
      field(event.target)?.setAttribute("data-tour-focus", ""),
    );
    document.addEventListener("focusout", (event) => {
      field(event.target)?.removeAttribute("data-tour-focus");
      field(event.target)?.removeAttribute("data-tour-segment");
    });
    record.takeFullSnapshot(true);
    // Watch Live streams multipart JPEG into an <img>, which a DOM recording
    // cannot carry. This adapter mirrors the stream into a positioned copy a
    // few times a second; the mirror's frames become ordinary images.
    // The stream's own image has no source in the replay, so it is hidden
    // there, and the first frame is mirrored at once so it fades in with
    // Studio's own transition.
    const canvas = document.createElement("canvas");
    const mirrorFrames = (firstOnly: boolean) => {
      for (const stream of document.querySelectorAll<HTMLImageElement>(
        'img[src*="/live-stream/"]',
      )) {
        if (!stream.complete || !stream.naturalWidth || !stream.offsetParent)
          continue;
        let mirror = stream.nextElementSibling as HTMLImageElement | null;
        if (mirror?.hasAttribute("data-tour-live-frame") && firstOnly) continue;
        if (!mirror?.hasAttribute("data-tour-live-frame")) {
          stream.setAttribute("data-tour-live-source", "");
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
    };
    window.setInterval(() => mirrorFrames(false), 300);
    window.setInterval(() => mirrorFrames(true), 40);
  }, replayState);
}

type RecordedEvent = {
  type: number;
  timestamp: number;
  data: { source?: number };
};

export async function stopRecording(page: Page): Promise<unknown[]> {
  const { events, mark } = await page.evaluate(() => {
    // A replay ends at its last event, so a closing pause needs one of its own.
    const record = window.rrwebRecord.record as unknown as {
      addCustomEvent: (tag: string, payload: unknown) => void;
    };
    record.addCustomEvent("tour-end", null);
    window.__tourStop?.();
    return {
      events: window.__tourEvents as RecordedEvent[],
      mark: (window as unknown as { __tourMark: number }).__tourMark,
    };
  });
  const chapter = events.slice(mark);
  if (chapter[0]?.type !== 4 || chapter[1]?.type !== 2)
    throw new Error("The chapter does not start with a full snapshot.");
  return smoothPointer(smoothScrolls(paceEntrances(chapter)));
}

type Sample = { x: number; y: number; id: number; at: number };

/**
 * Prepares the pointer for a replay that draws the cursor exactly at each
 * sample, with no transition, so the cursor stays on a layer it drags.
 *
 * While a button is held, the recording browser draws the dragged layer
 * about every other pointer sample. The sample each redraw shows is moved to
 * the time of that redraw and the samples in between are dropped, so cursor
 * and layer change in the same replay frame. Elsewhere, two samples of one
 * motion that are more than a frame apart get samples a frame apart between
 * them, so the cursor moves on every display frame.
 */
export function smoothPointer<T extends RecordedEvent>(events: T[]): T[] {
  type Data = {
    source?: number;
    type?: number;
    positions?: { x: number; y: number; id: number; timeOffset: number }[];
  };
  const data = (event: RecordedEvent) => event.data as Data;
  const isPointer = (event: RecordedEvent) =>
    event.type === 3 && data(event).source === 1;
  const samples: Sample[] = events
    .filter(isPointer)
    .flatMap((event) =>
      (data(event).positions ?? []).map(({ x, y, id, timeOffset }) => ({
        x,
        y,
        id,
        at: event.timestamp + timeOffset,
      })),
    )
    .sort((a, b) => a.at - b.at);
  const rest = events.filter((event) => !isPointer(event));
  // rrweb records MouseDown (1) and MouseUp (0) from pointer events, so a
  // press is known even where Studio cancels the compatibility mouse events.
  const presses: [number, number][] = [];
  let down: number | null = null;
  for (const event of rest) {
    if (event.type !== 3 || data(event).source !== 2) continue;
    if (data(event).type === 1) down = event.timestamp;
    if (data(event).type === 0 && down !== null) {
      presses.push([down, event.timestamp]);
      down = null;
    }
  }
  const pressed = (at: number) => presses.some(([a, b]) => at > a && at < b);
  const redraws = rest
    .filter((event) => event.type === 3 && data(event).source === 0)
    .map((event) => event.timestamp)
    .sort((a, b) => a - b);
  const nextRedraw = (at: number) => redraws.find((time) => time >= at);

  const timed: Sample[] = [];
  samples.forEach((sample, index) => {
    if (!pressed(sample.at)) return timed.push(sample);
    const redraw = nextRedraw(sample.at);
    if (redraw === undefined || redraw - sample.at > 24)
      return timed.push(sample);
    const next = samples[index + 1];
    if (next && next.at <= redraw) return;
    timed.push({ ...sample, at: redraw });
  });

  const result: Sample[] = [];
  timed.forEach((sample, index) => {
    const previous = timed[index - 1];
    const gap = previous ? sample.at - previous.at : 0;
    if (
      previous &&
      gap > 20 &&
      gap <= 60 &&
      !(pressed(previous.at) && pressed(sample.at))
    ) {
      const steps = Math.round(gap / 16);
      for (let step = 1; step < steps; step++) {
        const f = step / steps;
        result.push({
          x: Math.round(previous.x + (sample.x - previous.x) * f),
          y: Math.round(previous.y + (sample.y - previous.y) * f),
          id: sample.id,
          at: previous.at + gap * f,
        });
      }
    }
    result.push(sample);
  });

  // rrweb's other events keep the order they were recorded in; each pointer
  // sample goes after the events up to its time, and the replay orders by time.
  // A batch can hold samples from just before the chapter's full snapshot,
  // which open the chapter at the snapshot's time.
  const merged = [...rest];
  const opening = merged[1]?.timestamp ?? 0;
  for (const sample of result) {
    sample.at = Math.max(sample.at, opening);
    let index = merged.length;
    while (index > 2 && merged[index - 1].timestamp > sample.at) index--;
    merged.splice(index, 0, {
      type: 3,
      timestamp: sample.at,
      data: {
        source: 1,
        positions: [{ x: sample.x, y: sample.y, id: sample.id, timeOffset: 0 }],
      },
    } as unknown as T);
  }
  return merged;
}

type ScrollEvent = RecordedEvent & {
  data: { source?: number; id?: number; x: number; y: number };
};

/**
 * The page reports scrolling once per rendered frame, which in the recording
 * browser is about every 33 ms. Between two samples of the same scroll that
 * are close in time, a sample is added halfway, so the replay, which sets
 * each recorded position exactly, moves on every display frame.
 */
export function smoothScrolls<T extends RecordedEvent>(events: T[]): T[] {
  const scroll = (event: RecordedEvent): event is ScrollEvent & T =>
    event.type === 3 && event.data.source === 3;
  const result: T[] = [];
  const last = new Map<number, ScrollEvent>();
  for (const event of events) {
    if (scroll(event) && event.data.id !== undefined) {
      const previous = last.get(event.data.id);
      const gap = previous ? event.timestamp - previous.timestamp : 0;
      if (previous && gap > 20 && gap <= 60) {
        const midpoint = {
          ...event,
          timestamp: previous.timestamp + gap / 2,
          data: {
            ...event.data,
            x: Math.round((previous.data.x + event.data.x) / 2),
            y: Math.round((previous.data.y + event.data.y) / 2),
          },
        };
        // Only the new sample moves into time order; rrweb's own events
        // keep the order they were recorded in.
        let index = result.length;
        while (index > 0 && result[index - 1].timestamp > midpoint.timestamp)
          index--;
        result.splice(index, 0, midpoint);
      }
      last.set(event.data.id, event);
    }
    result.push(event);
  }
  return result;
}

type MutationEvent = RecordedEvent & {
  data: { source?: number; attributes?: { attributes: object }[] };
};

// The minimum time a popup's starting style stays on screen in the replay.
const entranceFrame = 48;

/**
 * Studio's popups and dialogs animate in from a starting style that is
 * removed on the next frame. The replay applies events that arrive within one
 * frame together, so it would paint only the end state. Each removal is moved
 * to at least three frames after the event before it, and everything after it
 * moves by the same amount, so the entrance plays as it did in Studio.
 */
export function paceEntrances<T extends RecordedEvent>(events: T[]): T[] {
  let shift = 0;
  return events.map((event, index) => {
    if (index === 0) return event;
    let timestamp = event.timestamp + shift;
    const previous = events[index - 1].timestamp + shift;
    const mutation = event as unknown as MutationEvent;
    const entrance =
      event.type === 3 &&
      mutation.data.source === 0 &&
      (mutation.data.attributes ?? []).some(
        (change) =>
          "data-starting-style" in change.attributes &&
          (change.attributes as Record<string, unknown>)[
            "data-starting-style"
          ] === null,
      );
    if (entrance && timestamp - previous < entranceFrame) {
      shift += entranceFrame - (timestamp - previous);
      timestamp = previous + entranceFrame;
    }
    return timestamp === event.timestamp ? event : { ...event, timestamp };
  });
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
