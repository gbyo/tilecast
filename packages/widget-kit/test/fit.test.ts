import { afterEach, describe, expect, it, vi } from "vitest";
import { LitElement, html } from "lit";
import { FitController } from "../src/index.js";
import { sampleCharacters } from "../src/controllers/fit.js";

class FitProbe extends LitElement {
  readonly fitter = new FitController(this, {
    target: () => this.renderRoot.querySelector<HTMLElement>(".box"),
    minimum: 0.5,
  });
  protected override render() {
    return html`<div class="box">Text</div>`;
  }
}
customElements.define("tc-fit-probe", FitProbe);

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("FitController", () => {
  it("fits again when the font changes the width of its sample", async () => {
    let notify = () => {};
    const observed: Element[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          notify = callback;
        }
        observe(element: Element) {
          observed.push(element);
        }
        disconnect() {
          observed.length = 0;
        }
      },
    );
    const probe = new FitProbe();
    document.body.append(probe);
    await probe.updateComplete;
    const box = probe.shadowRoot!.querySelector<HTMLElement>(".box")!;
    // jsdom has no layout: the text is 200 wide at full size in a box of 100.
    let width = 100;
    Object.defineProperty(box, "clientWidth", { get: () => 100 });
    Object.defineProperty(box, "clientHeight", { get: () => 100 });
    Object.defineProperty(box, "scrollWidth", {
      get: () => width * Number(box.style.getPropertyValue("--tc-fit")),
    });

    expect(observed).toHaveLength(2);
    expect(observed[0]).toBe(probe);
    probe.fitter.fit();
    expect(probe.fitter.scale).toBe(1);

    width = 160;
    notify();
    expect(probe.fitter.scale).toBeLessThan(0.64);
    expect(probe.fitter.scale).toBeGreaterThan(0.6);
    // The sample never becomes part of what the Widget says.
    expect(probe.shadowRoot!.textContent!.trim()).toBe("Text");

    const sample = probe.shadowRoot!.querySelector("[aria-hidden]");
    probe.remove();
    expect(sample?.isConnected).toBe(false);
    expect(probe.shadowRoot!.querySelector("[aria-hidden]")).toBeNull();
  });

  it("samples the characters the Widget shows", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const probe = new FitProbe();
    document.body.append(probe);
    await probe.updateComplete;
    expect(probe.fitter.sampledText).toContain("Text");
    expect(sampleCharacters("Привет мир 你好 你好")).toBe("Приветм你好");
  });
});
