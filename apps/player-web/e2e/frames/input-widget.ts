// Test-only bundle: a Widget made with the real Widget kit, as a packaged
// Widget is, for the frame of input.spec.ts. The field is 100 px high. The
// list below it is 300 px high, and each of its 20 rows is 100 px high.
import { html } from "lit";
import { TilecastWidgetElement } from "../../../../packages/widget-kit/src/index.ts";
import { defineWidget } from "../../../../packages/widget-sdk/src/index.ts";

class ListWidget extends TilecastWidgetElement<object, object> {
  private text = "";

  protected override visitorView() {
    return { text: this.text };
  }

  protected override receiveText(value: string): void {
    this.text = value;
    this.resetPosition();
    this.requestUpdate();
  }

  protected override renderContent() {
    return html`<button
        data-tc-control
        style="display:block;width:100%;height:100px"
        @click=${(event: Event) =>
          this.requestText(event.currentTarget as Element, this.text, "Search")}
      >
        ${this.text || "Search"}
      </button>
      <div data-tc-scroller style="height:300px;overflow:auto">
        ${Array.from(
          { length: 20 },
          (_, index) =>
            html`<div data-tc-item=${`row-${index}`} style="height:100px">
              Row ${index}
            </div>`,
        )}
      </div>`;
  }
}

(window as unknown as Record<string, unknown>)["__tilecastWidgetDefinition"] =
  defineWidget<object, object>({
    type: "acme.list",
    version: 1,
    tagName: "acme-list",
    element: ListWidget,
    parseConfig: (config) => ({ ok: true, config: config as object }),
    resolveData: () => ({ state: "ready", data: {} }),
  });
