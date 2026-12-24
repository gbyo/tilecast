/**
 * Which dataset of the connected source a Widget shows. Studio offers the
 * names the source has, so the author does not type one. A source that has
 * not stored any data yet has no names to offer, and takes a typed one.
 */
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { InspectorFieldFrame } from "./InspectorFieldFrame";
import {
  controlAria,
  fieldText,
  type InspectorFieldProps,
} from "./fieldContext";
import { dataSourceDetail } from "./dataSourceLibrary";
import { datasetName, namedDatasets, readDataset } from "./sourceDatasets";

export function WidgetDatasetField({
  sourceKey,
  ...props
}: InspectorFieldProps & { sourceKey: string }) {
  const { field, path, value, rootValues, onChange, readOnly, errorFor } =
    props;
  const { t } = useTranslation("content");
  const error = errorFor(path);
  const aria = controlAria(path, field, error);
  const sourceId = fieldText(rootValues[sourceKey]);
  const source = useQuery(dataSourceDetail(sourceId));
  const current = fieldText(value);
  const datasets = namedDatasets(source.data);
  const named = datasets.some(({ label }) => label);
  // One dataset without a name of its own is not a choice.
  if (datasets.length === 1 && !named && !current) return null;

  if (sourceId && datasets.length === 0) {
    return (
      <InspectorFieldFrame path={path} field={field} error={error}>
        <Input
          {...aria}
          value={current}
          disabled={readOnly || source.isLoading}
          maxLength={field.maxLength}
          onChange={(event) => onChange(event.target.value)}
        />
      </InspectorFieldFrame>
    );
  }
  const first = readDataset(source.data, "");
  const items = [
    ...(first
      ? [
          {
            value: "",
            label: t("widgets.editor.data.firstDataset", {
              name: datasetName(first),
            }),
          },
        ]
      : []),
    ...datasets.map((dataset) => ({
      value: dataset.id,
      label: datasetName(dataset),
    })),
    // The source no longer has it. The Player falls back to the first one.
    ...(current && !datasets.some(({ id }) => id === current)
      ? [
          {
            value: current,
            label: t("widgets.editor.data.missingDataset", { name: current }),
          },
        ]
      : []),
  ];
  return (
    <InspectorFieldFrame path={path} field={field} error={error}>
      <Select
        value={sourceId ? current : null}
        disabled={readOnly || !sourceId}
        onValueChange={(next) => onChange(next ?? "")}
        items={items}
      >
        <SelectTrigger {...aria} className="w-full min-w-0">
          <SelectValue
            placeholder={t("widgets.editor.data.chooseSourceFirst")}
          />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </InspectorFieldFrame>
  );
}
