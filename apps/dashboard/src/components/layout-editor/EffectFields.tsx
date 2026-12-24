import { Play, ListOrdered } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ENTRANCE_EFFECTS } from "@tilecast/player-runtime/layout-effects";
import type {
  LayoutEntrance,
  LayoutEntranceEffect,
  LayoutGradient,
  LayoutPlacement,
  LayoutShadow,
} from "../../api/types";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import {
  ColorField,
  InspectorSelect,
  NumberField,
  translatedOptions,
} from "./InspectorFields";

const fillOptions = [
  { value: "solid", labelKey: "effects.fillSolid" },
  { value: "linear", labelKey: "effects.fillLinear" },
  { value: "radial", labelKey: "effects.fillRadial" },
] as const;

/** A second color that is easy to tell from the first one. */
export function secondColor(from: string): string {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})([\da-f]{2})?$/i.exec(
    from,
  );
  // A blend from nothing makes text on a picture easier to read.
  if (!match || match[4] === "00") return "#000000CC";
  const channels = match.slice(1, 4).map((hex) => parseInt(hex, 16));
  const light =
    0.299 * channels[0]! + 0.587 * channels[1]! + 0.114 * channels[2]! > 110;
  return `#${channels
    .map((value) =>
      Math.round(light ? value * 0.55 : value + (255 - value) * 0.35)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
    .toUpperCase()}`;
}

/** Turns a color into a blend of two. */
export function GradientFields({
  id,
  from,
  value,
  onChange,
}: {
  id: string;
  /** The color that the blend starts with. */
  from: string;
  value?: LayoutGradient;
  onChange: (next: LayoutGradient | undefined) => void;
}) {
  const { t } = useTranslation("layouts");
  return (
    <>
      <InspectorSelect
        id={`${id}-gradient`}
        label={t("effects.fillStyle")}
        value={value?.type ?? "solid"}
        options={translatedOptions(fillOptions, t)}
        onChange={(next) => {
          if (next !== "linear" && next !== "radial")
            return onChange(undefined);
          const color = value?.color ?? secondColor(from);
          onChange(
            next === "linear"
              ? { type: next, color, angle: value?.angle ?? 180 }
              : { type: next, color },
          );
        }}
      />
      {value && (
        <div className="grid grid-cols-2 gap-3">
          <ColorField
            id={`${id}-gradient-color`}
            label={t("effects.secondColor")}
            value={value.color}
            onChange={(color) => onChange({ ...value, color })}
          />
          {value.type === "linear" && (
            <NumberField
              label={t("effects.angle")}
              // i18n-ignore: unit
              unit="°"
              value={value.angle ?? 180}
              max={360}
              onChange={(angle) => onChange({ ...value, angle })}
            />
          )}
        </div>
      )}
    </>
  );
}

const DEFAULT_SHADOW: LayoutShadow = {
  color: "#00000066",
  x: 0,
  y: 8,
  blur: 24,
};

export function ShadowFields({
  value,
  onChange,
}: {
  value?: LayoutShadow;
  onChange: (next: LayoutShadow | undefined) => void;
}) {
  const { t } = useTranslation("layouts");
  return (
    <>
      <label className="flex items-start gap-2 text-sm">
        <Switch
          checked={value !== undefined}
          onCheckedChange={(checked) =>
            onChange(checked ? DEFAULT_SHADOW : undefined)
          }
          className="mt-0.5"
        />
        <span>{t("effects.shadow")}</span>
      </label>
      {value && (
        <div className="grid grid-cols-2 gap-3">
          <ColorField
            id="placement-shadow"
            label={t("effects.shadowColor")}
            value={value.color}
            onChange={(color) => onChange({ ...value, color })}
          />
          <NumberField
            label={t("effects.shadowBlur")}
            unit="px"
            value={value.blur}
            max={200}
            onChange={(blur) => onChange({ ...value, blur })}
          />
          <NumberField
            label={t("effects.shadowX")}
            unit="px"
            value={value.x}
            min={-200}
            max={200}
            onChange={(x) => onChange({ ...value, x })}
          />
          <NumberField
            label={t("effects.shadowY")}
            unit="px"
            value={value.y}
            min={-200}
            max={200}
            onChange={(y) => onChange({ ...value, y })}
          />
        </div>
      )}
    </>
  );
}

export const entranceLabelKeys = {
  fade: "effects.entranceFade",
  "slide-up": "effects.entranceSlideUp",
  "slide-down": "effects.entranceSlideDown",
  "slide-left": "effects.entranceSlideLeft",
  "slide-right": "effects.entranceSlideRight",
  zoom: "effects.entranceZoom",
  wipe: "effects.entranceWipe",
  words: "effects.entranceWords",
} as const satisfies Record<LayoutEntranceEffect, string>;

/** Playlists have transitions of their own, and a group has no picture. */
export const canEnter = (item: LayoutPlacement) =>
  item.type !== "playlistZone" && item.primitive?.kind !== "group";

const seconds = (milliseconds: number) => milliseconds / 1000;
const milliseconds = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(value * 1000)));

export function EntranceFields({
  value,
  isText,
  onChange,
  play,
  stagger,
}: {
  value?: LayoutEntrance;
  isText: boolean;
  onChange: (
    change: (current?: LayoutEntrance) => LayoutEntrance | undefined,
  ) => void;
  /** Plays every entrance of the Layout on the canvas. */
  play: () => void;
  /** Set when several layers are selected. */
  stagger?: () => void;
}) {
  const { t } = useTranslation("layouts");
  const effects = ENTRANCE_EFFECTS.filter(
    (effect) => effect !== "words" || isText,
  );
  return (
    <>
      <InspectorSelect
        id="placement-entrance"
        label={t("effects.entrance")}
        description={t("effects.entranceHint")}
        value={value?.effect ?? "none"}
        options={[
          { value: "none", label: t("effects.entranceNone") },
          ...effects.map((effect) => ({
            value: effect,
            label: t(entranceLabelKeys[effect]),
          })),
        ]}
        onChange={(next) => {
          const effect = effects.find((known) => known === next);
          onChange((current) =>
            effect
              ? {
                  ...current,
                  effect,
                  // Words need the time to follow each other.
                  durationMs:
                    current?.durationMs ?? (effect === "words" ? 1200 : 800),
                }
              : undefined,
          );
        }}
      />
      {value && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <NumberField
              label={t("effects.duration")}
              // i18n-ignore: unit
              unit="s"
              value={seconds(value.durationMs)}
              min={0.1}
              max={5}
              step={0.1}
              onChange={(next) =>
                onChange(
                  (current) =>
                    current && {
                      ...current,
                      durationMs: milliseconds(next, 100, 5000),
                    },
                )
              }
            />
            <NumberField
              label={t("effects.delay")}
              // i18n-ignore: unit
              unit="s"
              value={seconds(value.delayMs ?? 0)}
              max={15}
              step={0.1}
              onChange={(next) =>
                onChange(
                  (current) =>
                    current && {
                      ...current,
                      delayMs: milliseconds(next, 0, 15_000),
                    },
                )
              }
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={play}>
              <Play aria-hidden="true" />
              {t("effects.play")}
            </Button>
            {stagger && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={stagger}
              >
                <ListOrdered aria-hidden="true" />
                {t("effects.stagger")}
              </Button>
            )}
          </div>
        </>
      )}
    </>
  );
}
