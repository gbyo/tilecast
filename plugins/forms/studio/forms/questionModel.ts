import type {
  FormField,
  FormFieldControl,
  FormSchema,
  FormSelectOption,
} from "../types";
import {
  RESERVED_FIELD_KEYS,
  slugifyKey,
  uniqueKey,
  validateKey,
} from "./formKeys";
import { controlMeta, type FormsT } from "./formSchema";

/** The most questions one form can hold, as the Server enforces. */
export const MAX_QUESTIONS = 100;

/** An option with an identity that survives edits to its text. */
export type QuestionOption = FormSelectOption & { uid: string };

/** A field with an identity that survives edits to its key and position. */
export type Question = Omit<FormField, "options"> & {
  uid: string;
  options?: QuestionOption[];
};

/** The form as the builder edits it. */
export type FormDraft = {
  title: string;
  description: string;
  questions: Question[];
};

let nextUid = 0;
const uid = () => `q${++nextUid}`;

/**
 * Submitters see the form's name when its schema has no title, so the builder
 * edits that name as the title.
 */
export function toDraft(
  schema: FormSchema,
  name: string,
  t: FormsT,
): FormDraft {
  return {
    title: schema.title || name,
    description: schema.description ?? "",
    questions: (schema.fields ?? []).map((field) => toQuestion(field, t)),
  };
}

function toQuestion({ options, ...field }: FormField, t: FormsT): Question {
  const question: Question = { ...field, uid: uid() };
  if (options) {
    question.options = options.map((option) => ({ ...option, uid: uid() }));
  }
  // A text block without a description shows its label, so that is its text.
  if (
    field.control === "help_text" &&
    !field.description &&
    field.label !== t("controls.helpText.label")
  ) {
    question.description = field.label;
  }
  return question;
}

/** The schema to store. Text the author has not written yet gets a stand-in. */
export function toSchema(draft: FormDraft, t: FormsT): FormSchema {
  return {
    title: draft.title.trim() || t("create.untitled"),
    description: draft.description.trim(),
    fields: draft.questions.map((question) => toField(question, t)),
  };
}

// What a form's name and description in Studio may hold.
const MAX_NAME = 180;
const MAX_DESCRIPTION = 2000;

/** The name and description a form takes from its own text, within their limits. */
export function metadataOf(text: { title?: string; description?: string }): {
  name: string;
  description: string;
} {
  const shorten = (value: string, limit: number) =>
    [...value].slice(0, limit).join("").trim();
  return {
    name: shorten(text.title ?? "", MAX_NAME),
    description: shorten(text.description ?? "", MAX_DESCRIPTION),
  };
}

export function toField(question: Question, t: FormsT): FormField {
  const { options, ...rest } = question;
  const field: FormField & { uid?: string } = {
    ...rest,
    label: question.label.trim() || t("builder.question.untitled"),
  };
  delete field.uid;
  if (options) {
    field.options = options.map((option, index) =>
      storedOption(option, index, t),
    );
    // The stored value is trimmed, and the default must stay equal to it.
    const chosen = options.findIndex(
      (option) => option.value !== "" && option.value === question.default,
    );
    if (chosen >= 0) field.default = field.options[chosen]!.value;
  }
  return field;
}

function storedOption(
  option: QuestionOption,
  index: number,
  t: FormsT,
): FormSelectOption {
  const label =
    option.label.trim() || t("defaults.optionLabel", { n: index + 1 });
  return { label, value: option.value.trim() || label };
}

/** True when a key is what the builder would generate for the label. */
function isGeneratedKey(key: string, label: string): boolean {
  const base = slugifyKey(label || "question");
  return key === base || new RegExp(`^${base}_\\d+$`).test(key);
}

export function newQuestion(
  control: FormFieldControl,
  takenKeys: Iterable<string>,
  t: FormsT,
): Question {
  // A text block shows its description, so its label only names it here.
  const label = control === "help_text" ? t("controls.helpText.label") : "";
  const question: Question = {
    uid: uid(),
    key: uniqueKey(label || "question", takenKeys),
    label,
    control,
  };
  if (controlMeta(control).hasOptions) {
    question.options = [newOption(), newOption()];
  }
  return question;
}

export function newOption(): QuestionOption {
  return { uid: uid(), label: "", value: "" };
}

