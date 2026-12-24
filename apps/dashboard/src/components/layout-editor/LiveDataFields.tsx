import { ChevronRight, Database, Keyboard } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  DataSource,
  LayoutBinding,
  LayoutPrimitive,
} from "../../api/types";
import { sourceIcon } from "../../content/dataSourceProviderMeta";
import {
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../studio/StudioCollapsible";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Field, FieldDescription, FieldLabel, FieldTitle } from "../ui/field";
import { Input } from "../ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "../ui/item";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { BoundText } from "./BoundText";
import { InspectorSelect } from "./InspectorFields";
import { translatedOptions } from "./inspectorOptions";
import { formatsFor } from "./liveValues";
import { useLiveValuePicker, useLiveValues } from "./useLiveValuePicker";

type Update = (change: (primitive: LayoutPrimitive) => void) => void;

const visibilityOptions = [
  { value: "always", labelKey: "inspector.visibilityAlways" },
  { value: "field", labelKey: "inspector.visibilityField" },
] as const;

const chosenOf = (binding: LayoutBinding | undefined) =>
  binding && {
    dataSourceId: binding.dataSourceId,
    selected: binding.record === "selected",
  };

/** The value in use, as a button that chooses another one. */
function LiveValueButton({
  binding,
  sources,
  onOpen,
}: {
  binding: LayoutBinding;
  sources: DataSource[];
  onOpen: () => void;
}) {
  const { t } = useTranslation(["layouts", "content"]);
  const { source, values, loading, error } = useLiveValues(chosenOf(binding));
  const saved = sources.find(({ id }) => id === binding.dataSourceId);
  const value = values.find(({ field }) => field === binding.field);
  const label = value?.label ?? binding.field;
  const from = binding.record ? t("details.fromSelected") : saved?.name;
  return (
    <Field>
      <FieldTitle>{t("liveData.valueLabel")}</FieldTitle>
      <Item
        variant="outline"
        size="sm"
        render={
          <button
            type="button"
            className="flex-nowrap text-left hover:bg-muted"
            aria-haspopup="dialog"
          />
        }
        onClick={onOpen}
      >
        <ItemMedia variant="icon" aria-hidden="true">
          {saved ? sourceIcon(saved.provider, undefined, 18) : <Database />}
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-2 break-words">
            {value?.value ? (
              <BoundText binding={binding} source={source} />
            ) : (
              label
            )}
          </ItemTitle>
          <ItemDescription className="line-clamp-2">
            {value?.value
              ? [label, from].filter(Boolean).join(" · ")
              : value
                ? t("liveData.emptyNow")
                : from}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <ChevronRight className="size-4" aria-hidden="true" />
        </ItemActions>
      </Item>
      {error && !saved ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t("content:dataSources.picker.missingAlert")}
          </AlertDescription>
        </Alert>
      ) : (
        !loading &&
        !error &&
        !value && (
          <Alert variant="destructive">
            <AlertDescription>
              {t("liveData.missingValue", { field: binding.field })}
            </AlertDescription>
          </Alert>
        )
      )}
    </Field>
  );
}

