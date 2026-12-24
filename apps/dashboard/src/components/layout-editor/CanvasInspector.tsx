import { useId, useMemo, useState } from "react";
import {
  AlignCenter,
  FileText,
  Image as ImageIcon,
  PaintBucket,
  Proportions,
  Timer,
  Waypoints,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  resolveInteractionLimits,
  WAY_BACK_CORNERS,
  type WayBackCorner,
} from "@tilecast/presentation-model";
import type {
  Asset,
  DataSource,
  LayoutDocument,
  LayoutInteractionLimits,
} from "../../api/types";
import { DataSourcePicker } from "../../content/DataSourcePicker";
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
import { Button } from "../ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "../ui/input-group";
import { GradientFields } from "./EffectFields";
import { InspectorSection, NumberField } from "./InspectorFields";
import { setDetailsSource } from "./detailsPage";
import { hasTapActions } from "./tapActions";
import { rescaleLayout } from "./rescaleLayout";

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
  key: Exclude<keyof LayoutInteractionLimits, "wayBack" | "record">;
  labelKey: string;
  hintKey: string;
  choices: readonly number[];
}[];

const wayBackCornerKeys = {
  bottom_left: "tap.wayBackCorners.bottomLeft",
  bottom_right: "tap.wayBackCorners.bottomRight",
  top_left: "tap.wayBackCorners.topLeft",
  top_right: "tap.wayBackCorners.topRight",
} as const;

function WayBackField({
  document,
  update,
}: {
  document: LayoutDocument;
  update: (change: (draft: LayoutDocument) => void) => void;
}) {
  const { t } = useTranslation("layouts");
  // No stored corner means the one of the first page, which can differ from
  // every fixed choice here.
  const options: { value: WayBackCorner | "inherit"; label: string }[] = [
    { value: "inherit", label: t("tap.wayBackInherit") },
    ...WAY_BACK_CORNERS.map((corner) => ({
      value: corner,
      label: t(wayBackCornerKeys[corner]),
    })),
  ];
  return (
    <Field>
      <FieldLabel htmlFor="session-wayBack">{t("tap.wayBack")}</FieldLabel>
      <Select<WayBackCorner | "inherit">
        value={document.interaction?.wayBack ?? "inherit"}
        items={options}
        onValueChange={(next) =>
          update((draft) => {
            const interaction = { ...draft.interaction };
            if (!next || next === "inherit") delete interaction.wayBack;
            else interaction.wayBack = next;
            if (Object.keys(interaction).length)
              draft.interaction = interaction;
            else delete draft.interaction;
          })
        }
      >
        <SelectTrigger id="session-wayBack" aria-label={t("tap.wayBack")}>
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
      <FieldDescription>{t("tap.wayBackHint")}</FieldDescription>
    </Field>
  );
}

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

/** Makes the Layout a page that shows the item a visitor selects. */
function DetailsPageField({
  document,
  sources,
  update,
}: {
  document: LayoutDocument;
  sources: DataSource[];
  update: (change: (draft: LayoutDocument) => void) => void;
}) {
  const { t } = useTranslation("layouts");
  return (
    <DataSourcePicker
      label={t("details.source")}
      description={t("details.hint")}
      value={document.interaction?.record?.dataSourceId ?? ""}
      sources={sources}
      allowCreate={false}
      onChange={(id) =>
        update((draft) =>
          setDetailsSource(
            draft,
            sources.find((source) => source.id === id),
          ),
        )
      }
    />
  );
}

/** The sizes that the Server accepts. */
const CANVAS_MIN = 320;
const CANVAS_MAX = 7680;

/**
 * A canvas side. It applies when the author finishes typing, because every size
 * rescales the layers and a half-typed number is not a size.
 */
function CanvasSizeField({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: number;
  onCommit: (value: number) => void;
}) {
  const id = useId();
  const [typed, setTyped] = useState<string>();
  const commit = () => {
    setTyped(undefined);
    const next = Math.round(Number(typed));
    if (!typed || !Number.isFinite(next)) return;
    const size = Math.min(CANVAS_MAX, Math.max(CANVAS_MIN, next));
    if (size !== value) onCommit(size);
  };
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <InputGroup>
        <InputGroupInput
          id={id}
          type="number"
          min={CANVAS_MIN}
          max={CANVAS_MAX}
          value={typed ?? value}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
            else if (event.key === "Escape") setTyped(undefined);
          }}
        />
        <InputGroupAddon align="inline-end">
          <span aria-hidden="true">{/* i18n-ignore: unit */}px</span>
        </InputGroupAddon>
      </InputGroup>
    </Field>
  );
}

