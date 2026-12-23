export type FocusDirection = "up" | "down" | "left" | "right";

/**
 * The nearest candidate in a direction. Distance across the direction counts
 * double, so a key moves along a row or a column before it leaves it.
 */
export function nearestInDirection<T>(
  from: DOMRect,
  candidates: readonly { value: T; rect: DOMRect }[],
  direction: FocusDirection,
): T | null {
  const center = (rect: DOMRect) => ({
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  });
  const origin = center(from);
  let best: { value: T; score: number } | null = null;
  for (const { value, rect } of candidates) {
    const to = center(rect);
    const dx = to.x - origin.x;
    const dy = to.y - origin.y;
    const horizontal = direction === "left" || direction === "right";
    const forward =
      direction === "right"
        ? dx
        : direction === "left"
          ? -dx
          : direction === "down"
            ? dy
            : -dy;
    if (forward <= 1) continue;
    const score = forward + 2 * Math.abs(horizontal ? dy : dx);
    if (!best || score < best.score) best = { value, score };
  }
  return best?.value ?? null;
}
