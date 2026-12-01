// Plays the homepage product tour: recorded Tilecast Studio sessions replayed
// with rrweb in a sandboxed, script-free iframe. The replay runtime and each
// recording load only when the tour is on screen; until then, and whenever a
// recording cannot play, the chapter's poster is the tour.

type Theme = "light" | "dark";
type Chapter = { id: string; recordings: Record<Theme, string>; durations: Record<Theme, number> };
type Manifest = { viewport: { width: number; height: number }; chapters: Chapter[] };
type Replayer = {
  play(offset?: number): void;
  pause(offset?: number): void;
  destroy(): void;
  getCurrentTime(): number;
  getMetaData(): { totalTime: number };
  on(event: string, handler: () => void): void;
};
type ReplayModule = { Replayer: new (events: unknown[], options: Record<string, unknown>) => Replayer };

const base = "/product-tour/";

export function createTour(root: HTMLElement) {
  const tabs = [...root.querySelectorAll<HTMLButtonElement>("[data-tab]")];
  const panel = root.querySelector<HTMLElement>("#tour-panel")!;
  const stage = root.querySelector<HTMLElement>("[data-stage]")!;
  const host = root.querySelector<HTMLElement>("[data-replay]")!;
  const play = root.querySelector<HTMLButtonElement>("[data-play]")!;
  const posters = [...root.querySelectorAll<HTMLElement>("[data-poster]")];
  const descriptions = [...root.querySelectorAll<HTMLElement>("[data-description]")];
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const manifestUrl = root.dataset.manifest;

  let index = 0;
  let playing = !motion.matches;
  let visible = false;
  let started = false;
  let running = false;
  let token = 0;
  let manifest: Manifest | null = null;
  let current: { replayer: Replayer; frame: HTMLElement; duration: number } | null = null;
  let replayModule: Promise<ReplayModule> | null = null;
  const recordings = new Map<string, Promise<unknown[]>>();

  const theme = (): Theme => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");

  function syncPosterTheme() {
    const media = theme() === "dark" ? "all" : "not all";
    root.querySelectorAll<HTMLSourceElement>("[data-dark-source]").forEach((source) => (source.media = media));
  }

  function loadReplay() {
    replayModule ??= import("@rrweb/replay").then((module) => module as unknown as ReplayModule);
    return replayModule;
  }

  function recording(chapter: Chapter, which: Theme = theme()) {
    const url = base + chapter.recordings[which];
    if (!recordings.has(url)) {
      const request = fetch(url).then((response) => {
        if (!response.ok) throw new Error(`${url} returned ${response.status}`);
        return response.json() as Promise<unknown[]>;
      });
      request.catch(() => recordings.delete(url));
      recordings.set(url, request);
    }
    return recordings.get(url)!;
  }

  function scale(frame: HTMLElement) {
    const wrapper = frame.querySelector<HTMLElement>(".replayer-wrapper");
    if (wrapper && manifest) wrapper.style.transform = `scale(${stage.clientWidth / manifest.viewport.width})`;
  }

  function renderControls() {
    tabs.forEach((tab, i) => {
      tab.setAttribute("aria-selected", String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      if (i !== index) tab.style.setProperty("--progress", "0");
    });
    posters.forEach((poster, i) => (poster.hidden = i !== index));
    descriptions.forEach((description, i) => (description.hidden = i !== index));
    panel.setAttribute("aria-labelledby", tabs[index].id);
    play.setAttribute("aria-label", playing ? "Pause product tour" : "Play product tour");
    play.querySelector("[data-pause-icon]")!.toggleAttribute("data-icon-hidden", !playing);
    play.querySelector("[data-play-icon]")!.toggleAttribute("data-icon-hidden", playing);
  }

  function shouldRun() {
    return playing && visible && !document.hidden;
  }

  function refresh() {
    if (!current) return;
    if (shouldRun() && !running) {
      current.replayer.play(current.replayer.getCurrentTime());
      running = true;
    } else if (!shouldRun() && running) {
      current.replayer.pause();
      running = false;
    }
  }

  // Mounts a chapter at an offset. A newer request wins: every await checks
  // the token, so rapid switching never stacks replays.
  async function show(next: number, offset = 0) {
    const request = ++token;
    index = next;
    renderControls();
    if (!manifest) return;
    const chapter = manifest.chapters[index];
    try {
      const [module, events] = await Promise.all([loadReplay(), recording(chapter)]);
      if (request !== token) return;
      const frame = document.createElement("div");
      frame.className = "tour-frame";
      host.append(frame);
      const replayer = new module.Replayer(events, {
        root: frame, mouseTail: false, triggerFocus: false, pauseAnimation: true, skipInactive: false, showWarning: false, UNSAFE_replayCanvas: false,
      });
      replayer.on("finish", () => {
        if (request === token && playing) void show((index + 1) % tabs.length);
      });
      scale(frame);
      replayer.pause(offset);
      const previous = current;
      current = { replayer, frame, duration: Math.max(1, replayer.getMetaData().totalTime) };
      running = false;
      refresh();
      requestAnimationFrame(() => frame.setAttribute("data-ready", ""));
      // The new frame fades in over the old one, which then goes away.
      window.setTimeout(() => {
        previous?.replayer.destroy();
        previous?.frame.remove();
      }, 320);
      // The next chapter is usually watched next.
      void recording(manifest.chapters[(index + 1) % manifest.chapters.length]).catch(() => undefined);
    } catch (error) {
      // The poster stays; the tour remains a still overview of Studio.
      root.dataset.tourState = "unavailable";
      console.warn("Product tour replay is unavailable.", error);
    }
  }

  function tick() {
    if (current && visible) {
      const progress = Math.min(1, current.replayer.getCurrentTime() / current.duration);
      tabs[index].style.setProperty("--progress", String(progress));
    }
    requestAnimationFrame(tick);
  }

  async function start() {
    if (started || !manifestUrl) return;
    started = true;
    try {
      const response = await fetch(manifestUrl);
      if (!response.ok) throw new Error(`manifest returned ${response.status}`);
      manifest = (await response.json()) as Manifest;
    } catch {
      root.dataset.tourState = "unavailable";
      return;
    }
    play.hidden = false;
    requestAnimationFrame(tick);
    await show(index);
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => void show(i));
    tab.addEventListener("keydown", (event) => {
      const next = event.key === "ArrowRight" ? (i + 1) % tabs.length
        : event.key === "ArrowLeft" ? (i + tabs.length - 1) % tabs.length
        : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
      if (next < 0) return;
      event.preventDefault();
      tabs[next].focus();
      void show(next);
    });
  });
  play.addEventListener("click", () => {
    playing = !playing;
    renderControls();
    if (playing && current && current.replayer.getCurrentTime() >= current.duration) void show(index);
    else refresh();
  });
  motion.addEventListener("change", () => {
    if (motion.matches) playing = false;
    renderControls();
    refresh();
  });
  document.addEventListener("visibilitychange", refresh);
  new ResizeObserver(() => host.querySelectorAll<HTMLElement>(".tour-frame").forEach(scale)).observe(stage);
  new MutationObserver(() => {
    syncPosterTheme();
    // Each Studio theme has its own recording; continue at the same moment.
    if (current) void show(index, current.replayer.getCurrentTime());
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) void start();
    refresh();
  }, { threshold: 0.25 }).observe(stage);

  syncPosterTheme();
  renderControls();
}
