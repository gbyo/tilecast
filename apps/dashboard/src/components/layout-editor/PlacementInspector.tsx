import { useQueryClient } from "@tanstack/react-query";
import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AppWindow,
  ArrowDown,
  ArrowUp,
  Database,
  Group,
  Move,
  Palette,
  Pointer,
  Ungroup,
  WrapText,
  type LucideIcon,
} from "lucide-react";
import { Link, useLocation } from "react-router";
import type {
  Asset,
  DataSource,
  DataSourceProvider,
  LayoutPlacement,
  LayoutPrimitive,
  Playlist,
} from "../../api/types";
import { useAuth } from "../../auth/AuthProvider";
import { PlaylistZoneIssueAlert } from "./PlaylistZoneIssueAlert";
import type { PlaylistZoneIssue } from "./playlistZoneIssues";
import { Button, buttonVariants } from "../ui/button";
import { ButtonGroup } from "../ui/button-group";
import { Checkbox } from "../ui/checkbox";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "../studio/StudioAccordion";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "../ui/combobox";
import { Field, FieldDescription, FieldLabel } from "../ui/field";
import { Input } from "../ui/input";
import { ColorInput } from "../ColorInput";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "../ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { FontPicker, type FontChoice } from "../../fonts/FontPicker";
import { Slider } from "../ui/slider";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import {
  ConnectDataNotice,
  DataSourcePicker,
} from "../../content/DataSourcePicker";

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

const visibilityOptions = [
  { value: "always", labelKey: "inspector.visibilityAlways" },
  { value: "field", labelKey: "inspector.visibilityField" },
] as const;

const contentModeOptions = [
  { value: "static", labelKey: "inspector.contentStatic" },
  { value: "dynamic", labelKey: "inspector.contentDynamic" },
] as const;
/** Only on a details page. */
const selectedItemOption = {
  value: "selected",
  labelKey: "details.fromSelected",
} as const;

