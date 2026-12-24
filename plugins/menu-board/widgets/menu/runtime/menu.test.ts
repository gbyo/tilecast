import { afterEach, describe, expect, it } from "vitest";
import {
  createManualClock,
  createTestContext,
  fixtureResources,
  mountForTest,
} from "@tilecast/widget-sdk/testing";
import { renderFixture } from "@tilecast/widget-sdk/fixtures";
import {
  widgetFixtureSchema,
  widgetManifestSchema,
} from "@tilecast/widget-sdk/manifest";
import manifest from "../tilecast.widget.json";
import fixture from "../fixtures/default.json";
import touchMenu from "../fixtures/touch.json";
import emptyMenu from "../fixtures/empty.json";
import stale from "../fixtures/stale.json";
import widget from "./index.ts";
import { formatPrice, menuPhotos, parseMenuConfig } from "./menu.ts";

afterEach(() => document.body.replaceChildren());

function mount(
  input: {
    configuration: unknown;
    documents?: unknown;
    media?: unknown;
  },
  clock?: ReturnType<typeof createManualClock>,
) {
  if (!clock) {
    clock = createManualClock();
    clock.setNow(Date.parse("2026-11-23T12:00:00Z"));
  }
  return mountForTest(widget, {
    config: input.configuration,
    resources: fixtureResources({
      documents: input.documents as never,
      media: input.media as never,
    }),
    context: createTestContext({ clock, locale: "en-US" }),
  });
}

const settled = async (test: ReturnType<typeof mount>) =>
  (test.element as unknown as { updateComplete: Promise<unknown> })
    .updateComplete;

describe("menu", () => {
  it("groups by category, uses sign labels, prices, pictures, and hides hidden items", async () => {
    const test = mount(fixture);
    await settled(test);
    const root = test.element!.shadowRoot!;
    const text = root.textContent ?? "";
    expect([...root.querySelectorAll("h3")].map((h) => h.textContent)).toEqual([
      "Coffee",
      "Tea",
      "Bakery",
    ]);
    expect(text).toContain("$4.50");
    expect(text).toContain("Chai");
    expect(text).not.toContain("Chai latte");
    expect(text).not.toContain("Staff special");
    expect(root.querySelector("li.unavailable")?.textContent).toContain(
      "Sold out",
    );
    expect(
      [...root.querySelectorAll("figcaption")].map((node) => node.textContent),
    ).toEqual(["Latte"]);
    expect(text).not.toContain("out of date");
    expect(test.states.at(-1)).toEqual({ state: "ready" });
    test.dispose();
  });
  it("says stale prices may be out of date", async () => {
    const test = mount(stale);
    await settled(test);
    expect(test.element!.shadowRoot!.textContent).toContain(
      "Prices may be out of date.",
    );
    test.dispose();
  });
  it("turns stale at staleAt without new data", async () => {
    const clock = createManualClock();
    clock.setNow(Date.parse("2026-11-23T12:00:00Z"));
    const fresh = structuredClone(fixture) as typeof fixture & {
      documents: Record<
        string,
        { datasets: { cache: Record<string, unknown> }[] }
      >;
    };
    fresh.documents[
      "33333333-3333-4333-8333-333333333333"
    ]!.datasets[0]!.cache.staleAt = "2026-11-23T13:00:00Z";
    const test = mount(fresh, clock);
    await settled(test);
    const text = () => test.element!.shadowRoot!.textContent ?? "";
    expect(text()).not.toContain("out of date");
    clock.advance(2 * 60 * 60 * 1000);
    await settled(test);
    expect(text()).toContain("Prices may be out of date.");
    test.dispose();
  });
  it("pictures three items, one of each section first, and none sold out", () => {
    const item = (name: string, image: string | null, available = true) => ({
      id: name,
      name,
      description: "",
      price: 1,
      currency: "USD",
      available,
      image,
    });
    const photos = menuPhotos([
      { title: "A", items: [item("a1", "1"), item("a2", "2")] },
      { title: "B", items: [item("b1", "3", false), item("b2", "4")] },
      { title: "C", items: [item("c1", null)] },
      { title: "D", items: [item("d1", "5")] },
    ]);
    expect(photos.map(({ caption }) => caption)).toEqual(["a1", "b2", "d1"]);
  });

  it("reports an empty menu", async () => {
    const test = mount(emptyMenu);
    await settled(test);
    expect(test.states.at(-1)).toMatchObject({ state: "empty" });
    test.dispose();
  });
  it("formats prices and bounds the configuration", () => {
    expect(formatPrice(1200, "JPY", "en-US")).toBe("¥1,200");
    expect(formatPrice(3.5, "", "en-US")).toBe("3.50");
    const parsed = parseMenuConfig({ maximumItems: 900 });
    expect(parsed.ok && parsed.config.maximumItems).toBe(100);
  });

  it("keeps the open item and the category for a visitor who comes back", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const element = async (view?: Record<string, unknown>) => {
      const { mount: mounted } = renderFixture({
        definition: widget,
        manifest: widgetManifestSchema.parse(manifest),
        fixture: widgetFixtureSchema.parse({
          ...touchMenu,
          context: { interaction: { events: [], view } },
        }),
        container,
      });
      const found = mounted.element as HTMLElement & {
        updateComplete: Promise<unknown>;
      };
      await found.updateComplete;
      return found;
    };
    const first = await element();
    let view: unknown;
    first.addEventListener("tilecast-widget-view", (event) => {
      view = (event as CustomEvent).detail;
    });
    first.shadowRoot!.querySelectorAll<HTMLElement>(".item")[1]!.click();
    await first.updateComplete;
    expect(first.shadowRoot!.querySelector(".details-title")?.textContent).toBe(
      "Pepperoni",
    );
    expect(view).toMatchObject({ item: "t2" });
    container.replaceChildren();
    const again = await element(view as Record<string, unknown>);
    expect(again.shadowRoot!.querySelector(".details-title")?.textContent).toBe(
      "Pepperoni",
    );
  });
});
