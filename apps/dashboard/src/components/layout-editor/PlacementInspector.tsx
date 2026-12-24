import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  AppWindow,
  ArrowDown,
  ArrowUp,
  Crop,
  Database,
  Eye,
  Group,
  Italic,
  Move,
  Palette,
  Pointer,
  Replace,
  Sparkles,
  Ungroup,
  WrapText,
  type LucideIcon,
} from "lucide-react";
import { Link, useLocation } from "react-router";
import type {
  Asset,
  DataSource,
  LayoutPlacement,
  LayoutPrimitive,
  Playlist,
} from "../../api/types";
import { useAuth } from "../../auth/AuthProvider";
import { EntranceFields, GradientFields, ShadowFields } from "./EffectFields";
import {
  canEnter,
  entranceLabelKeys,
  translatedOptions,
} from "./inspectorOptions";
import {
  ColorField,
  InspectorSection,
  InspectorSelect,
  NumberField,
} from "./InspectorFields";
import { GroupVisibilityFields, TextContentFields } from "./LiveDataFields";
import { canRotate } from "./placementGeometry";
import { PlaylistZoneIssueAlert } from "./PlaylistZoneIssueAlert";
import type { PlaylistZoneIssue } from "./playlistZoneIssues";
import { Button, buttonVariants } from "../ui/button";
import { ButtonGroup } from "../ui/button-group";
import { Checkbox } from "../ui/checkbox";
import { Accordion } from "../studio/StudioAccordion";
import { Field, FieldLabel } from "../ui/field";
import { FontPicker, type FontChoice } from "../../fonts/FontPicker";
import { Slider } from "../ui/slider";
import { Switch } from "../ui/switch";
import { Toggle } from "../ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

const fitOptions = [
  { value: "contain", labelKey: "inspector.fitContain" },
  { value: "cover", labelKey: "inspector.fitCover" },
  { value: "stretch", labelKey: "inspector.fitStretch" },
] as const;

const zoneFallbackOptions = [
  { value: "background", labelKey: "inspector.zoneFallbackBackground" },
  { value: "previous", labelKey: "inspector.zoneFallbackPrevious" },
  { value: "hide", labelKey: "inspector.zoneFallbackHide" },
] as const;

const assetFallbackOptions = [
  { value: "hide", labelKey: "inspector.assetFallbackHide" },
  { value: "background", labelKey: "inspector.assetFallbackBackground" },
  { value: "previous", labelKey: "inspector.assetFallbackPrevious" },
] as const;

const fontOptions = [
  // i18n-ignore: font family names are identifiers, not language text
  { value: "Inter", label: "Inter" },
  // i18n-ignore: font family names are identifiers, not language text
  { value: "Roboto", label: "Roboto" },
  // i18n-ignore: font family names are identifiers, not language text
  { value: "Source Sans 3", label: "Source Sans 3" },
  // i18n-ignore: font family names are identifiers, not language text
  { value: "Noto Sans", label: "Noto Sans" },
];

const weightOptions = [400, 500, 600, 700, 800].map((weight) => ({
  value: String(weight),
  label: String(weight),
}));

const horizontalAlignment = [
  { value: "left", labelKey: "inspector.alignLeft", icon: AlignLeft },
  { value: "center", labelKey: "inspector.alignCenter", icon: AlignCenter },
  { value: "right", labelKey: "inspector.alignRight", icon: AlignRight },
] as const;
const verticalAlignment = [
  {
    value: "top",
    labelKey: "inspector.alignTop",
    icon: AlignVerticalJustifyStart,
  },
  {
    value: "center",
    labelKey: "inspector.alignMiddle",
    icon: AlignVerticalJustifyCenter,
  },
  {
    value: "bottom",
    labelKey: "inspector.alignBottom",
    icon: AlignVerticalJustifyEnd,
  },
] as const;