/**
 * Renames a question. Its key follows the text until something may refer to
 * the key: a published revision, a saved view, or the author's own choice.
 */
export function withLabel(
  question: Question,
  label: string,
  takenKeys: Iterable<string>,
  keyLocked: boolean,
): Question {
  if (keyLocked || !isGeneratedKey(question.key, question.label)) {
    return { ...question, label };
  }
  return { ...question, label, key: uniqueKey(label || "question", takenKeys) };
}

/**
 * Renames an option. Screens show the stored value, so it follows the text
 * unless the form was made with a value of its own, or a saved view filters by
 * the value and would no longer match.
 */
export function withOptionLabel(
  question: Question,
  optionUid: string,
  label: string,
  viewValues?: Set<string>,
): Question {
  let fallback = question.default;
  const options = question.options?.map((option) => {
    if (option.uid !== optionUid) return option;
    const follows =
      (option.value === "" || option.value === option.label) &&
      !viewValues?.has(option.value);
    if (!follows) return { ...option, label };
    if (fallback && fallback === option.value) fallback = label;
    return { ...option, label, value: label };
  });
  return { ...question, options, default: fallback };
}

/** Switches the answer type and drops the settings the new type cannot use. */
export function withControl(
  question: Question,
  control: FormFieldControl,
): Question {
  const meta = controlMeta(control);
  const next: Question = { ...question, control };
  delete next.default;
  if (!meta.hasOptions) delete next.options;
  else if (!next.options?.length) next.options = [newOption(), newOption()];
  if (!meta.numericBounds) {
    delete next.minimum;
    delete next.maximum;
  }
  if (!meta.lengthBounds) {
    delete next.minLength;
    delete next.maxLength;
  }
  if (meta.presentation) delete next.required;
  return next;
}

export function duplicateQuestion(
  question: Question,
  takenKeys: Iterable<string>,
): Question {
  return {
    ...question,
    uid: uid(),
    key: uniqueKey(question.label || "question", takenKeys),
    options: question.options?.map((option) => ({ ...option, uid: uid() })),
  };
}

export type DropEdge = "before" | "after";

/** Moves an item by index, keeping it inside the list. */
export function moveItem<T>(items: T[], from: number, to: number): T[] {
  const target = Math.max(0, Math.min(to, items.length - 1));
  if (from < 0 || from >= items.length || from === target) return items;
  const next = [...items];
  next.splice(target, 0, ...next.splice(from, 1));
  return next;
}

export function dropQuestion(
  questions: Question[],
  draggedUid: string,
  targetUid: string,
  edge: DropEdge,
): Question[] {
  const from = questions.findIndex((question) => question.uid === draggedUid);
  const over = questions.findIndex((question) => question.uid === targetUid);
  if (from < 0 || over < 0 || from === over) return questions;
  // Removing the dragged question shifts everything after it up by one.
  const gap = edge === "before" ? over : over + 1;
  return moveItem(questions, from, from < gap ? gap - 1 : gap);
}

/** Keys a new question must not take. */
export function takenKeys(
  questions: Question[],
  published: Iterable<string>,
  except?: string,
): Set<string> {
  const taken = new Set([...RESERVED_FIELD_KEYS, ...published]);
  for (const question of questions) {
    if (question.uid !== except) taken.add(question.key);
  }
  return taken;
}

/** What stops each question from being saved, by question. */
export function questionProblems(
  draft: FormDraft,
  t: FormsT,
): Map<string, string> {
  const problems = new Map<string, string>();
  for (const question of draft.questions) {
    const problem = questionProblem(question, draft.questions, t);
    if (problem) problems.set(question.uid, problem);
  }
  return problems;
}

function questionProblem(
  question: Question,
  all: Question[],
  t: FormsT,
): string | null {
  const otherKeys = all
    .filter((other) => other.uid !== question.uid)
    .map((other) => other.key);
  const key = validateKey(question.key, otherKeys, undefined, t);
  if (key) return key;
  const values = (question.options ?? []).map(
    (option, index) => storedOption(option, index, t).value,
  );
  if (new Set(values).size !== values.length) {
    return t("builder.problems.sameOption");
  }
  const { minimum, maximum, minLength, maxLength } = question;
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
    return t("builder.problems.range");
  }
  if (minLength && maxLength && minLength > maxLength) {
    return t("builder.problems.length");
  }
  return null;
}
