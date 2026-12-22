import { afterEach, describe, expect, it } from "vitest";
import {
  mountForTest,
  createManualClock,
  createTestContext,
} from "@tilecast/widget-sdk/testing";
import fixture from "../fixtures/default.json";
import {
  grid,
  LANGUAGES,
  litLetters,
  phrase,
  sentence,
  type ClockLanguage,
} from "./grids.ts";
import widget from "./index.ts";

afterEach(() => document.body.replaceChildren());

const say = (language: ClockLanguage, hours: number, minutes: number) =>
  sentence(language, phrase(language, hours, minutes));

describe.each(LANGUAGES)("%s grid", (language) => {
  const { rows, columns } = grid(language);

  it("is a rectangle", () => {
    expect(rows.every((row) => row.length === columns)).toBe(true);
  });

  it("lights exactly the sentence at every minute of the day", () => {
    const letters = rows.join("");
    for (let minute = 0; minute < 1440; minute++) {
      const words = phrase(language, Math.floor(minute / 60), minute % 60);
      const lit = litLetters(language, words);
      expect(lit, words.join(" ")).not.toBeNull();
      const positions = [...lit!].sort((a, b) => a - b);
      expect(positions.map((at) => letters[at]).join("")).toBe(words.join(""));
      // Words on one row need an unlit letter between them.
      const runs = positions.filter(
        (at, index) =>
          index === 0 || at % columns === 0 || positions[index - 1] !== at - 1,
      );
      expect(runs, words.join(" ")).toHaveLength(words.length);
    }
  });
});

it("says the time the way each language does", () => {
  expect(say("en", 10, 28)).toBe("It is twenty-five past ten");
  expect(say("en", 23, 45)).toBe("It is quarter to twelve");
  expect(say("en", 9, 4)).toBe("It is nine o’clock");
  expect(say("es", 12, 45)).toBe("Es la una menos cuarto");
  expect(say("es", 15, 30)).toBe("Son las tres y media");
  expect(say("fr", 12, 30)).toBe("Il est midi et demi");
  expect(say("fr", 23, 45)).toBe("Il est minuit moins le quart");
  expect(say("fr", 1, 35)).toBe("Il est deux heures moins vingt-cinq");
  expect(say("fr", 1, 0)).toBe("Il est une heure");
});

it("follows the screen's language and time zone", async () => {
  const test = mountForTest(widget, {
    config: { ...fixture.configuration, timezone: "UTC" },
    context: createTestContext({
      clock: createManualClock(Date.parse("2026-12-15T15:32:00Z")),
      locale: "es-MX",
      timeZone: "America/New_York",
    }),
  });
  await (test.element as unknown as { updateComplete: Promise<unknown> })
    .updateComplete;
  const root = test.element!.shadowRoot!;
  expect(root.querySelector(".clock")!.getAttribute("aria-label")).toBe(
    "Son las tres y media",
  );
  expect(root.querySelectorAll(".minute.lit")).toHaveLength(2);
  test.dispose();
});
