import { afterEach, expect, it } from "vitest";
import { mountForTest, createTestContext } from "@tilecast/widget-sdk/testing";
import fixture from "../fixtures/default.json";
import widget from "./index.ts";
import { parseWifiConfig, wifiPayload } from "./wifi.ts";

afterEach(() => document.body.replaceChildren());

const mount = async (config: Record<string, unknown>, locale = "en-US") => {
  const test = mountForTest(widget, {
    config: { ...fixture.configuration, ...config },
    context: createTestContext({ locale }),
  });
  await (test.element as unknown as { updateComplete: Promise<unknown> })
    .updateComplete;
  return { ...test, text: test.element!.shadowRoot!.textContent! };
};

it("writes the text phone cameras read", () => {
  const base = { hidden: false, security: "wpa" as const };
  expect(wifiPayload({ ...base, network: "Guest", password: "abc" })).toBe(
    "WIFI:T:WPA;S:Guest;P:abc;;",
  );
  expect(wifiPayload({ ...base, network: 'A;B:"C"', password: "x\\y,z" })).toBe(
    'WIFI:T:WPA;S:A\\;B\\:\\"C\\";P:x\\\\y\\,z;;',
  );
  expect(
    wifiPayload({
      network: "Open",
      password: "ignored",
      security: "open",
      hidden: true,
    }),
  ).toBe("WIFI:T:nopass;S:Open;H:true;;");
});

it("keeps the spaces of a name and a password", async () => {
  const exact = { network: "Guest ", password: " two  words " };
  const parsed = parseWifiConfig({ ...fixture.configuration, ...exact });
  expect(parsed).toMatchObject({ ok: true, config: exact });
  expect(wifiPayload({ ...exact, security: "wpa", hidden: false })).toBe(
    "WIFI:T:WPA;S:Guest ;P: two  words ;;",
  );
  const { element } = await mount(exact);
  const values = [...element!.shadowRoot!.querySelectorAll(".value span")];
  expect(values.map((value) => value.textContent)).toEqual([
    exact.network,
    exact.password,
  ]);
});

it("rejects a name or password no network can have", () => {
  const { configuration } = fixture;
  expect(
    parseWifiConfig({ ...configuration, network: "x".repeat(33) }).ok,
  ).toBe(false);
  expect(
    parseWifiConfig({ ...configuration, password: "x".repeat(64) }).ok,
  ).toBe(false);
});

it("shows the password only when the author asks for it", async () => {
  const shown = await mount({});
  expect(shown.text).toContain("bright-otter-42");
  const hidden = await mount({ showPassword: false });
  expect(hidden.text).not.toContain("bright-otter-42");
  expect(hidden.element!.shadowRoot!.querySelector(".code")).not.toBeNull();
  const open = await mount({ security: "open" });
  expect(open.text).not.toContain("bright-otter-42");
});

it("labels the sign in the screen's language", async () => {
  expect((await mount({}, "fr-CA")).text).toContain("Mot de passe");
  expect((await mount({}, "xx")).text).toContain("Password");
});

it("is empty without a network name", async () => {
  const test = await mount({ network: "" });
  expect(test.states.at(-1)).toMatchObject({ state: "empty" });
});