const formatOptions = [
  { value: "text", labelKey: "inspector.formatText" },
  { value: "date-short", labelKey: "inspector.formatDateShort" },
  { value: "date-long", labelKey: "inspector.formatDateLong" },
  { value: "number", labelKey: "inspector.formatNumber" },
  { value: "integer", labelKey: "inspector.formatInteger" },
  { value: "currency", labelKey: "inspector.formatCurrency" },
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

function translatedOptions<const T extends string>(
  options: readonly { value: string; labelKey: T }[],
  t: (key: T) => string,
): { value: string; label: string }[] {
  return options.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
}

const weightOptions = [400, 500, 600, 700, 800].map((weight) => ({
  value: String(weight),
  label: String(weight),
}));

export function NumberField({
  label,
  value,
  onChange,
  min = 0,
  max = 7680,
  step = 1,
  unit,
  short,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  /** Shown inside the control in place of the label above it. */
  short?: string;
}) {
  const id = `layout-number-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${useId()}`;
  return (
    <Field>
      {short === undefined && <FieldLabel htmlFor={id}>{label}</FieldLabel>}
      <InputGroup title={short === undefined ? undefined : label}>
        {short !== undefined && (
          <InputGroupAddon align="inline-start">
            <span aria-hidden="true">{short}</span>
          </InputGroupAddon>
        )}
        <InputGroupInput
          id={id}
          aria-label={short === undefined ? undefined : label}
          type="number"
          min={min}
          max={max}
          step={step}
          value={Number(value.toFixed(2))}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        {unit ? (
          <InputGroupAddon align="inline-end">
            <span aria-hidden="true">{unit}</span>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
    </Field>
  );
}

/**
 * Inspector controls under a heading that folds. A folded section shows
 * `summary`, so its current setting is visible without opening it.
 */
export function InspectorSection({
  value,
  icon: Icon,
  title,
  summary,
  children,
}: {
  value: string;
  icon: LucideIcon;
  title: string;
  summary?: string;
  children: ReactNode;
}) {
  return (
    <AccordionItem value={value}>
      <AccordionTrigger className="cursor-pointer items-center gap-2 rounded-lg border-0 py-3 hover:no-underline focus-visible:border-transparent focus-visible:ring-2 focus-visible:ring-ring [&>svg]:ms-0">
        <Icon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="shrink-0">{title}</span>{" "}
        <span className="min-w-0 flex-1 truncate text-end font-normal text-muted-foreground group-aria-expanded/accordion-trigger:invisible">
          {summary}
        </span>
      </AccordionTrigger>
      <AccordionContent className="grid gap-3 pt-0 pb-4">
        {children}
      </AccordionContent>
    </AccordionItem>
  );
}

function AlignmentToggle({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const { t } = useTranslation("layouts");
  return (
    <Field>
      <FieldLabel id={`${id}-label`}>{label}</FieldLabel>
      <ToggleGroup
        aria-labelledby={`${id}-label`}
        value={[value]}
        onValueChange={(values) => {
          const next = values[0];
          if (next) onChange(next);
        }}
        multiple={false}
        variant="outline"
        size="sm"
        spacing={1}
      >
        <ToggleGroupItem
          value="left"
          aria-label={`${label}: ${t("inspector.alignLeft")}`}
        >
          <AlignLeft size={15} aria-hidden="true" />
        </ToggleGroupItem>
        <ToggleGroupItem
          value="center"
          aria-label={`${label}: ${t("inspector.alignCenter")}`}
        >
          <AlignCenter size={15} aria-hidden="true" />
        </ToggleGroupItem>
        <ToggleGroupItem
          value="right"
          aria-label={`${label}: ${t("inspector.alignRight")}`}
        >
          <AlignRight size={15} aria-hidden="true" />
        </ToggleGroupItem>
      </ToggleGroup>
    </Field>
  );
}

function InspectorSelect({
  id,
  label,
  value,
  options,
  onChange,
  description,
}: {
  id: string;
  label: string;
  value: string;
  options: { value: string; label: string; disabled?: boolean }[];
  onChange: (next: string) => void;
  description?: string;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select
        value={value}
        onValueChange={(next) => onChange(next ?? value)}
        items={options}
      >
        <SelectTrigger id={id} aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              disabled={option.disabled}
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {description ? <FieldDescription>{description}</FieldDescription> : null}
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

function ColorField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <ColorInput
        id={id}
        allowAlpha
        validOnly
        value={value}
        onChange={onChange}
      />
    </Field>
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
}) {
  const { t } = useTranslation(["layouts", "common"]);
  const fit = translatedOptions(fitOptions, t);
  const zoneFallback = translatedOptions(zoneFallbackOptions, t);
  const assetFallback = translatedOptions(assetFallbackOptions, t);
  const visibility = translatedOptions(visibilityOptions, t);
  const contentMode = translatedOptions(
    details ? [...contentModeOptions, selectedItemOption] : contentModeOptions,
    t,
  ).map((option) => ({
    ...option,
    // Without the fields of the source, there is nothing to show yet.
    disabled: option.value === "selected" && !details?.fields.length,
  }));
  const format = translatedOptions(formatOptions, t);
  const location = useLocation();
  const auth = useAuth();
  const queryClient = useQueryClient();
  const csrf = auth.status?.csrfToken ?? "";
  // Connecting data from the empty state must also apply the binding, matching what selecting an
  // existing source does. The refreshed list is awaited so the new source's own first field is
  // used, rather than guessing a field name the source may not have.
  const bindNewDataSource = async (
    dataSourceId: string,
    apply: (binding: { dataSourceId: string; field: string }) => void,
  ) => {
    await queryClient.invalidateQueries({ queryKey: ["layout-data-sources"] });
    const refreshed = queryClient.getQueryData<{ items: DataSource[] }>([
      "layout-data-sources",
    ]);
    const created = refreshed?.items?.find(
      (source) => source.id === dataSourceId,
    );
    apply({
      dataSourceId,
      field: (created ? structuredFields(created)[0] : undefined) ?? "title",
    });
  };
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
          {primitive.binding && (
            <p className="text-sm text-muted-foreground">
              {t("inspector.textFromData")}
            </p>
          )}
          {!primitive.binding && (
            <Field>
              <FieldLabel htmlFor="text-static">
                {t("inspector.staticTextLabel")}
              </FieldLabel>
              <Textarea
                id="text-static"
                value={primitive.text ?? ""}
                onChange={(event) =>
                  update((target) => {
                    target.primitive!.text = event.target.value;
                  })
                }
              />
            </Field>
          )}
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
          <div className="grid grid-cols-2 gap-3">
            <ColorField
              id="text-color"
              label={t("inspector.textColorLabel")}
              value={primitive.color ?? "#000000"}
              onChange={(next) =>
                update((target) => (target.primitive!.color = next))
              }
            />
            <AlignmentToggle
              id="text-align"
              label={t("inspector.alignLabel")}
              value={primitive.textAlign ?? "center"}
              onChange={(next) =>
                update(
                  (target) =>
                    (target.primitive!.textAlign =
                      next as LayoutPrimitive["textAlign"]),
                )
              }
            />
          </div>
        </KindSettings>
      )}
      {sameKind && item.type === "asset" && (
        <KindSettings label={t("inspector.assetTitle")}>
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
        className="grid gap-0"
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
        </InspectorSection>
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
          </InspectorSection>
        )}
        {isText && (
          <InspectorSection
            value="data"
            icon={Database}
            title={t("inspector.sectionData")}
            summary={primitive.binding?.field}
          >
            {!primitive.binding && !details && dataSources.length === 0 ? (
              <ConnectDataNotice
                message={t("inspector.textConnectHint")}
                createProviders={BINDABLE_PROVIDERS}
                csrf={csrf}
                onCreated={(dataSourceId) =>
                  void bindNewDataSource(dataSourceId, (binding) =>
                    update((target) => {
                      target.primitive!.binding = {
                        ...binding,
                        format: "text",
                      };
                    }),
                  )
                }
              />
            ) : (
              <InspectorSelect
                id="text-content-mode"
                label={t("inspector.contentModeLabel")}
                value={
                  primitive.binding?.record ??
                  (primitive.binding ? "dynamic" : "static")
                }
                options={contentMode}
                onChange={(next) =>
                  update((target) => {
                    if (next === "static") {
                      delete target.primitive!.binding;
                      return;
                    }
                    if (next === "selected") {
                      const field = details?.fields[0];
                      if (!details || !field) return;
                      target.primitive!.binding = {
                        dataSourceId: details.dataSourceId,
                        field,
                        record: "selected",
                        format: "text",
                      };
                      return;
                    }
                    const source = dataSources[0];
                    if (source)
                      target.primitive!.binding = {
                        dataSourceId: source.id,
                        field: structuredFields(source)[0] ?? "title",
                        format: "text",
                      };
                  })
                }
              />
            )}
            {primitive.binding && (
              <div className="grid gap-4">
                {!primitive.binding.record && (
                  <DataSourcePicker
                    value={primitive.binding.dataSourceId}
                    sources={dataSources}
                    csrf={csrf}
                    allowEmpty={false}
                    onChange={(dataSourceId) =>
                      update((target) => {
                        const source = dataSources.find(
                          (asset) => asset.id === dataSourceId,
                        );
                        target.primitive!.binding = {
                          ...target.primitive!.binding!,
                          dataSourceId,
                          field: source
                            ? (structuredFields(source)[0] ?? "title")
                            : "title",
                        };
                      })
                    }
                  />
                )}
                <BindingFieldSelect
                  id="text-field"
                  value={primitive.binding.field}
                  fields={
                    primitive.binding.record
                      ? (details?.fields ?? [])
                      : structuredFields(
                          dataSources.find(
                            (asset) =>
                              asset.id === primitive.binding!.dataSourceId,
                          ),
                        )
                  }
                  onChange={(next) =>
                    update(
                      (target) => (target.primitive!.binding!.field = next),
                    )
                  }
                />
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="text-prefix">
                      {t("inspector.prefixLabel")}
                    </FieldLabel>
                    <Input
                      id="text-prefix"
                      value={primitive.binding.prefix ?? ""}
                      onChange={(event) =>
                        update(
                          (target) =>
                            (target.primitive!.binding!.prefix =
                              event.target.value),
                        )
                      }
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="text-suffix">
                      {t("inspector.suffixLabel")}
                    </FieldLabel>
                    <Input
                      id="text-suffix"
                      value={primitive.binding.suffix ?? ""}
                      onChange={(event) =>
                        update(
                          (target) =>
                            (target.primitive!.binding!.suffix =
                              event.target.value),
                        )
                      }
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel htmlFor="text-fallback">
                    {t("inspector.fallbackTextLabel")}
                  </FieldLabel>
                  <Input
                    id="text-fallback"
                    value={primitive.binding.fallbackText ?? ""}
                    onChange={(event) =>
                      update(
                        (target) =>
                          (target.primitive!.binding!.fallbackText =
                            event.target.value),
                      )
                    }
                  />
                </Field>
                <InspectorSelect
                  id="text-format"
                  label={t("inspector.formatLabel")}
                  value={primitive.binding.format ?? "text"}
                  options={format}
                  onChange={(next) =>
                    update(
                      (target) =>
                        (target.primitive!.binding!.format =
                          next as NonNullable<
                            LayoutPrimitive["binding"]
                          >["format"]),
                    )
                  }
                />
                <label className="flex items-start gap-2 text-sm">
                  <Switch
                    checked={primitive.binding.hideWhenEmpty ?? false}
                    onCheckedChange={(checked) =>
                      update(
                        (target) =>
                          (target.primitive!.binding!.hideWhenEmpty =
                            checked === true),
                      )
                    }
                    className="mt-0.5"
                  />
                  <span>{t("inspector.hideWhenEmpty")}</span>
                </label>
              </div>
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
            icon={Database}
            title={t("inspector.sectionData")}
            summary={primitive.binding?.field}
          >
            {!primitive.binding && dataSources.length === 0 ? (
              <ConnectDataNotice
                message={t("inspector.groupConnectHint")}
                createProviders={BINDABLE_PROVIDERS}
                csrf={csrf}
                onCreated={(dataSourceId) =>
                  void bindNewDataSource(dataSourceId, (binding) =>
                    update((target) => {
                      target.primitive!.binding = {
                        ...binding,
                        hideWhenEmpty: true,
                      };
                    }),
                  )
                }
              />
            ) : (
              <InspectorSelect
                id="group-visibility"
                label={t("inspector.visibilityLabel")}
                value={primitive.binding ? "field" : "always"}
                options={visibility}
                onChange={(next) =>
                  update((target) => {
                    if (next === "always") {
                      delete target.primitive!.binding;
                      return;
                    }
                    const source = dataSources[0];
                    if (source)
                      target.primitive!.binding = {
                        dataSourceId: source.id,
                        field: structuredFields(source)[0] ?? "title",
                        hideWhenEmpty: true,
                      };
                  })
                }
              />
            )}
            {primitive.binding && (
              <div className="grid gap-4 sm:grid-cols-2">
                <DataSourcePicker
                  value={primitive.binding.dataSourceId}
                  sources={dataSources}
                  csrf={csrf}
                  allowEmpty={false}
                  onChange={(dataSourceId) =>
                    update(
                      (target) =>
                        (target.primitive!.binding!.dataSourceId =
                          dataSourceId),
                    )
                  }
                />
                <BindingFieldSelect
                  id="group-field"
                  value={primitive.binding.field}
                  fields={structuredFields(
                    dataSources.find(
                      (asset) => asset.id === primitive.binding!.dataSourceId,
                    ),
                  )}
                  onChange={(next) =>
                    update(
                      (target) => (target.primitive!.binding!.field = next),
                    )
                  }
                />
              </div>
            )}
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

function BindingFieldSelect({
  id,
  value,
  fields,
  onChange,
}: {
  id: string;
  value: string;
  fields: string[];
  onChange: (next: string) => void;
}) {
  const { t } = useTranslation("layouts");
  return (
    <Field>
      <FieldLabel htmlFor={id}>{t("inspector.fieldLabel")}</FieldLabel>
      <Combobox
        items={fields}
        value={value}
        onValueChange={(next) => {
          if (typeof next === "string" && next) onChange(next);
        }}
      >
        <ComboboxInput
          id={id}
          aria-label={t("inspector.fieldLabel")}
          placeholder={t("inspector.fieldSearch")}
        />
        <ComboboxContent>
          <ComboboxEmpty>{t("inspector.fieldEmpty")}</ComboboxEmpty>
          <ComboboxList>
            {(field: string) => (
              <ComboboxItem key={field} value={field}>
                {field}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </Field>
  );
}

/** Layout bindings accept only structured Data Sources (server-enforced). */
const BINDABLE_PROVIDERS: DataSourceProvider[] = ["csv", "json"];

export function structuredFields(source?: DataSource): string[] {
  if (!source || !BINDABLE_PROVIDERS.includes(source.provider)) return [];
  const config = source.configuration as {
    mapping?: { valueFields?: Record<string, string> };
  };
  return [
    "title",
    "subtitle",
    "date",
    "author",
    "description",
    ...Object.keys(config.mapping?.valueFields ?? {}),
  ];
}
