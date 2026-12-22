import { useMemo } from "react";
import { AlignCenter } from "lucide-react";
import { useTranslation } from "react-i18next";
import { resolveInteractionLimits } from "@tilecast/presentation-model";
import type { LayoutDocument, LayoutInteractionLimits } from "../../api/types";
import { useFormatLocale } from "../../i18n";
import { Field, FieldDescription, FieldLabel } from "../ui/field";
import { ColorInput } from "../ColorInput";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Accordion } from "../ui/accordion";
import { InspectorSection, NumberField } from "./PlacementInspector";
import { hasTapActions } from "./tapActions";

const canvasPresetOptions = [
  { value: "1920x1080", label: "1920 × 1080" },
  { value: "1080x1920", label: "1080 × 1920" },
  { value: "3840x2160", label: "3840 × 2160" },
  { value: "2160x3840", label: "2160 × 3840" },
];

/** The Server accepts 15 to 600, 5 to 30 and 60 to 1,800 seconds. */
const sessionLimits = [
  {
    key: "idleSeconds",
    labelKey: "tap.idle",
    hintKey: "tap.idleHint",
    choices: [15, 30, 60, 120, 300, 600],
  },
  {
    key: "warningSeconds",
    labelKey: "tap.warning",
    hintKey: "tap.warningHint",
    choices: [5, 10, 15, 20, 30],
  },
  {
    key: "maxSessionSeconds",
    labelKey: "tap.maximum",
    hintKey: "tap.maximumHint",
    choices: [60, 300, 600, 1_200, 1_800],
  },
] as const satisfies readonly {
  key: keyof LayoutInteractionLimits;
  labelKey: string;
  hintKey: string;
  choices: readonly number[];
}[];

function SessionLimitFields({
  document,
  update,
}: {
  document: LayoutDocument;
  update: (change: (draft: LayoutDocument) => void) => void;
}) {
  const { t } = useTranslation("layouts");
  const locale = useFormatLocale();
  const defaults = resolveInteractionLimits();
  const formats = useMemo(() => {
    const unit = (name: "minute" | "second") =>
      new Intl.NumberFormat(locale, {
        style: "unit",
        unit: name,
        unitDisplay: "long",
      });
    return { minute: unit("minute"), second: unit("second") };
  }, [locale]);
  const duration = (seconds: number) =>
    seconds >= 60 && seconds % 60 === 0
      ? formats.minute.format(seconds / 60)
      : formats.second.format(seconds);
  return (
    <>
      <p className="text-sm text-muted-foreground">{t("tap.sessionHint")}</p>
      {sessionLimits.map(({ key, labelKey, hintKey, choices }) => {
        const value = document.interaction?.[key] ?? defaults[key];
        const options = [...new Set([...choices, value])]
          .sort((a, b) => a - b)
          .map((seconds) => ({
            value: String(seconds),
            label: duration(seconds),
          }));
        return (
          <Field key={key}>
            <FieldLabel htmlFor={`session-${key}`}>{t(labelKey)}</FieldLabel>
            <Select
              value={String(value)}
              items={options}
              onValueChange={(next) =>
                update((draft) => {
                  const limits = { ...draft.interaction };
                  if (Number(next) === defaults[key]) delete limits[key];
                  else limits[key] = Number(next);
                  if (Object.keys(limits).length) draft.interaction = limits;
                  else delete draft.interaction;
                })
              }
            >
              <SelectTrigger id={`session-${key}`} aria-label={t(labelKey)}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldDescription>{t(hintKey)}</FieldDescription>
          </Field>
        );
      })}
    </>
  );
}

export function CanvasInspector({
  document,
  update,
}: {
  document: LayoutDocument;
  update: (change: (draft: LayoutDocument) => void) => void;
}) {
  const { t } = useTranslation("layouts");
  const presetValue = `${document.canvas.width}x${document.canvas.height}`;
  const orientationName =
    document.canvas.orientation === "landscape"
      ? t("orientation.landscape")
      : document.canvas.orientation === "portrait"
        ? t("orientation.portrait")
        : t("orientation.custom");
  const sizeTitle = t("canvas.sizeTitle");
  const backgroundTitle = t("canvas.backgroundTitle");
  const sessionTitle = t("tap.sessionTitle");
  return (
    <Accordion
      multiple
      defaultValue={[sizeTitle, backgroundTitle, sessionTitle]}
      className="grid gap-0"
    >
      <InspectorSection title={sizeTitle}>
        <Field>
          <FieldLabel htmlFor="canvas-preset">
            {t("canvas.presetLabel")}
          </FieldLabel>
          <Select
            value={presetValue}
            onValueChange={(next) => {
              const [width, height] = (next || presetValue)
                .split("x")
                .map(Number);
              update((draft) => {
                draft.canvas.width = width!;
                draft.canvas.height = height!;
                draft.canvas.orientation =
                  width! > height! ? "landscape" : "portrait";
                draft.placements = draft.placements.filter(
                  (item) =>
                    item.x + item.width <= width! &&
                    item.y + item.height <= height!,
                );
              });
            }}
            items={canvasPresetOptions}
          >
            <SelectTrigger
              id="canvas-preset"
              aria-label={t("canvas.presetLabel")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {canvasPresetOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberField
            label={t("inspector.fields.width")}
            unit="px"
            value={document.canvas.width}
            min={320}
            max={7680}
            onChange={(value) =>
              update((d) => {
                d.canvas.width = value;
                d.canvas.orientation = "custom";
              })
            }
          />
          <NumberField
            label={t("inspector.fields.height")}
            unit="px"
            value={document.canvas.height}
            min={320}
            max={7680}
            onChange={(value) =>
              update((d) => {
                d.canvas.height = value;
                d.canvas.orientation = "custom";
              })
            }
          />
        </div>
      </InspectorSection>
      <InspectorSection title={backgroundTitle}>
        <Field>
          <FieldLabel htmlFor="canvas-background">
            {t("inspector.fields.background")}
          </FieldLabel>
          <ColorInput
            id="canvas-background"
            allowAlpha
            validOnly
            value={document.canvas.backgroundColor}
            onChange={(next) =>
              update((d) => (d.canvas.backgroundColor = next))
            }
          />
        </Field>
        <NumberField
          label={t("canvas.safeArea")}
          unit="%"
          value={document.canvas.safeAreaPercent}
          min={0}
          max={20}
          step={1}
          onChange={(value) =>
            update((d) => (d.canvas.safeAreaPercent = value))
          }
        />
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <AlignCenter size={17} aria-hidden="true" />
          <span>
            {t("canvas.summary", {
              count: document.placements.length,
              orientation: orientationName,
            })}
          </span>
        </div>
      </InspectorSection>
      {hasTapActions(document) && (
        <InspectorSection title={sessionTitle}>
          <SessionLimitFields document={document} update={update} />
        </InspectorSection>
      )}
    </Accordion>
  );
}
