/**
 * Plays the entrance of a placement. The Runtime plays it when a Layout comes
 * on screen, and Studio when an author previews it.
 *
 * An entrance only ever covers the resting state of an element for a while. It
 * never writes that state, so content shows even when an animation is refused,
 * cancelled or cut short.
 */
import type { LayoutEntrance, LayoutShadow } from "./layout-effects";
import type { CanvasLength } from "./layout-primitive";

/** Leaves quickly and lands softly. */
const EASING = "cubic-bezier(0.16, 1, 0.3, 1)";
/** Each word is a layer of its own, so long text enters as one. */
const MAXIMUM_WORDS = 60;
/** How much of the duration one word takes. The rest spreads the words out. */
const WORD_SHARE = 0.6;
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;

export interface EntranceTarget {
  element: HTMLElement;
  entrance: LayoutEntrance;
  opacity: number;
  rotation?: number;
  shadow?: LayoutShadow | null;
  /** The element of a text. Its words are in one element inside it. */
  text?: HTMLElement | null;
}

export interface EntranceStage {
  length: CanvasLength;
  canvas: { width: number; height: number };
  /** Time before every entrance, for example while a transition runs. */
  delayMs?: number;
}

export interface RunningEntrance {
  /** Entrances start covered. This starts them. */
  play(): void;
  /** Shows the resting state now. Idempotent. */
  cancel(): void;
  readonly finished: Promise<void>;
}

/** How far a slide travels, in canvas units. */
export const entranceTravel = (canvas: { width: number; height: number }) =>
  Math.round(Math.min(canvas.width, canvas.height) * 0.08);

function boxKeyframes(
  { entrance, opacity, rotation, shadow }: EntranceTarget,
  { length, canvas }: EntranceStage,
): Keyframe[] {
  const turn = rotation ? ` rotate(${rotation}deg)` : "";
  const far = entranceTravel(canvas);
  const move = (x: number, y: number): Keyframe[] => [
    { opacity: 0, transform: `translate(${length(x)}, ${length(y)})${turn}` },
    { opacity, transform: `translate(${length(0)}, ${length(0)})${turn}` },
  ];
  switch (entrance.effect) {
    case "slide-up":
    case "words": // Text that cannot enter word by word.
      return move(0, far);
    case "slide-down":
      return move(0, -far);
    case "slide-left":
      return move(far, 0);
    case "slide-right":
      return move(-far, 0);
    case "zoom":
      return [
        { opacity: 0, transform: `scale(0.8)${turn}` },
        { opacity, transform: `scale(1)${turn}` },
      ];
    case "wipe": {
      // The clip leaves room for the shadow, which is outside the box.
      const room = shadow
        ? Math.max(Math.abs(shadow.x), Math.abs(shadow.y)) + shadow.blur * 2
        : 0;
      const out = `calc(-1 * ${length(room)})`;
      return [
        {
          clipPath: `inset(${out} calc(100% + ${length(room)}) ${out} ${out})`,
        },
        { clipPath: `inset(${out} ${out} ${out} ${out})` },
      ];
    }
    default:
      return [{ opacity: 0 }, { opacity }];
  }
}

/**
 * Shows a copy of the text with each word in its own element. The words
 * themselves stay in place unseen, so new content for them is never lost.
 */
function splitWords(
  text: HTMLElement,
): { words: HTMLElement[]; restore: () => void } | null {
  const source = text.firstElementChild as HTMLElement | null;
  if (!source) return null;
  const value = source.textContent ?? "";
  const parts = value.split(/(\s+)/);
  const count = parts.filter((part) => part.trim()).length;
  if (count < 2 || count > MAXIMUM_WORDS) return null;
  // Boxes of their own would put right-to-left words in the wrong order.
  const display = RIGHT_TO_LEFT.test(value) ? "inline" : "inline-block";
  const words: HTMLElement[] = [];
  const copy = text.ownerDocument.createElement("span");
  copy.append(
    ...parts.map((part) => {
      if (!part.trim()) return text.ownerDocument.createTextNode(part);
      const word = text.ownerDocument.createElement("span");
      word.textContent = part;
      word.style.display = display;
      words.push(word);
      return word;
    }),
  );
  source.style.display = "none";
  text.append(copy);
  return {
    words,
    restore: () => {
      copy.remove();
      source.style.removeProperty("display");
    },
  };
}

/** Covers the targets at once. Returns null when nothing can be animated. */
export function prepareEntrances(
  targets: readonly EntranceTarget[],
  stage: EntranceStage,
): RunningEntrance | null {
  const animations: Animation[] = [];
  const restore: (() => void)[] = [];
  const animate = (
    element: HTMLElement,
    keyframes: Keyframe[],
    duration: number,
    delay: number,
  ) => {
    const animation = element.animate(keyframes, {
      duration,
      delay: delay + (stage.delayMs ?? 0),
      easing: EASING,
      fill: "backwards",
    });
    animation.pause();
    animations.push(animation);
  };
  for (const target of targets) {
    const { element, entrance, text } = target;
    if (typeof element.animate !== "function") continue;
    const delay = entrance.delayMs ?? 0;
    const split = entrance.effect === "words" && text ? splitWords(text) : null;
    if (!split) {
      animate(element, boxKeyframes(target, stage), entrance.durationMs, delay);
      continue;
    }
    restore.push(split.restore);
    const each = entrance.durationMs * WORD_SHARE;
    const step = (entrance.durationMs - each) / (split.words.length - 1);
    split.words.forEach((word, index) =>
      animate(
        word,
        [
          { opacity: 0, transform: "translateY(0.5em)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        each,
        delay + index * step,
      ),
    );
    // A background or border fades in with the first words.
    animate(
      element,
      [{ opacity: 0 }, { opacity: target.opacity }],
      each,
      delay,
    );
  }
  if (animations.length === 0) return null;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    for (const animation of animations) animation.cancel();
    for (const undo of restore) undo();
  };
  // A cancelled animation rejects.
  const finished = Promise.allSettled(
    animations.map((animation) => animation.finished),
  ).then(end);
  return {
    play: () => {
      if (!ended) for (const animation of animations) animation.play();
    },
    cancel: end,
    finished,
  };
}
