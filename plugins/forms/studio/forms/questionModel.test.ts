import { describe, expect, it } from "vitest";
import type { PluginT } from "@tilecast/studio";
import { i18n } from "@tilecast/studio/testing";
import type en from "../locales/en.json";
import type { FormSchema } from "../types";
import {
  dropQuestion,
  duplicateQuestion,
  newQuestion,
  questionProblems,
  takenKeys,
  toDraft,
  toSchema,
  withControl,
  withLabel,
  withOptionLabel,
  toField,
  metadataOf,
} from "./questionModel";

const getPluginT = i18n.getFixedT.bind(i18n) as unknown as (
  lng: string,
  ns: string,
) => PluginT<typeof en>;
const t = getPluginT("en", "plugin.forms");

const schema: FormSchema = {
  title: "Lunch",
  fields: [
    { key: "a", label: "A", control: "short_text" },
    { key: "b", label: "B", control: "short_text" },
    { key: "c", label: "C", control: "short_text" },
  ],
};
const order = (questions: { key: string }[]) =>
  questions.map((question) => question.key).join("");

describe("questionModel", () => {
  it("fills in text the author has not written, so a draft always saves", () => {
    const draft = toDraft({ fields: [] }, "", t);
    draft.questions.push(newQuestion("select", [], t));
    expect(toSchema(draft, t)).toEqual({
      title: "Untitled form",
      description: "",
      fields: [
        {
          key: "question",
          label: "Untitled question",
          control: "select",
          options: [
            { label: "Option 1", value: "Option 1" },
            { label: "Option 2", value: "Option 2" },
          ],
        },
      ],
    });
  });

  it("edits the form name as the title when the schema has none", () => {
    expect(toDraft({ fields: [] }, "Lunch orders", t).title).toBe(
      "Lunch orders",
    );
  });

  it("derives the key from the text until something uses it", () => {
    const question = newQuestion("short_text", [], t);
    const named = withLabel(question, "Event name", [], false);
    expect(named.key).toBe("event_name");
    expect(withLabel(named, "Title", ["title"], false).key).toBe("title_2");
    // A published key and a key the author chose both stay.
    expect(withLabel(named, "Title", [], true).key).toBe("event_name");
    expect(withLabel({ ...named, key: "custom" }, "Title", [], false).key).toBe(
      "custom",
    );
  });

  it("never gives a new question a key the published form used", () => {
    const draft = toDraft(schema, "", t);
    const taken = takenKeys(draft.questions.slice(1), ["a"]);
    expect(
      withLabel(newQuestion("short_text", taken, t), "A", taken, false).key,
    ).toBe("a_2");
  });

  it("keeps a stored value that differs from its option's text", () => {
    const [question] = toDraft(
      {
        fields: [
          {
            key: "color",
            label: "Color",
            control: "select",
            default: "Blue",
            options: [
              { label: "Red", value: "r" },
              { label: "Blue", value: "Blue" },
            ],
          },
        ],
      },
      "",
      t,
    ).questions;
    const [red, blue] = question!.options!;
    const renamed = withOptionLabel(
      withOptionLabel(question!, red!.uid, "Crimson"),
      blue!.uid,
      "Navy",
    );
    expect(renamed.options).toMatchObject([
      { label: "Crimson", value: "r" },
      { label: "Navy", value: "Navy" },
    ]);
    expect(renamed.default).toBe("Navy");
  });

  it("keeps an option value that a saved view filters by", () => {
    const question = {
      ...newQuestion("select", [], t),
      options: [{ uid: "o", label: "Red", value: "Red" }],
    };
    expect(
      withOptionLabel(question, "o", "Crimson", new Set(["Red"])).options,
    ).toMatchObject([{ label: "Crimson", value: "Red" }]);
  });

  it("stores a default that equals its trimmed option", () => {
    const question = {
      ...newQuestion("select", [], t),
      default: "Red",
      options: [{ uid: "o", label: "Red", value: "Red" }],
    };
    expect(
      toField(withOptionLabel(question, "o", " Dark red "), t),
    ).toMatchObject({
      default: "Dark red",
      options: [{ label: "Dark red", value: "Dark red" }],
    });
  });

  it("shortens the name and description that Studio lists", () => {
    const metadata = metadataOf({
      title: "é".repeat(200),
      description: "d".repeat(3000),
    });
    expect(metadata.name).toHaveLength(180);
    expect(metadata.description).toHaveLength(2000);
  });

  it("drops settings the new type cannot use", () => {
    const question = {
      ...newQuestion("number", [], t),
      minimum: 1,
      required: true,
      default: "3",
    };
    const heading = withControl(question, "section");
    expect(heading.minimum).toBeUndefined();
    expect(heading.required).toBeUndefined();
    expect(heading.default).toBeUndefined();
    expect(withControl(question, "multi_select").options).toHaveLength(2);
  });

  it("drops a question on either side of another", () => {
    const { questions } = toDraft(schema, "", t);
    const [a, b, c] = questions.map((question) => question.uid);
    expect(order(dropQuestion(questions, a!, c!, "before"))).toBe("bac");
    expect(order(dropQuestion(questions, a!, c!, "after"))).toBe("bca");
    expect(order(dropQuestion(questions, c!, a!, "before"))).toBe("cab");
    expect(order(dropQuestion(questions, b!, a!, "after"))).toBe("abc");
  });

  it("gives a duplicate its own key", () => {
    const [question] = toDraft(schema, "", t).questions;
    const copy = duplicateQuestion(question!, ["a", "b"]);
    expect(copy.key).toBe("a_2");
    expect(copy.uid).not.toBe(question!.uid);
  });

  it("reports settings the Server would refuse", () => {
    const draft = toDraft(
      {
        fields: [
          { key: "n", label: "N", control: "number", minimum: 5, maximum: 1 },
          {
            key: "s",
            label: "S",
            control: "select",
            options: [
              { label: "Same", value: "Same" },
              { label: "Same", value: "Same" },
            ],
          },
          { key: "Bad key", label: "K", control: "short_text" },
          { key: "ok", label: "OK", control: "short_text" },
        ],
      },
      "",
      t,
    );
    const problems = questionProblems(draft, t);
    expect(draft.questions.map((q) => problems.has(q.uid))).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });
});
