import { useEffect } from "react";
import type { DataSourceDefinition } from "../api/types";
import {
  isISO4217CurrencyCode,
  useOrganizationRegionalProfile,
} from "../settings/regionalProfile";
import { DataSourceWorkspace } from "./data-sources/DataSourceWorkspace";
import {
  useDataSourceDraft,
  type DataSourceEditorProps,
} from "./data-sources/useDataSourceDraft";
import { initialDataSourceConfiguration } from "./dataSourceDefaults";
import { DefinitionForm } from "./DefinitionForm";
import { useLocalizedDefinitionFields } from "./useLocalizedDefinitionFields";

// The generic Data Source editor. Widgets author in the Widget editor
// (components/content/widget-editor); this one serves Data Sources only.
export function GenericDataSourceEditor({
  definition,
  ...props
}: DataSourceEditorProps & { definition: DataSourceDefinition }) {
  const { dataSource, csrf } = props;
  const regional = useOrganizationRegionalProfile();
  const {
    configuration,
    setConfiguration,
    adjustConfiguration,
    locked,
    session,
  } = useDataSourceDraft<Record<string, unknown>>(props, definition.id, () => ({
    name: dataSource?.name ?? definition.name,
    description: dataSource?.description ?? definition.description,
    configuration:
      dataSource?.configuration ?? initialDataSourceConfiguration(definition),
  }));
  useEffect(() => {
    if (
      dataSource ||
      definition.id !== "public-holidays" ||
      !regional.ready ||
      !regional.region
    ) {
      return;
    }
    adjustConfiguration((current) =>
      typeof current.countryCode === "string" && current.countryCode.trim()
        ? current
        : { ...current, countryCode: regional.region },
    );
  }, [
    adjustConfiguration,
    dataSource,
    definition.id,
    regional.ready,
    regional.region,
  ]);
  const missingHolidayCountry =
    definition.id === "public-holidays" &&
    !(
      typeof configuration.countryCode === "string" &&
      configuration.countryCode.trim()
    );
  const missingMenuCurrency =
    !dataSource &&
    definition.id === "menu-items" &&
    !isISO4217CurrencyCode(
      typeof configuration.priceCurrency === "string"
        ? configuration.priceCurrency
        : "",
    );
  const localizedFields = useLocalizedDefinitionFields(
    definition.configurationSchema.fields,
  );
  return (
    <DataSourceWorkspace
      session={session}
      definition={definition}
      saveBlocked={missingHolidayCountry || missingMenuCurrency}
    >
      <DefinitionForm
        fields={localizedFields}
        value={configuration}
        onChange={setConfiguration}
        readOnly={locked}
        csrf={csrf}
      />
    </DataSourceWorkspace>
  );
}
