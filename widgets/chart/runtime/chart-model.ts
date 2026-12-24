/**
 * The Chart geometry model: pure functions from sanitized numbers to
 * stable vector geometry. No DOM, no locale, no clock. Every division is
 * guarded so the renderer can never produce NaN SVG attributes or an
 * infinite path.
 */

export const CHART_WIDTH = 400;
export const CHART_HEIGHT = 260;
const PAD_LEFT = 34;
const PAD_RIGHT = 8;
const PAD_TOP = 10;
const PAD_BOTTOM = 22;

/** The edges of the plot inside the drawing. */
export interface PlotFrame {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** The plot of a drawing of `CHART_WIDTH` by `CHART_HEIGHT`. */
export const DEFAULT_FRAME: PlotFrame = {
  left: PAD_LEFT,
  right: CHART_WIDTH - PAD_RIGHT,
  top: PAD_TOP,
  bottom: CHART_HEIGHT - PAD_BOTTOM,
};

export interface ChartDomain {
  readonly min: number;
  readonly max: number;
}

/**
 * Merge data extremes with optional explicit bounds. An invalid explicit
 * pair (minimum at or above maximum) is ignored rather than rendered;
 * a degenerate domain expands symmetrically so scaling never divides by
 * zero.
 */
export function computeDomain(
  values: readonly number[],
  minimum: number | null,
  maximum: number | null,
): ChartDomain {
  const finite = values.filter((value) => Number.isFinite(value));
  let min = finite.length > 0 ? Math.min(...finite) : 0;
  let max = finite.length > 0 ? Math.max(...finite) : 1;
  const explicitMin =
    minimum !== null && Number.isFinite(minimum) ? minimum : null;
  const explicitMax =
    maximum !== null && Number.isFinite(maximum) ? maximum : null;
  if (explicitMin !== null && explicitMax !== null) {
    if (explicitMin < explicitMax) {
      min = explicitMin;
      max = explicitMax;
    }
  } else {
    if (explicitMin !== null) min = Math.min(min, explicitMin);
    if (explicitMax !== null) max = Math.max(max, explicitMax);
  }
  if (!(min < max)) {
    const center = Number.isFinite(min) ? min : 0;
    const span = Math.abs(center) > 0 ? Math.abs(center) : 1;
    min = center - span;
    max = center + span;
  }
  return { min, max };
}

/**
 * The domain that a chart draws. A bar or an area shows a quantity by its
 * size, so its scale starts at zero unless the author sets a minimum. Without
 * a bound, the scale ends at a round number.
 */
export function chartDomain(
  values: readonly number[],
  minimum: number | null,
  maximum: number | null,
  fromZero: boolean,
): ChartDomain {
  const finite = values.filter((value) => Number.isFinite(value));
  const zero = fromZero && minimum === null && finite.length > 0;
  if (zero && finite.every((value) => value === 0)) {
    return computeDomain([0, 1], minimum, maximum);
  }
  const domain = computeDomain(
    zero ? [...finite, 0] : finite,
    minimum,
    maximum,
  );
  const ticks = niceTicks(domain);
  const step = ticks.length > 1 ? ticks[1]! - ticks[0]! : 0;
  if (!(step > 0)) return domain;
  const round = (value: number) => Number(value.toPrecision(12));
  return {
    min:
      minimum === null
        ? round(Math.floor(domain.min / step + 1e-9) * step)
        : domain.min,
    max:
      maximum === null
        ? round(Math.ceil(domain.max / step - 1e-9) * step)
        : domain.max,
  };
}

/** Map a value into plot coordinates. The domain never collapses. */
export function scaleY(
  value: number,
  domain: ChartDomain,
  { top, bottom }: PlotFrame = DEFAULT_FRAME,
): number {
  const span = domain.max - domain.min;
  const clamped = Math.min(Math.max(value, domain.min), domain.max);
  if (!(span > 0)) return (top + bottom) / 2;
  return bottom - ((clamped - domain.min) / span) * (bottom - top);
}

/** Even point positions across the plot; one point centers. */
export function scaleX(
  index: number,
  count: number,
  { left, right }: PlotFrame = DEFAULT_FRAME,
): number {
  if (count <= 1) return (left + right) / 2;
  const bounded = Math.min(Math.max(index, 0), count - 1);
  return left + (bounded / (count - 1)) * (right - left);
}

/** The bar baseline: zero when it belongs in the domain, else the edge. */
export function baselineY(
  domain: ChartDomain,
  frame: PlotFrame = DEFAULT_FRAME,
): number {
  return scaleY(Math.min(Math.max(0, domain.min), domain.max), domain, frame);
}

export interface BarRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Grouped bar rectangles for one point across the visible series. Bars
 * grow from the baseline in either direction; missing values leave gaps.
 */
export function barRects(
  pointIndex: number,
  pointCount: number,
  series: readonly (number | null)[],
  domain: ChartDomain,
  frame: PlotFrame = DEFAULT_FRAME,
): (BarRect | null)[] {
  const { left, right } = frame;
  const slot =
    pointCount <= 1 ? (right - left) / 2 : (right - left) / pointCount;
  const width = Math.max(1, (slot / Math.max(1, series.length)) * 0.72);
  const base = baselineY(domain, frame);
  return series.map((value, seriesIndex) => {
    if (value === null || !Number.isFinite(value)) return null;
    const center =
      pointCount <= 1
        ? (left + right) / 2 + (seriesIndex - (series.length - 1) / 2) * width
        : left +
          ((pointIndex + 0.5) / pointCount) * (right - left) +
          (seriesIndex - (series.length - 1) / 2) * width;
    const top = scaleY(value, domain, frame);
    return {
      x: center - width / 2,
      y: Math.min(base, top),
      width,
      height: Math.max(1, Math.abs(top - base)),
    };
  });
}

function pathFrom(
  points: readonly { x: number; y: number }[],
  close: boolean,
  base: number,
): string {
  if (points.length === 0) return "";
  const first = points[0]!;
  let path = `M${round(first.x)},${round(first.y)}`;
  for (const point of points.slice(1)) {
    path += `L${round(point.x)},${round(point.y)}`;
  }
  if (close)
    path += `L${round(points[points.length - 1]!.x)},${round(base)}L${round(first.x)},${round(base)}Z`;
  return path;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Line subpaths with gaps at missing values, or area subpaths closed to
 * the baseline. A lone point draws nothing rather than a degenerate path.
 */
export function seriesPaths(
  values: readonly (number | null)[],
  domain: ChartDomain,
  close: boolean,
  frame: PlotFrame = DEFAULT_FRAME,
): string[] {
  const base = baselineY(domain, frame);
  const paths: string[] = [];
  let run: { x: number; y: number }[] = [];
  const flush = () => {
    if (run.length >= 2 || (close && run.length >= 1)) {
      // A lone area point still fills a sliver so single-point areas show.
      const shape =
        run.length === 1 && close
          ? [
              { x: run[0]!.x - 2, y: base },
              { x: run[0]!.x - 2, y: run[0]!.y },
              { x: run[0]!.x + 2, y: run[0]!.y },
              { x: run[0]!.x + 2, y: base },
            ]
          : run;
      paths.push(pathFrom(shape, close, base));
    } else if (run.length === 1 && !close) {
      paths.push("");
    }
    run = [];
  };
  values.forEach((value, index) => {
    if (value === null || !Number.isFinite(value)) {
      flush();
      return;
    }
    run.push({
      x: scaleX(index, values.length, frame),
      y: scaleY(value, domain, frame),
    });
  });
  flush();
  return paths.filter((path) => path !== "");
}

/**
 * Bounded nice ticks for the value axis. Never more than five, always
 * finite, always inside the domain. Precision follows the step size so very
 * small ranges keep distinct ticks instead of rounding to duplicate zeros.
 */
export function niceTicks(domain: ChartDomain, count = 4): number[] {
  if (!(domain.min < domain.max)) return [domain.min];
  const target = Math.max(2, Math.min(5, count));
  const raw = (domain.max - domain.min) / (target - 1);
  if (!(raw > 0) || !Number.isFinite(raw)) return [domain.min];
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  const step =
    normalized <= 1
      ? magnitude
      : normalized <= 2.5
        ? 2 * magnitude
        : normalized <= 5
          ? 5 * magnitude
          : 10 * magnitude;
  if (!(step > 0) || !Number.isFinite(step)) return [domain.min];
  // Decimals from the step: a 0.0002 step needs four places, a step of 2
  // needs none. Fixed two-decimal rounding collapsed small ranges to "0".
  const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  const start = Math.ceil(domain.min / step - 1e-9);
  const ticks: number[] = [];
  for (let index = start; ticks.length < target + 1; index += 1) {
    const tick = Number((index * step).toFixed(decimals));
    if (!Number.isFinite(tick)) break;
    if (tick > domain.max + 1e-9) break;
    if (tick < domain.min - 1e-9) {
      if (index > start + 100) break;
      continue;
    }
    if (ticks.length > 0 && ticks[ticks.length - 1] === tick) continue;
    ticks.push(tick);
    if (index > start + 100) break;
  }
  return ticks.length > 0 ? ticks : [domain.min];
}

/**
 * Format one axis tick in the Widget locale. Large magnitudes use compact
 * notation so labels fit the gutter instead of clipping past the plot
 * frame; small values keep the precision their step requires.
 */
export function formatTick(value: number, locale: string): string {
  if (!Number.isFinite(value)) return "—";
  const absolute = Math.abs(value);
  try {
    if (absolute >= 10000) {
      return new Intl.NumberFormat(locale, {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(value);
    }
    const decimals =
      absolute !== 0 && absolute < 1
        ? Math.min(6, Math.max(0, -Math.floor(Math.log10(absolute)) + 1))
        : value % 1 === 0
          ? 0
          : 1;
    return new Intl.NumberFormat(locale, {
      maximumFractionDigits: decimals,
      minimumFractionDigits: 0,
    }).format(value);
  } catch {
    return String(value);
  }
}
