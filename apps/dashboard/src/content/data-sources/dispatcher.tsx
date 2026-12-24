import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import type { DataSourceProvider } from "../../api/types";
import { GenericDataSourceEditor } from "../GenericDefinitionEditors";
import { CalendarDataSourceEditor } from "./calendar";
import { LiveDataSourceEditor, type LiveProvider } from "./live";
import { ManualDataSourceEditor } from "./manual";
import { StructuredDataSourceEditor } from "./structured";
import { WeatherDataSourceEditor } from "./weather";
import { legacyDataSourceProviders } from "./shared";
import type { StructuredProvider } from "./structured";
import type { DataSourceEditorProps } from "./useDataSourceDraft";

export function DataSourceEditor({
  provider,
  ...props
}: DataSourceEditorProps & { provider: DataSourceProvider }) {
  const definitions = useQuery({
    queryKey: ["content-definitions"],
    queryFn: api.contentDefinitions,
  });
  const definition = definitions.data?.dataSources?.find(
    (candidate) => candidate.id === provider,
  );
  const { t } = useTranslation(["content", "common"]);
  // Release-defined providers are anything the legacy editors below do not handle. Wait for
  // the catalog before routing them, so a new definition renders through the generic editor
  // without a hardcoded provider check here.
  if (!legacyDataSourceProviders.has(provider) && definitions.isLoading)
    return (
      <div className="table-loading">{t("dataSources.loading.definition")}</div>
    );
  if (definition && !definition.legacyEditor)
    return <GenericDataSourceEditor definition={definition} {...props} />;
  if (provider === "manual") return <ManualDataSourceEditor {...props} />;
  if (provider === "weather") return <WeatherDataSourceEditor {...props} />;
  if (provider === "calendar") return <CalendarDataSourceEditor {...props} />;
  if (
    provider === "transit" ||
    provider === "cap_alerts" ||
    provider === "air_quality"
  )
    return (
      <LiveDataSourceEditor provider={provider as LiveProvider} {...props} />
    );
  return (
    <StructuredDataSourceEditor
      provider={provider as StructuredProvider}
      {...props}
    />
  );
}