export function CanvasInspector({
  document,
  detailsSources = [],
  opened = false,
  background,
  chooseBackground,
  update,
  openPageMap,
}: {
  /** The sources whose items a details page can show. */
  detailsSources?: DataSource[];
  document: LayoutDocument;
  /** Another Layout or a playlist opens this one, so a visit can show it. */
  opened?: boolean;
  /** The background image, once it is known. */
  background?: Asset;
  chooseBackground: () => void;
  openPageMap?: () => void;
  update: (change: (draft: LayoutDocument) => void) => void;
}) {
  const { t } = useTranslation("layouts");
  const recordSource = document.interaction?.record?.dataSourceId;
  const hasBackground = Boolean(document.canvas.backgroundAssetId);
  const presetValue = `${document.canvas.width}x${document.canvas.height}`;
  const orientationName =
    document.canvas.orientation === "landscape"
      ? t("orientation.landscape")
      : document.canvas.orientation === "portrait"
        ? t("orientation.portrait")
        : t("orientation.custom");
  return (
    <Accordion
      multiple
      defaultValue={["size", "background"]}
      className="grid gap-0"
    >
      <InspectorSection
        value="size"
        icon={Proportions}
        title={t("canvas.sizeTitle")}
      >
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
                rescaleLayout(draft, width!, height!);
                draft.canvas.orientation =
                  width! > height! ? "landscape" : "portrait";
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
          <CanvasSizeField
            label={t("inspector.fields.width")}
            value={document.canvas.width}
            onCommit={(value) =>
              update((d) => {
                rescaleLayout(d, value, d.canvas.height);
                d.canvas.orientation = "custom";
              })
            }
          />
          <CanvasSizeField
            label={t("inspector.fields.height")}
            value={document.canvas.height}
            onCommit={(value) =>
              update((d) => {
                rescaleLayout(d, d.canvas.width, value);
                d.canvas.orientation = "custom";
              })
            }
          />
        </div>
        <FieldDescription>{t("canvas.sizeHint")}</FieldDescription>
      </InspectorSection>
      <InspectorSection
        value="background"
        icon={PaintBucket}
        title={t("canvas.backgroundTitle")}
      >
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
        <GradientFields
          id="canvas-background"
          from={document.canvas.backgroundColor}
          value={document.canvas.backgroundGradient}
          onChange={(next) =>
            update((draft) => {
              if (next) draft.canvas.backgroundGradient = next;
              else delete draft.canvas.backgroundGradient;
            })
          }
        />
        <Field>
          <FieldLabel id="canvas-background-image">
            {t("canvas.backgroundImage")}
          </FieldLabel>
          {background && (
            <div className="flex min-w-0 items-center gap-2 text-sm">
              {background.thumbnailUrl && (
                <img
                  src={background.thumbnailUrl}
                  alt=""
                  className="h-9 w-16 shrink-0 rounded-sm border object-cover"
                />
              )}
              <span className="min-w-0 truncate">{background.name}</span>
            </div>
          )}
          <div
            role="group"
            aria-labelledby="canvas-background-image"
            className="flex flex-wrap gap-2"
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={chooseBackground}
            >
              <ImageIcon aria-hidden="true" />
              {hasBackground
                ? t("canvas.backgroundReplace")
                : t("canvas.backgroundChoose")}
            </Button>
            {hasBackground && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  update((draft) => {
                    delete draft.canvas.backgroundAssetId;
                    delete draft.canvas.backgroundVariantId;
                  })
                }
              >
                {t("canvas.backgroundRemove")}
              </Button>
            )}
          </div>
          <FieldDescription>{t("canvas.backgroundImageHint")}</FieldDescription>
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
      {(recordSource || detailsSources.length > 0) && (
        <InspectorSection
          value="details"
          icon={FileText}
          title={t("details.title")}
          summary={
            recordSource
              ? detailsSources.find((source) => source.id === recordSource)
                  ?.name
              : t("details.none")
          }
        >
          <DetailsPageField
            document={document}
            sources={detailsSources}
            update={update}
          />
        </InspectorSection>
      )}
      {(opened || hasTapActions(document)) && (
        <InspectorSection
          value="session"
          icon={Timer}
          title={t("tap.sessionTitle")}
        >
          {openPageMap && (
            <Button variant="outline" size="sm" onClick={openPageMap}>
              <Waypoints aria-hidden="true" />
              {t("pageMap.open")}
            </Button>
          )}
          <SessionLimitFields document={document} update={update} />
          <WayBackField document={document} update={update} />
        </InspectorSection>
      )}
    </Accordion>
  );
}
