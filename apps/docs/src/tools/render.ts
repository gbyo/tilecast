// Renders a calculator Result as HTML. The build uses it for the default
// values, so the page shows an example without JavaScript, and the browser
// uses the same function after every change.
import type { Figure, Metric, Note, Result, Section, Table } from "./model.ts";

const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const round = (value: number) => Math.round(value * 100) / 100;

function metric(item: Metric, className: string) {
  return `<div class="${className}"><dt>${escape(item.label)}</dt><dd><span class="calc-value">${escape(item.value)}</span>${
    item.detail ? `<span class="calc-detail">${escape(item.detail)}</span>` : ""
  }</dd></div>`;
}

function table(data: Table) {
  const cells = (row: string[]) =>
    row
      .map((cell, index) =>
        index === 0
          ? `<th scope="row">${escape(cell)}</th>`
          : `<td>${escape(cell)}</td>`,
      )
      .join("");
  return `<div class="calc-table"><table><caption>${escape(data.caption)}</caption><thead><tr>${data.columns
    .map((column) => `<th scope="col">${escape(column)}</th>`)
    .join("")}</tr></thead><tbody>${data.rows
    .map((row) => `<tr>${cells(row)}</tr>`)
    .join(
      "",
    )}</tbody>${data.total ? `<tfoot><tr>${cells(data.total)}</tr></tfoot>` : ""}</table></div>`;
}

function section(item: Section) {
  return `<section class="calc-section"><h3>${escape(item.title)}</h3>${
    item.metrics?.length
      ? `<dl class="calc-metrics">${item.metrics.map((entry) => metric(entry, "calc-metric")).join("")}</dl>`
      : ""
  }${item.table ? table(item.table) : ""}</section>`;
}

function note(item: Note) {
  const label = item.tone === "warning" ? "<strong>Check this. </strong>" : "";
  return `<p class="calc-note ${item.tone}">${label}${escape(item.text)}</p>`;
}

/** Panels drawn to scale. The longer side of the drawing is 1000 units. */
function panels(figure: Extract<Figure, { kind: "panels" }>) {
  const width =
    figure.columns * figure.panelWidth + (figure.columns - 1) * figure.gap;
  const height =
    figure.rows * figure.panelHeight + (figure.rows - 1) * figure.gap;
  const scale = 1000 / Math.max(width, height);
  const rects: string[] = [];
  for (let row = 0; row < figure.rows; row++) {
    for (let column = 0; column < figure.columns; column++) {
      const x = column * (figure.panelWidth + figure.gap) * scale;
      const y = row * (figure.panelHeight + figure.gap) * scale;
      rects.push(
        `<rect x="${round(x)}" y="${round(y)}" width="${round(figure.panelWidth * scale)}" height="${round(figure.panelHeight * scale)}" />`,
      );
    }
  }
  const viewWidth = round(width * scale);
  const viewHeight = round(height * scale);
  return `<figure class="calc-figure"><svg class="calc-panels" viewBox="-4 -4 ${viewWidth + 8} ${viewHeight + 8}" role="img" aria-label="${escape(figure.description)}" style="aspect-ratio: ${viewWidth + 8} / ${viewHeight + 8}">${rects.join("")}</svg><figcaption>${escape(figure.widthLabel)} wide × ${escape(figure.heightLabel)} high</figcaption></figure>`;
}

/** Sample text at its calculated size on a screen drawn to scale. */
function text(figure: Extract<Figure, { kind: "text" }>) {
  const scale = 1000 / Math.max(figure.width, figure.height);
  const width = round(figure.width * scale);
  const height = round(figure.height * scale);
  const margin = round(Math.min(width, height) * 0.05);
  let y = margin;
  const lines = figure.samples.map((sample) => {
    const fontSize = sample.size * height;
    y += fontSize;
    const line = `<text x="${margin}" y="${round(y)}" font-size="${round(fontSize)}">${escape(sample.label)}</text>`;
    y += fontSize * 0.35;
    return line;
  });
  return `<figure class="calc-figure"><svg class="calc-screen" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(figure.description)}" style="aspect-ratio: ${width} / ${height}"><defs><clipPath id="calc-screen-clip"><rect width="${width}" height="${height}" /></clipPath></defs><rect class="calc-screen-face" width="${width}" height="${height}" /><g clip-path="url(#calc-screen-clip)">${lines.join("")}</g></svg><figcaption>Minimum sizes shown on the screen to scale</figcaption></figure>`;
}

export function renderResult(result: Result) {
  const warnings = result.notes.filter((item) => item.tone === "warning");
  const info = result.notes.filter((item) => item.tone === "info");
  const figure = result.figure
    ? result.figure.kind === "panels"
      ? panels(result.figure)
      : text(result.figure)
    : "";
  return [
    `<dl class="calc-headline">${result.headline.map((item) => metric(item, "calc-stat")).join("")}</dl>`,
    warnings.map(note).join(""),
    figure,
    result.sections.map(section).join(""),
    info.length
      ? `<div class="calc-notes">${info.map(note).join("")}</div>`
      : "",
  ].join("");
}

/** One short sentence for screen readers after a change. */
export const announcement = (result: Result) =>
  result.headline.map((item) => `${item.label}: ${item.value}.`).join(" ");
