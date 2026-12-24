/**
 * Directory: people, rooms or tenants, grouped by floor or department.
 *
 * The type is as large as the list allows. A list too long for one page
 * turns pages from the Widget clock, so screens side by side stay together.
 *
 * A visitor scrolls one list instead, and narrows it by text or by group.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import {
  ClockController,
  cssProps,
  emptyState,
  GeometryController,
  searchText,
  TilecastWidgetElement,
} from "@tilecast/widget-kit";
import {
  directoryLines,
  findEntries,
  groupChoices,
  pageAt,
  paginate,
  type DirectoryConfig,
  type DirectoryData,
  type DirectoryLine,
  type DirectoryPage,
  type DirectoryQuery,
} from "./model.ts";

interface DirectoryLayout {
  /** Entry type size in pixels. */
  readonly size: number;
  /** Height of one line in pixels; headings and entries share it. */
  readonly line: number;
  readonly columns: number;
  readonly pages: readonly DirectoryPage[];
}

const EVERYTHING: DirectoryQuery = { text: "", group: null };

const clamp = (low: number, value: number, high: number) =>
  Math.min(high, Math.max(low, value));

/** Largest first. Smaller than 1 only when that keeps the list on one page. */
const SCALES = [2, 1.7, 1.45, 1.25, 1.1, 1, 0.9, 0.8];

