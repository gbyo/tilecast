import {
  prepareEntrances,
  type EntranceTarget,
  type RunningEntrance,
} from "@tilecast/player-runtime/layout-entrance";
import type { LayoutDocument, LayoutPlacement } from "../../api/types";
import { canvasLength } from "./layoutPrimitiveStyle";

/** The Player waits this long for pictures too. */
const PICTURE_WAIT_MS = 1500;

function picturesReady(elements: HTMLElement[]): Promise<unknown> {
  const pending = elements
    .flatMap((element) => [...element.querySelectorAll("img")])
    .filter((image) => !image.complete);
  if (!pending.length) return Promise.resolve();
  return Promise.race([
    Promise.all(
      pending.map(
        (image) =>
          new Promise((resolve) => {
            image.addEventListener("load", resolve, { once: true });
            image.addEventListener("error", resolve, { once: true });
          }),
      ),
    ),
    new Promise((resolve) => window.setTimeout(resolve, PICTURE_WAIT_MS)),
  ]);
}

/** Plays the entrances of a Layout that is drawn in `root`. */
export function playEntrances(
  root: HTMLElement,
  document: LayoutDocument,
): RunningEntrance | null {
  const targets = document.placements.flatMap((item): EntranceTarget[] => {
    const { entrance, opacity, rotation, shadow } = item;
    const element =
      entrance &&
      item.visible &&
      root.querySelector<HTMLElement>(
        `[data-layout-placement="${CSS.escape(item.id)}"]`,
      );
    if (!element) return [];
    const text = element.querySelector<HTMLElement>("[data-layout-text]");
    return [{ element, entrance, opacity, rotation, shadow, text }];
  });
  const running = prepareEntrances(targets, {
    length: canvasLength,
    canvas: document.canvas,
  });
  if (running)
    void picturesReady(targets.map(({ element }) => element)).then(() =>
      running.play(),
    );
  return running;
}

const STAGGER_MS = 150;

/** Makes the placements enter one after another, in reading order. */
export function staggerEntrances(placements: LayoutPlacement[]): void {
  placements
    .filter((item) => item.entrance)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .forEach((item, index) => {
      item.entrance!.delayMs = Math.min(15_000, index * STAGGER_MS);
    });
}
