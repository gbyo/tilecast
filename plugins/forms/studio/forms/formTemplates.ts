import type { FormPreset, FormSchema } from "../types";
import type { FormsT } from "./formSchema";

export const FORM_TEMPLATES = [
  "blank",
  "announcement",
  "event",
  "shoutout",
  "photo",
  "poll",
] as const;

export type FormTemplateId = (typeof FORM_TEMPLATES)[number];

export function isFormTemplate(value: string | null): value is FormTemplateId {
  return FORM_TEMPLATES.some((template) => template === value);
}

/** The settings a new form starts with, apart from its questions. */
export function templatePreset(
  template: FormTemplateId,
): FormPreset | undefined {
  return template === "poll" ? "poll" : undefined;
}

/** The questions a new form starts with. */
export function templateSchema(
  template: FormTemplateId,
  t: FormsT,
): FormSchema {
  switch (template) {
    case "blank":
      return { title: "", description: "", fields: [] };
    case "announcement":
      return {
        title: t("templates.announcement.name"),
        description: "",
        fields: [
          {
            key: "headline",
            label: t("templates.announcement.headline"),
            control: "short_text",
            required: true,
          },
          {
            key: "message",
            label: t("templates.announcement.message"),
            control: "long_text",
            required: true,
          },
          {
            key: "photo",
            label: t("templates.fields.photo"),
            control: "image",
          },
        ],
      };
    case "event":
      return {
        title: t("templates.event.name"),
        description: "",
        fields: [
          {
            key: "event_name",
            label: t("templates.event.eventName"),
            control: "short_text",
            required: true,
          },
          {
            key: "starts_at",
            label: t("templates.event.startsAt"),
            control: "datetime",
            required: true,
          },
          {
            key: "location",
            label: t("templates.event.location"),
            control: "short_text",
          },
          {
            key: "details",
            label: t("templates.event.details"),
            control: "long_text",
          },
          {
            key: "photo",
            label: t("templates.fields.photo"),
            control: "image",
          },
        ],
      };
    case "shoutout":
      return {
        title: t("templates.shoutout.name"),
        description: "",
        fields: [
          {
            key: "recipient",
            label: t("templates.shoutout.recipient"),
            control: "short_text",
            required: true,
          },
          {
            key: "message",
            label: t("templates.shoutout.message"),
            control: "long_text",
            required: true,
          },
          {
            key: "from",
            label: t("templates.shoutout.from"),
            control: "short_text",
          },
        ],
      };
    case "photo":
      return {
        title: t("templates.photo.name"),
        description: "",
        fields: [
          {
            key: "caption",
            label: t("templates.photo.caption"),
            control: "short_text",
            required: true,
          },
          {
            key: "photo",
            label: t("templates.fields.photo"),
            control: "image",
            required: true,
          },
          {
            key: "taken_by",
            label: t("templates.photo.takenBy"),
            control: "short_text",
          },
        ],
      };
    case "poll":
      return {
        title: t("templates.poll.name"),
        description: "",
        fields: [
          {
            key: "vote",
            label: t("templates.poll.question"),
            control: "select",
            required: true,
            options: [t("templates.poll.yes"), t("templates.poll.no")].map(
              (label) => ({ value: label, label }),
            ),
          },
        ],
      };
  }
}