export class TilecastDirectoryWidget extends TilecastWidgetElement<
  DirectoryConfig,
  DirectoryData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .page {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        padding: var(--gutter);
      }
      .head {
        flex: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 1em;
        height: var(--head);
        padding-bottom: calc(var(--head) * 0.2);
        font-size: calc(var(--head) * 0.52);
        font-weight: 650;
        line-height: 1.15;
        letter-spacing: calc(-0.02em * var(--tc-tracking-scale));
      }
      .dots {
        flex: none;
        display: flex;
        gap: 0.36em;
        margin-left: auto;
      }
      .count {
        flex: none;
        margin-left: auto;
        font-size: 0.7em;
        font-weight: 500;
        color: var(--tc-color-fg-muted);
      }
      .dot {
        width: 0.3em;
        height: 0.3em;
        border-radius: 50%;
        background: var(--tc-color-separator);
      }
      .dot.on {
        background: var(--tc-color-accent);
      }
      .columns {
        flex: 1;
        min-height: 0;
        display: grid;
        grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
        gap: calc(var(--size) * 2.4);
        overflow: hidden;
        font-size: var(--size);
        line-height: 1.2;
      }
      .line {
        height: var(--line);
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-content: center;
        align-items: baseline;
        gap: 0 0.9em;
        border-top: var(--tc-stroke) solid var(--tc-color-separator);
      }
      .line:first-child,
      .group,
      .group + .line {
        border-top-color: transparent;
      }
      .group {
        align-content: end;
        padding-bottom: 0.42em;
        font-size: 0.86em;
        font-weight: 650;
        color: var(--tc-color-accent);
        border-bottom: var(--tc-stroke) solid var(--tc-color-separator);
      }
      .name {
        font-weight: 600;
        letter-spacing: calc(-0.01em * var(--tc-tracking-scale));
      }
      .place {
        max-width: 11em;
        font-weight: 600;
        text-align: right;
      }
      .about {
        grid-column: 1 / -1;
        margin-top: 0.12em;
        font-size: 0.72em;
        color: var(--tc-color-fg-muted);
      }

      .find {
        flex: none;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: calc(var(--size) * 0.4);
        padding-bottom: calc(var(--size) * 0.7);
        font-size: calc(var(--size) * 0.72);
      }
      .find button {
        min-width: var(--tc-touch-target);
        min-height: max(var(--tc-touch-target), 2.3em);
        margin: 0;
        padding: 0 1em;
        border: var(--tc-stroke) solid var(--tc-color-separator);
        border-radius: 99em;
        background-color: var(--tc-color-surface);
        color: inherit;
        font: inherit;
        font-weight: 600;
      }
      .find button[aria-pressed="true"] {
        border-color: var(--tc-color-fg);
        background-color: var(--tc-color-fg);
        color: var(--tc-color-bg);
      }
      .search {
        position: relative;
        flex: 1 1 100%;
        display: flex;
      }
      .find .field {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 0.6em;
        padding-right: calc(max(var(--tc-touch-target), 2.3em) + 0.4em);
        text-align: left;
      }
      .field.blank {
        color: var(--tc-color-fg-muted);
      }
      .find .clear {
        position: absolute;
        top: 0;
        right: 0;
        width: max(var(--tc-touch-target), 2.3em);
        padding: 0;
        border-color: transparent;
        background-color: transparent;
      }
      svg {
        flex: none;
        width: 1em;
        height: 1em;
        fill: none;
        stroke: currentColor;
        stroke-width: 2.4;
        stroke-linecap: round;
        vertical-align: -0.12em;
      }
      .found {
        flex: 1;
        min-height: 0;
        font-size: var(--size);
        line-height: 1.2;
      }
      .entries {
        display: grid;
        grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
        column-gap: calc(var(--size) * 2.4);
      }
      .found .line {
        height: auto;
        box-sizing: border-box;
      }
      .entries .line {
        padding-block: 0.45em;
        border-top-color: var(--tc-color-separator);
      }
      .found .group {
        border-bottom: 0;
        min-height: calc(var(--line) * 0.9);
      }
      .nothing {
        flex: 1;
        display: grid;
        place-items: center;
        font-size: var(--size);
        color: var(--tc-color-fg-muted);
      }
    `,
  ];

  private readonly geometry = new GeometryController(this);
  private readonly time = new ClockController(this, {
    granularity: () => "minute",
    nextBoundary: (now) => {
      const turn = (this.config?.pageSeconds ?? 12) * 1000;
      return (Math.floor(now / turn) + 1) * turn;
    },
  });

  private query = EVERYTHING;

  protected override visitorView() {
    return { ...this.query };
  }

  protected override resumeView({ text, group }: Record<string, unknown>) {
    this.query = {
      text: typeof text === "string" ? text : "",
      group: typeof group === "string" ? group : null,
    };
  }

  protected override receiveText(text: string): void {
    this.find({ ...this.query, text });
  }

  private find(query: DirectoryQuery): void {
    this.query = query;
    this.resetPosition();
    this.requestUpdate();
  }

  protected override themeOverrides(config: DirectoryConfig) {
    return {
      background: config.background,
      foreground: config.foreground,
      accent: config.accent,
    };
  }

  protected override renderEmpty(reason: string): TemplateResult {
    return this.config?.emptyText
      ? emptyState({ title: this.config.emptyText })
      : super.renderEmpty(reason);
  }

  /** The largest type at which the list fits one page, or paged type. */
  private plan(
    groups: readonly (readonly DirectoryLine[])[],
    box: { width: number; height: number },
    detailed: boolean,
  ): DirectoryLayout {
    const tall = box.width / box.height < 1.1;
    const strip = box.width / box.height > 3.4;
    const base = clamp(
      12,
      strip
        ? Math.min(box.height * 0.16, box.width * 0.02)
        : tall
          ? Math.min(box.height * 0.022, box.width * 0.04)
          : Math.min(box.height * 0.042, box.width * 0.024),
      84,
    );
    let paged: DirectoryLayout | null = null;
    for (const scale of SCALES) {
      const size = base * scale;
      const line = size * (detailed ? 2.45 : 1.95);
      const columns = clamp(1, Math.floor(box.width / (size * 20)), 4);
      const rows = Math.floor(box.height / line);
      const layout: DirectoryLayout = {
        size,
        line,
        columns,
        pages: paginate(groups, rows, columns),
      };
      if (layout.pages.length === 1) {
        const used = layout.pages[0]!;
        const longest = Math.max(...used.map((column) => column.length));
        return {
          ...layout,
          // A short list spreads out, and leaves no empty column beside it.
          line: Math.min(line * 1.35, box.height / longest),
          columns: Math.min(columns, used.length),
        };
      }
      if (scale === 1) paged = layout;
    }
    return paged!;
  }

  protected override renderContent(data: DirectoryData | null) {
    if (!data) return html``;
    const { heading, sort, pageSeconds } = this.config;
    // Without a measured box (server-side tests) the reference frame decides.
    const width = this.geometry.size.width || 1920;
    const height = this.geometry.size.height || 1080;
    const gutter = clamp(8, Math.min(width, height) * 0.06, 120);
    const strip = width / height > 3.4;
    const head =
      heading && !strip
        ? clamp(24, Math.min(height * 0.1, width * 0.09), 170)
        : 0;
    const lines = directoryLines(data.entries, sort, this.context.locale);
    if (this.interactive) {
      return this.renderSearch(lines, { width, height, gutter, head });
    }
    const layout = this.plan(
      lines,
      { width: width - 2 * gutter, height: height - 2 * gutter - head },
      data.entries.some(({ detail }) => detail !== ""),
    );
    const count = layout.pages.length;
    const current = pageAt(this.time.now, pageSeconds, count);
    return html`<div
      class="page"
      style=${cssProps({
        "--gutter": `${gutter}px`,
        "--head": `${head}px`,
        "--size": `${layout.size}px`,
        "--line": `${layout.line}px`,
        "--cols": String(layout.columns),
      })}
    >
      ${
        head > 0
          ? html`<div class="head">
              <div class="tc-truncate">${heading}</div>
              ${
                count > 12
                  ? html`<div class="count tc-numeric">
                      ${current + 1} / ${count}
                    </div>`
                  : count > 1
                    ? html`<div class="dots" aria-hidden="true">
                        ${layout.pages.map(
                          (_, index) =>
                            html`<span
                              class="dot ${index === current ? "on" : ""}"
                            ></span>`,
                        )}
                      </div>`
                    : nothing
              }
            </div>`
          : nothing
      }
      <div class="columns">
        ${layout.pages[current]!.map(
          (column) =>
            html`<div>${column.map((line) => this.renderLine(line))}</div>`,
        )}
      </div>
    </div>`;
  }

  /** One list to scroll, below a search field and a button for each group. */
  private renderSearch(
    groups: readonly (readonly DirectoryLine[])[],
    box: { width: number; height: number; gutter: number; head: number },
  ): TemplateResult {
    const words = searchText(this.context.locale);
    const { text, group } = this.query;
    const found = findEntries(groups, this.query);
    const choices = groupChoices(groups);
    // The type stays the same while the list gets shorter.
    const size = clamp(16, Math.min(box.width, box.height) * 0.036, 72);
    const choose = (name: string | null) => () =>
      this.find({ ...this.query, group: name });
    return html`<div
      class="page"
      style=${cssProps({
        "--gutter": `${box.gutter}px`,
        "--head": `${box.head}px`,
        "--size": `${size}px`,
        "--line": `${size * 2.45}px`,
        "--cols": String(clamp(1, Math.floor(box.width / (size * 24)), 3)),
      })}
    >
      ${
        box.head > 0
          ? html`<div class="head">
              <div class="tc-truncate">${this.config.heading}</div>
            </div>`
          : nothing
      }
      ${
        this.textInput || choices.length > 0
          ? html`<div class="find">
              ${
                this.textInput
                  ? html`<div class="search">
                      <button
                        type="button"
                        class="field ${text ? "" : "blank"}"
                        data-tc-control
                        @click=${(event: Event) =>
                          this.requestText(
                            event.currentTarget as Element,
                            text,
                            words.search,
                          )}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <circle cx="10.5" cy="10.5" r="7"></circle>
                          <path d="m16 16 5 5"></path>
                        </svg>
                        <span class="tc-truncate">${text || words.search}</span>
                      </button>
                      ${
                        text
                          ? html`<button
                              type="button"
                              class="clear"
                              data-tc-control
                              aria-label=${words.clear}
                              @click=${() => this.receiveText("")}
                            >
                              <svg viewBox="0 0 24 24" aria-hidden="true">
                                <path d="m6 6 12 12M18 6 6 18"></path>
                              </svg>
                            </button>`
                          : nothing
                      }
                    </div>`
                  : nothing
              }
              ${(choices.length > 0 ? [null, ...choices] : []).map(
                (name) =>
                  html`<button
                    type="button"
                    class="tc-truncate"
                    data-tc-control
                    aria-pressed=${group === name ? "true" : "false"}
                    @click=${choose(name)}
                  >
                    ${name ?? words.all}
                  </button>`,
              )}
            </div>`
          : nothing
      }
      ${
        found.length > 0
          ? html`<div class="found" data-tc-scroller data-tc-rows>
              ${found.map((lines) => {
                const [first] = lines;
                const heading = first?.kind === "group" ? first : null;
                return html`${heading ? this.renderLine(heading) : nothing}
                  <div class="entries">
                    ${lines
                      .slice(heading ? 1 : 0)
                      .map((line) => this.renderLine(line))}
                  </div>`;
              })}
            </div>`
          : html`<div class="nothing">${words.none}</div>`
      }
    </div>`;
  }

  private renderLine(line: DirectoryLine): TemplateResult {
    if (line.kind === "group") {
      return html`<div class="line group">
        <div class="tc-truncate">${line.name}</div>
      </div>`;
    }
    const { id, name, detail, location } = line.entry;
    return html`<div class="line" data-tc-item=${id}>
      <div class="name tc-truncate">${name}</div>
      ${
        location
          ? html`<div class="place tc-truncate tc-numeric">${location}</div>`
          : nothing
      }
      ${detail ? html`<div class="about tc-truncate">${detail}</div>` : nothing}
    </div>`;
  }
}
