import { describe, expect, it } from "vitest";
import type { FormField } from "../types";
import { answerPreview, answerText } from "./answers";
import type { FormsT } from "./formSchema";

const t = ((key: string) => key) as unknown as FormsT;
const field = (change: Partial<FormField>): FormField => ({
  key: "q",
  label: "Question",
  control: "short_text",
  ...change,
});
const options = [
  { value: "9", label: "9th" },
  { value: "10", label: "10th" },
];

describe("answerText", () => {
  it.each([
    [field({}), "Hello", "Hello"],
    [field({}), undefined, ""],
    [field({ control: "select", options }), "9", "9th"],
    // A choice that a later version removed keeps its stored value.
    [field({ control: "select", options }), "11", "11"],
    [field({ control: "multi_select", options }), ["9", "10"], "9th, 10th"],
    [field({ control: "boolean" }), true, "review.yes"],
    [field({ control: "boolean" }), false, "review.no"],
    [field({ control: "number" }), 1234.5, "1,234.5"],
    [field({ control: "date" }), "2027-01-15", "Jan 15, 2027"],
    [field({ control: "date" }), "", ""],
  ])("reads %o with %o as %s", (question, value, expected) => {
    expect(answerText(question, value, t, "en-US")).toBe(expected);
  });
});

it("previews the written answers that the title does not show", () => {
  const fields = [
    field({ key: "name" }),
    field({ key: "grade", control: "select", options }),
    field({ key: "why", control: "long_text" }),
  ];
  expect(
    answerPreview(
      { fields },
      { name: "Ava", grade: "9", why: "Ran the food drive." },
      "Ava",
    ),
  ).toBe("Ran the food drive.");
});