function AlignmentToggle<T extends string>({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: T;
  options: readonly {
    value: T;
    labelKey: (
      typeof horizontalAlignment | typeof verticalAlignment
    )[number]["labelKey"];
    icon: LucideIcon;
  }[];
  onChange: (next: T) => void;
}) {
  const { t } = useTranslation("layouts");
  return (
    <Field>
      <FieldLabel id={`${id}-label`}>{label}</FieldLabel>
      <ToggleGroup
        aria-labelledby={`${id}-label`}
        value={[value]}
        onValueChange={(values) => {
          const next = options.find((option) => option.value === values[0]);
          if (next) onChange(next.value);
        }}
        multiple={false}
        variant="outline"
        size="sm"
        spacing={1}
      >
        {options.map(({ value: option, labelKey, icon: Icon }) => (
          <ToggleGroupItem
            key={option}
            value={option}
            aria-label={`${label}: ${t(labelKey)}`}
          >
            <Icon size={15} aria-hidden="true" />
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Field>
  );
}

/**
 * Text font: the organization's library families first, then the bundled
 * fonts. A library choice keeps the bundled family as its fallback.
 */
function FontSelect({
  primitive,
  onChange,
}: {
  primitive: LayoutPrimitive;
  onChange: (next: FontChoice) => void;
}) {
  const { t } = useTranslation("layouts");
  return (
    <FontPicker
      id="text-font"
      label={t("inspector.fontLabel")}
      value={
        primitive.fontId
          ? { kind: "library", id: primitive.fontId }
          : { kind: "builtIn", value: primitive.fontFamily ?? "Inter" }
      }
      onChange={onChange}
      builtIn={fontOptions}
    />
  );
}

export function PlacementInspector({
  item,
  content,
  playlist,
  dataSources,
  update,
  arrange,
  group,
  ungroup,
  canGroup,
  rotate,
  replaceContent,
  crop,
  playEntrances,
  staggerEntrances,
  sameKind = true,
  zoneIssue,
  tapAction,
  tapSummary,
  details,
  openSections,
  onOpenSectionsChange,
}: {
  item: LayoutPlacement;
  /** Set on a details page. */
  details?: {
    dataSourceId: string;
    /** The fields of the item, for a text. */
    fields: string[];
    /** The selected Widget shows items of the same source. */
    widgetUsesSource: boolean;
  };
  content?: Asset;
  playlist?: Playlist;
  /** Items in this playlist zone's Playlist that the zone cannot play. */
  zoneIssue?: PlaylistZoneIssue;
  /** The tap action fields, when one item is selected. */
  tapAction?: ReactNode;
  tapSummary?: string;
  /** False when the selection mixes kinds that have different settings. */
  sameKind?: boolean;
  openSections: string[];
  onOpenSectionsChange: (sections: string[]) => void;
  dataSources: DataSource[];
  update: (change: (item: LayoutPlacement) => void) => void;
  arrange: (direction: "forward" | "backward") => void;
  group: () => void;
  ungroup: () => void;
  canGroup: boolean;
  /** Turns the selected layers, and keeps them on the canvas. */
  rotate: (degrees: number) => void;
  /** Chooses other content for the layer. Set for media, Widgets and playlists. */
  replaceContent?: () => void;
  /** Crops the picture on the canvas. */
  crop?: () => void;
  playEntrances: () => void;
  /** Set when several layers are selected. */
  staggerEntrances?: () => void;
}) {
  const { t } = useTranslation(["layouts", "common"]);
  const fit = translatedOptions(fitOptions, t);
  const zoneFallback = translatedOptions(zoneFallbackOptions, t);
  const assetFallback = translatedOptions(assetFallbackOptions, t);
  const location = useLocation();
  const auth = useAuth();
  const csrf = auth.status?.csrfToken ?? "";
  const updatePrimitive = (change: (primitive: LayoutPrimitive) => void) =>
    update((target) => {
      if (target.primitive) change(target.primitive);
    });
  const primitive = item.primitive;
  const boxRadius =
    item.type === "asset" || item.type === "playlistZone"
      ? (item.playback?.cornerRadius ?? 0)
      : undefined;
  const isText = sameKind && primitive?.kind === "text";
  const isGroup = sameKind && primitive?.kind === "group";
  const isShape =
    sameKind &&
    primitive !== undefined &&
    ["rectangle", "circle", "line"].includes(primitive.kind);
  const opacity = Math.round(item.opacity * 100);
  // A host can draw a website in a view of its own, which does not move.
  const provider = content?.widget?.provider;
  const webContent = provider === "website" || provider === "youtube";
  const replaceButton = replaceContent && (
    <Button type="button" variant="outline" onClick={replaceContent}>
      <Replace size={16} aria-hidden="true" />
      {t("swap.action")}
    </Button>
  );
  return (
    <div className="grid grid-cols-[minmax(0,1fr)]">
      {canGroup && (
        <KindSettings label={t("editor.menuGroup")}>
          <Button type="button" variant="secondary" onClick={group}>
            <Group size={16} aria-hidden="true" />
            {t("editor.menuGroup")}
          </Button>
        </KindSettings>
      )}
      {isText && (
        <KindSettings label={t("inspector.textTitle")}>
          <TextContentFields
            primitive={primitive}
            sources={dataSources}
            csrf={csrf}
            selectedItemSource={
              details?.fields.length ? details.dataSourceId : undefined
            }
            update={updatePrimitive}
          />
          <FontSelect
            primitive={primitive}
            onChange={(next) =>
              update((target) => {
                if (next.kind === "library") {
                  target.primitive!.fontId = next.id;
                  // The bundled family stays as the fallback.
                  target.primitive!.fontFamily ??= "Inter";
                } else {
                  delete target.primitive!.fontId;
                  target.primitive!.fontFamily =
                    next.value as LayoutPrimitive["fontFamily"];
                }
              })
            }
          />
          <div className="grid grid-cols-2 gap-3">
            <NumberField
              unit="px"
              label={t("inspector.sizeLabel")}
              value={primitive.fontSize ?? 48}
              min={8}
              max={600}
              onChange={(value) =>
                update((target) => (target.primitive!.fontSize = value))
              }
            />
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <InspectorSelect
                  id="text-weight"
                  label={t("inspector.weightLabel")}
                  value={String(primitive.fontWeight)}
                  options={weightOptions}
                  onChange={(next) =>
                    update(
                      (target) =>
                        (target.primitive!.fontWeight = Number(
                          next,
                        ) as LayoutPrimitive["fontWeight"]),
                    )
                  }
                />
              </div>
              <Toggle
                variant="outline"
                aria-label={t("effects.italic")}
                title={t("effects.italic")}
                pressed={primitive.italic ?? false}
                onPressedChange={(pressed) =>
                  update((target) => {
                    if (pressed) target.primitive!.italic = true;
                    else delete target.primitive!.italic;
                  })
                }
              >
                <Italic aria-hidden="true" />
              </Toggle>
            </div>
          </div>
          <ColorField
            id="text-color"
            label={t("inspector.textColorLabel")}
            value={primitive.color ?? "#000000"}
            onChange={(next) =>
              update((target) => (target.primitive!.color = next))
            }
          />
          <div className="grid grid-cols-2 gap-3">
            <AlignmentToggle
              id="text-align"
              label={t("inspector.alignLabel")}
              value={primitive.textAlign ?? "left"}
              options={horizontalAlignment}
              onChange={(next) =>
                update((target) => (target.primitive!.textAlign = next))
              }
            />
            <AlignmentToggle
              id="text-vertical-align"
              label={t("inspector.verticalAlignLabel")}
              value={primitive.verticalAlign ?? "center"}
              options={verticalAlignment}
              onChange={(next) =>
                update((target) => (target.primitive!.verticalAlign = next))
              }
            />
          </div>
        </KindSettings>
      )}
      {sameKind && item.type === "asset" && (
        <KindSettings label={t("inspector.assetTitle")}>
          {(replaceButton || crop) && (
            <div className="grid grid-cols-2 gap-2">
              {replaceButton}
              {crop && (
                <Button type="button" variant="outline" onClick={crop}>
                  <Crop size={16} aria-hidden="true" />
                  {t("crop.action")}
                </Button>
              )}
            </div>
          )}
          <InspectorSelect
            id="asset-fit"
            label={t("inspector.fitLabel")}
            value={item.playback?.fit ?? "contain"}
            options={fit}
            onChange={(next) =>
              update((target) => {
                target.playback = {
                  ...target.playback,
                  fit: next as "contain" | "cover" | "stretch",
                };
                if (next !== "cover") delete target.playback.crop;
              })
            }
          />
          <InspectorSelect
            id="asset-fallback"
            label={t("inspector.fallbackLabel")}
            value={item.playback?.fallback ?? "hide"}
            options={assetFallback}
            onChange={(next) =>
              update((target) => {
                target.playback = {
                  ...target.playback,
                  fallback: next as "hide" | "background" | "previous",
                };
              })
            }
          />
          {content?.type === "video" && (
            <>
              <label className="flex items-start gap-2 text-sm">
                <Switch
                  checked={item.playback?.muted ?? true}
                  onCheckedChange={(checked) =>
                    update((target) => {
                      target.playback = {
                        ...target.playback,
                        muted: checked === true,
                      };
                    })
                  }
                  className="mt-0.5"
                />
                <span>{t("inspector.mutedOption")}</span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <Switch
                  checked={item.playback?.loop ?? true}
                  onCheckedChange={(checked) =>
                    update((target) => {
                      target.playback = {
                        ...target.playback,
                        loop: checked === true,
                      };
                    })
                  }
                  className="mt-0.5"
                />
                <span>{t("inspector.loopOption")}</span>
              </label>
            </>
          )}
        </KindSettings>
      )}
      {sameKind && item.type === "playlistZone" && (
        <KindSettings label={t("inspector.zoneTitle")}>
          {zoneIssue && <PlaylistZoneIssueAlert issue={zoneIssue} />}
          {replaceButton}
          <div className="flex items-center gap-2">
            <div className="grid min-w-0 flex-1 text-sm">
              <span className="truncate font-medium">
                {playlist?.name ?? item.name}
              </span>
              <span className="text-muted-foreground">
                {t("common:count.items", { count: playlist?.itemCount ?? 0 })}
              </span>
            </div>
            <Link
              className={buttonVariants({ variant: "secondary", size: "sm" })}
              to={`/playlists/${item.playlistId}`}
            >
              {t("inspector.zoneEdit")}
            </Link>
          </div>
          <div className="grid gap-3">
            <InspectorSelect
              id="zone-fit"
              label={t("inspector.fitLabel")}
              value={item.playback?.fit ?? "contain"}
              options={fit}
              onChange={(next) =>
                update((target) => {
                  target.playback = {
                    ...target.playback,
                    fit: next as "contain" | "cover" | "stretch",
                  };
                })
              }
            />
            <InspectorSelect
              id="zone-fallback"
              label={t("inspector.fallbackLabel")}
              value={item.playback?.fallback ?? "background"}
              options={zoneFallback}
              onChange={(next) =>
                update((target) => {
                  target.playback = {
                    ...target.playback,
                    fallback: next as "hide" | "background" | "previous",
                  };
                })
              }
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={item.playback?.loop ?? true}
              onCheckedChange={(checked) =>
                update((target) => {
                  target.playback = {
                    ...target.playback,
                    loop: checked === true,
                  };
                })
              }
            />
            {t("inspector.zoneLoop")}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={item.playback?.muted ?? true}
              onCheckedChange={(checked) =>
                update((target) => {
                  target.playback = {
                    ...target.playback,
                    muted: checked === true,
                  };
                })
              }
            />
            {t("inspector.mutedOption")}
          </label>
        </KindSettings>
      )}
      {sameKind && item.type === "widget" && (
        <KindSettings label={t("inspector.widgetTitle")}>
          <p className="text-sm text-muted-foreground">
            {t("inspector.widgetAppearanceShared")}
          </p>
          {replaceButton}
          {/* Opens the Widget itself and carries a return path, instead of asking for confirmation
              and then abandoning the author at the Widget list. The Widget editor reports its own
              consumers, so the warning this dialog used to guess at is shown where it is
              actionable. */}
          {content ? (
            <Link
              className={buttonVariants({ variant: "secondary" })}
              to={`/widgets/${content.id}?returnTo=${encodeURIComponent(location.pathname)}`}
            >
              <AppWindow size={16} aria-hidden="true" />
              {t("inspector.widgetEdit")}
            </Link>
          ) : (
            <Button type="button" variant="secondary" disabled>
              <AppWindow size={16} aria-hidden="true" />
              {t("inspector.widgetEdit")}
            </Button>
          )}
        </KindSettings>
      )}
      {isShape && (
        <KindSettings label={t("inspector.shapeTitle")}>
          <div className="grid grid-cols-2 gap-3">
            <ColorField
              id="shape-fill"
              label={t("inspector.fillLabel")}
              value={primitive.fillColor ?? "#2D7FF9"}
              onChange={(next) =>
                update((target) => (target.primitive!.fillColor = next))
              }
            />
            <ColorField
              id="shape-stroke"
              label={t("inspector.strokeLabel")}
              value={primitive.strokeColor ?? "#FFFFFF"}
              onChange={(next) =>
                update((target) => (target.primitive!.strokeColor = next))
              }
            />
            <NumberField
              label={t("inspector.strokeWidthLabel")}
              unit="px"
              value={primitive.strokeWidth ?? 0}
              max={100}
              onChange={(value) =>
                update((target) => (target.primitive!.strokeWidth = value))
              }
            />
          </div>
          {primitive.kind !== "line" && (
            <GradientFields
              id="shape-fill"
              from={primitive.fillColor ?? "#2D7FF9"}
              value={primitive.fillGradient}
              onChange={(next) =>
                update((target) => {
                  if (next) target.primitive!.fillGradient = next;
                  else delete target.primitive!.fillGradient;
                })
              }
            />
          )}
        </KindSettings>
      )}
      {isGroup && (
        <KindSettings label={t("inspector.groupTitle")}>
          <Button type="button" variant="secondary" onClick={ungroup}>
            <Ungroup size={16} aria-hidden="true" />
            {t("editor.menuUngroup")}
          </Button>
        </KindSettings>
      )}
      <Accordion
        multiple
        value={openSections}
        onValueChange={(next) => onOpenSectionsChange(next.map(String))}
        className="grid grid-cols-1 gap-0"
      >
        <InspectorSection
          value="position"
          icon={Move}
          title={t("inspector.sectionPosition")}
        >
          <div className="grid grid-cols-2 gap-2">
            <NumberField
              // i18n-ignore: canvas coordinate abbreviation, not language text
              label="X"
              // i18n-ignore: canvas coordinate abbreviation, not language text
              short="X"
              value={item.x}
              onChange={(value) => update((target) => (target.x = value))}
            />
            <NumberField
              // i18n-ignore: canvas coordinate abbreviation, not language text
              label="Y"
              // i18n-ignore: canvas coordinate abbreviation, not language text
              short="Y"
              value={item.y}
              onChange={(value) => update((target) => (target.y = value))}
            />
            <NumberField
              label={t("inspector.fields.width")}
              short={t("inspector.fields.widthShort")}
              value={item.width}
              min={1}
              onChange={(value) => update((target) => (target.width = value))}
            />
            <NumberField
              label={t("inspector.fields.height")}
              short={t("inspector.fields.heightShort")}
              value={item.height}
              min={1}
              onChange={(value) => update((target) => (target.height = value))}
            />
          </div>
          {canRotate(item) && (
            <NumberField
              label={t("effects.rotation")}
              // i18n-ignore: unit
              unit="°"
              value={item.rotation ?? 0}
              min={-180}
              max={180}
              onChange={rotate}
            />
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">
              {t("inspector.orderLabel")}
            </span>
            <ButtonGroup>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                title={t("inspector.moveBackward")}
                aria-label={t("inspector.moveBackward")}
                onClick={() => arrange("backward")}
              >
                <ArrowDown aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                title={t("inspector.moveForward")}
                aria-label={t("inspector.moveForward")}
                onClick={() => arrange("forward")}
              >
                <ArrowUp aria-hidden="true" />
              </Button>
            </ButtonGroup>
          </div>
        </InspectorSection>
        <InspectorSection
          value="appearance"
          icon={Palette}
          title={t("inspector.sectionAppearance")}
          summary={opacity < 100 ? `${opacity}%` : undefined}
        >
          <Field>
            <FieldLabel htmlFor="placement-opacity">
              {t("inspector.opacityLabel")}
            </FieldLabel>
            <div className="flex items-center gap-3">
              <Slider
                id="placement-opacity"
                aria-label={t("inspector.opacityAria")}
                min={0}
                max={100}
                step={1}
                value={[opacity]}
                onValueChange={(next) =>
                  update(
                    (target) =>
                      (target.opacity =
                        Number(Array.isArray(next) ? (next[0] ?? 100) : next) /
                        100),
                  )
                }
                className="flex-1"
              />
              <output className="w-12 shrink-0 text-right text-sm tabular-nums">
                {opacity}%
              </output>
            </div>
          </Field>

          {isText && (
            <div className="grid grid-cols-2 gap-3">
              <ColorField
                id="text-background"
                label={t("inspector.fields.background")}
                value={primitive.backgroundColor ?? "#000000"}
                onChange={(next) =>
                  update((target) => (target.primitive!.backgroundColor = next))
                }
              />
              <NumberField
                label={t("inspector.fields.cornerRadius")}
                unit="px"
                value={primitive.cornerRadius ?? 0}
                max={1000}
                onChange={(value) =>
                  update((target) => (target.primitive!.cornerRadius = value))
                }
              />
              <NumberField
                label={t("inspector.borderLabel")}
                unit="px"
                value={primitive.borderWidth ?? 0}
                max={100}
                onChange={(value) =>
                  update((target) => (target.primitive!.borderWidth = value))
                }
              />
              <NumberField
                unit="px"
                label={t("inspector.paddingLabel")}
                value={primitive.padding ?? 0}
                max={300}
                onChange={(value) =>
                  update((target) => (target.primitive!.padding = value))
                }
              />
            </div>
          )}
          {isText && (
            <GradientFields
              id="text-background"
              from={primitive.backgroundColor ?? "#00000000"}
              value={primitive.backgroundGradient}
              onChange={(next) =>
                update((target) => {
                  if (next) target.primitive!.backgroundGradient = next;
                  else delete target.primitive!.backgroundGradient;
                })
              }
            />
          )}
          {sameKind && boxRadius !== undefined && (
            <NumberField
              label={t("inspector.fields.cornerRadius")}
              unit="px"
              value={boxRadius}
              max={1000}
              onChange={(value) =>
                update((target) => {
                  target.playback = { ...target.playback, cornerRadius: value };
                })
              }
            />
          )}
          {!isGroup && (
            <ShadowFields
              value={item.shadow}
              onChange={(next) =>
                update((target) => {
                  if (next && target.primitive?.kind !== "group")
                    target.shadow = { ...next };
                  else delete target.shadow;
                })
              }
            />
          )}
        </InspectorSection>
        {canEnter(item) && !webContent && (
          <InspectorSection
            value="animation"
            icon={Sparkles}
            title={t("effects.animation")}
            summary={
              item.entrance
                ? t(entranceLabelKeys[item.entrance.effect])
                : undefined
            }
          >
            <EntranceFields
              value={item.entrance}
              isText={isText}
              play={playEntrances}
              stagger={staggerEntrances}
              onChange={(change) =>
                update((target) => {
                  const next = canEnter(target)
                    ? change(target.entrance)
                    : undefined;
                  if (next) target.entrance = next;
                  else delete target.entrance;
                })
              }
            />
          </InspectorSection>
        )}
        {isText && (
          <InspectorSection
            value="spacing"
            icon={WrapText}
            title={t("inspector.sectionSpacing")}
          >
            <div className="grid grid-cols-2 gap-3">
              <NumberField
                label={t("inspector.lineHeightLabel")}
                value={primitive.lineHeight ?? 1.2}
                min={0.8}
                max={3}
                step={0.1}
                onChange={(value) =>
                  update((target) => (target.primitive!.lineHeight = value))
                }
              />
              <NumberField
                unit="px"
                label={t("inspector.letterSpacingLabel")}
                value={primitive.letterSpacing ?? 0}
                min={0}
                max={40}
                step={0.5}
                onChange={(value) =>
                  update((target) => (target.primitive!.letterSpacing = value))
                }
              />
            </div>
            <NumberField
              label={t("inspector.maxLinesLabel")}
              value={primitive.maximumLines ?? 4}
              min={1}
              max={100}
              onChange={(value) =>
                update((target) => (target.primitive!.maximumLines = value))
              }
            />
            <label className="flex items-start gap-2 text-sm">
              <Switch
                checked={primitive.autoFit ?? false}
                onCheckedChange={(checked) =>
                  update(
                    (target) => (target.primitive!.autoFit = checked === true),
                  )
                }
                className="mt-0.5"
              />
              <span>{t("inspector.autoFitLabel")}</span>
            </label>
            {primitive.autoFit && (
              <NumberField
                unit="px"
                label={t("inspector.minimumSizeLabel")}
                value={primitive.minimumFontSize ?? 8}
                min={8}
                max={300}
                onChange={(value) =>
                  update(
                    (target) => (target.primitive!.minimumFontSize = value),
                  )
                }
              />
            )}
          </InspectorSection>
        )}
        {sameKind &&
          item.type === "widget" &&
          (details?.widgetUsesSource || item.record) && (
            <InspectorSection
              value="data"
              icon={Database}
              title={t("inspector.sectionData")}
              summary={item.record ? t("details.fromSelected") : undefined}
            >
              <label className="flex items-start gap-2 text-sm">
                <Switch
                  checked={item.record === "selected"}
                  onCheckedChange={(checked) =>
                    update((target) => {
                      if (checked) target.record = "selected";
                      else delete target.record;
                    })
                  }
                  className="mt-0.5"
                />
                <span>{t("details.widgetSelected")}</span>
              </label>
            </InspectorSection>
          )}
        {isGroup && (
          <InspectorSection
            value="data"
            icon={Eye}
            title={t("inspector.visibilityLabel")}
            summary={t(
              primitive.binding
                ? "inspector.visibilityField"
                : "inspector.visibilityAlways",
            )}
          >
            <GroupVisibilityFields
              primitive={primitive}
              sources={dataSources}
              csrf={csrf}
              update={updatePrimitive}
            />
          </InspectorSection>
        )}
        {tapAction && (
          <InspectorSection
            value="tap"
            icon={Pointer}
            title={t("tap.title")}
            summary={tapSummary}
          >
            {tapAction}
          </InspectorSection>
        )}
      </Accordion>
    </div>
  );
}

/** The settings of the selected kind of item. They come first and never fold. */
function KindSettings({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className="grid grid-cols-[minmax(0,1fr)] gap-3 border-b border-border pt-1 pb-4"
    >
      {children}
    </section>
  );
}