/** The words of a text: typed here, or a value from a Data Source. */
export function TextContentFields({
  primitive,
  sources,
  csrf,
  selectedItemSource,
  update,
}: {
  primitive: LayoutPrimitive;
  sources: DataSource[];
  csrf: string;
  selectedItemSource?: string;
  update: Update;
}) {
  const { t } = useTranslation("layouts");
  const { binding } = primitive;
  const { open, picker } = useLiveValuePicker({
    binding,
    sources,
    csrf,
    selectedItemSource,
    onChoose: (bind) =>
      update((target) => {
        target.binding = bind(target.binding);
      }),
  });
  const { values } = useLiveValues(chosenOf(binding));
  if (!binding)
    return (
      <>
        <Field>
          <FieldLabel htmlFor="text-static">
            {t("inspector.staticTextLabel")}
          </FieldLabel>
          <Textarea
            id="text-static"
            value={primitive.text ?? ""}
            onChange={(event) =>
              update((target) => {
                target.text = event.target.value;
              })
            }
          />
        </Field>
        <Field>
          <Button type="button" variant="outline" onClick={open}>
            <Database aria-hidden="true" />
            {t("liveData.use")}
          </Button>
          <FieldDescription>{t("liveData.useHint")}</FieldDescription>
        </Field>
        {picker}
      </>
    );
  const change = (apply: (target: LayoutBinding) => void) =>
    update((target) => {
      if (target.binding) apply(target.binding);
    });
  const format = binding.format ?? "text";
  const formats = formatsFor(
    values.find(({ field }) => field === binding.field)?.type,
    format,
  ).map(({ value, label }) => ({ value, label: t(`inspector.${label}`) }));
  const words = [
    { key: "prefix", id: "text-before", label: t("liveData.before") },
    { key: "suffix", id: "text-after", label: t("liveData.after") },
  ] as const;
  return (
    <>
      <LiveValueButton binding={binding} sources={sources} onOpen={open} />
      <div className="grid grid-cols-2 gap-3">
        {words.map(({ key, id, label }) => (
          <Field key={key}>
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            <Input
              id={id}
              maxLength={500}
              value={binding[key] ?? ""}
              onChange={(event) =>
                change((target) => {
                  target[key] = event.target.value;
                })
              }
            />
          </Field>
        ))}
      </div>
      <Collapsible>
        <CollapsibleTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-2 text-muted-foreground"
            />
          }
        >
          {t("liveData.moreOptions")}
          <CollapsibleChevron />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="grid gap-3 px-0.5 pt-2 pb-1">
            {formats.length > 1 && (
              <InspectorSelect
                id="text-format"
                label={t("inspector.formatLabel")}
                value={format}
                options={formats}
                onChange={(next) =>
                  change((target) => {
                    target.format = next as LayoutBinding["format"];
                  })
                }
              />
            )}
            <Field orientation="horizontal">
              <FieldLabel htmlFor="text-hide-empty">
                {t("liveData.hideEmpty")}
              </FieldLabel>
              <Switch
                id="text-hide-empty"
                checked={binding.hideWhenEmpty ?? false}
                onCheckedChange={(checked) =>
                  change((target) => {
                    target.hideWhenEmpty = checked;
                  })
                }
              />
            </Field>
            {!binding.hideWhenEmpty && (
              <Field>
                <FieldLabel htmlFor="text-fallback">
                  {t("liveData.fallback")}
                </FieldLabel>
                <Input
                  id="text-fallback"
                  maxLength={500}
                  value={binding.fallbackText ?? ""}
                  onChange={(event) =>
                    change((target) => {
                      target.fallbackText = event.target.value;
                    })
                  }
                />
              </Field>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          update((target) => {
            delete target.binding;
          })
        }
      >
        <Keyboard aria-hidden="true" />
        {t("liveData.typeInstead")}
      </Button>
      {picker}
    </>
  );
}

/** Whether a group shows always, or only while a value is not empty. */
export function GroupVisibilityFields({
  primitive,
  sources,
  csrf,
  update,
}: {
  primitive: LayoutPrimitive;
  sources: DataSource[];
  csrf: string;
  update: Update;
}) {
  const { t } = useTranslation("layouts");
  const { binding } = primitive;
  const { open, picker } = useLiveValuePicker({
    binding,
    sources,
    csrf,
    onChoose: (bind) =>
      update((target) => {
        const { dataSourceId, field } = bind(target.binding);
        target.binding = { dataSourceId, field, hideWhenEmpty: true };
      }),
  });
  return (
    <>
      <InspectorSelect
        id="group-visibility"
        label={t("inspector.visibilityLabel")}
        labelHidden
        value={binding ? "field" : "always"}
        options={translatedOptions(visibilityOptions, t)}
        onChange={(next) => {
          if (next === "field") {
            if (!binding) open();
            return;
          }
          update((target) => {
            delete target.binding;
          });
        }}
      />
      {binding && (
        <LiveValueButton binding={binding} sources={sources} onOpen={open} />
      )}
      {picker}
    </>
  );
}
