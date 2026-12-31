/**
 * Bell Schedule's countdown bar: the period on now, the time to the next
 * bell, and what comes after it, over the content that already plays.
 *
 * It holds the bottom strip one step below the default priority, so a
 * Countdown Bar someone sets for a special event takes the strip.
 */
import { definePlayerPlugin } from "@tilecast/plugin-sdk/player";
import {
  element,
  setStyles,
  type SurfaceGrant,
} from "@tilecast/plugin-sdk/runtime";
import { barView, clockText, type BarState, type BarView } from "./bar";
import { arrive, beat, leave, RollingText } from "./motion";

export const TICK_MS = 1_000;
export const PRIORITY = -1;
/** The time left beats once a second this long before a bell. */
const LAST_SECONDS = 10_000;

function timeText(at: number, timeZone: string): string {
  const options = { hour: "numeric", minute: "2-digit" } as const;
  try {
    return new Intl.DateTimeFormat(undefined, { ...options, timeZone }).format(
      at,
    );
  } catch {
    // An old WebView may not know the zone. The Player's own is the best left.
    return new Intl.DateTimeFormat(undefined, options).format(at);
  }
}

export default definePlayerPlugin({
  id: "bell_schedule",
  services: {
    required: ["player.clock@1", "player.surface@1"],
    optional: [],
  },
  activate(context) {
    const clock = context.services["player.clock@1"];
    const surface = context.services["player.surface@1"];

    let states: BarState[] = [];
    let selected: { state: BarState; view: BarView } | null = null;
    let shown = false;
    /** The period and words on the bar, to move only what a bell changed. */
    let sign = "";
    let warned = false;

    const bar = element("div", "tc-bell-schedule");
    bar.setAttribute("role", "status");
    bar.setAttribute("aria-live", "off");
    const fill = element("span", "tc-bell-schedule__fill");
    fill.setAttribute("aria-hidden", "true");
    const now = element("span", "tc-bell-schedule__now");
    const name = element("span", "tc-bell-schedule__name");
    const words = element("span", "tc-bell-schedule__words");
    const value = element("span", "tc-bell-schedule__value");
    now.append(name, " ", words, " ", value);
    const next = element("span", "tc-bell-schedule__next");
    const nextLabel = element("span", "tc-bell-schedule__words");
    const nextName = element("span", "tc-bell-schedule__name");
    const nextTime = element("span", "tc-bell-schedule__words");
    next.append(nextLabel, " ", nextName, " ", nextTime);
    bar.append(fill, now, " ", next);

    const moves = () =>
      !surface.reducedMotion() && typeof bar.animate === "function";
    const time = new RollingText(value, { on: moves });

    // Without the copies that are on their way out.
    const describe = () =>
      shown
        ? `${now.textContent} ${next.textContent}`.replace(/\s+/g, " ").trim()
        : "";

    const draw = (grant: SurfaceGrant) => {
      const before = shown;
      shown = grant.shown.has("strip.bottom") && selected !== null;
      bar.classList.toggle("tc-bell-schedule--visible", shown);
      // The last text stays while the bar slides away.
      if (!selected) return;
      const { state, view } = selected;
      const key = `${view.name}\n${view.words}`;
      const appears = shown && !before;
      const rings = shown && before && key !== sign;
      const text = clockText(view.remainingMs);
      const ticks = text !== value.textContent;
      sign = key;
      if (rings && moves()) {
        leave(now, 0);
        leave(next, 40);
      }
      bar.classList.toggle("tc-bell-schedule--bell", rings);
      bar.classList.toggle("tc-bell-schedule--warning", view.warning);
      bar.classList.toggle("tc-bell-schedule--single", !state.showNext);
      name.textContent = view.name;
      words.textContent = view.words;
      time.set(text, appears || rings);
      nextLabel.textContent = view.next ? state.nextText : "";
      nextName.textContent = view.next?.name ?? "";
      nextTime.textContent = view.next
        ? timeText(view.next.startMs, state.timezone)
        : "";
      setStyles(fill, { width: `${view.fraction * 100}%` });
      setStyles(bar, {
        "--tc-bell-schedule-size": `${Math.min(110, Math.max(20, state.heightPx * 0.42))}px`,
      });
      if (moves() && (appears || rings)) {
        const delay = rings ? 160 : 200;
        arrive(now, delay);
        time.cascade(delay + 60);
        arrive(next, delay + 140);
      } else if (moves() && shown) {
        if (view.warning && !warned) beat(value, 1.22);
        else if (ticks && view.remainingMs <= LAST_SECONDS) beat(value, 1.12);
      }
      warned = view.warning;
    };

    const strip = surface.open("bar", draw, describe);
    strip?.container("strip.bottom").appendChild(bar);

    const evaluate = () => {
      const at = clock.now();
      selected = null;
      // A screen that two schools share shows the bell that rings first.
      for (const state of states) {
        const view = barView(state, at);
        if (view && (!selected || view.remainingMs < selected.view.remainingMs))
          selected = { state, view };
      }
      strip?.claim(
        selected
          ? [
              {
                slot: "strip.bottom",
                priority: PRIORITY,
                heightPx: selected.state.heightPx,
                displayMode: selected.state.displayMode,
              },
            ]
          : [],
      );
    };

    clock.every(TICK_MS, evaluate);
    return {
      stateChanged(entries) {
        states = entries
          .filter(
            (entry) =>
              entry.type === "bell_schedule_bar" && entry.version === 1,
          )
          .map((entry) => entry.state as unknown as BarState);
        evaluate();
      },
      describe,
    };
  },
});
