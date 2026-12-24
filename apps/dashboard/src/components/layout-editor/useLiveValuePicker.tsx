import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, Plus, Pointer } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { DataSource, LayoutBinding } from "../../api/types";
import {
  DataSourceChoices,
  useConnectDataFlow,
} from "../../content/DataSourcePicker";
import { apiErrorMessage } from "../../i18n";
import { AdaptiveWorkflow } from "../../native-presentation/AdaptiveWorkflow";
import { useOrganizationRegionalProfile } from "../../settings/regionalProfile";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../ui/item";
import { Skeleton } from "../ui/skeleton";
import { previewSource } from "./layoutPreviewData";
import {
  bindingFor,
  liveValues,
  sampleItemOf,
  sourceRecordsOf,
  type LiveValue,
} from "./liveValues";
import { sourcePreviewQuery } from "./sourceRecords";

type Chosen = { dataSourceId: string; selected: boolean };

/** The values of a source now. A details page reads its sample item. */
export function useLiveValues(chosen: Chosen | undefined) {
  const regional = useOrganizationRegionalProfile();
  const id = chosen?.dataSourceId ?? "";
  const preview = useQuery({
    ...sourcePreviewQuery(id),
    enabled: Boolean(id),
  });
  const loaded = preview.data ? previewSource(id, preview.data) : undefined;
  const source = loaded && chosen?.selected ? sampleItemOf(loaded) : loaded;
  return {
    source,
    values: liveValues(source, regional),
    records: chosen?.selected ? 0 : sourceRecordsOf(source).length,
    loading: preview.isPending && Boolean(id),
    error: preview.error,
    retry: () => void preview.refetch(),
  };
}

/**
 * Chooses a value in two steps: the source, then one of its values as it is
 * now. A binding is written only when the author chooses a value.
 */
export function useLiveValuePicker({
  binding,
  sources,
  csrf,
  selectedItemSource,
  onChoose,
}: {
  binding?: LayoutBinding;
  sources: DataSource[];
  csrf: string;
  /** The source of a details page, whose selected item a text can show. */
  selectedItemSource?: string;
  /**
   * Makes the binding of each layer that takes the value, from the binding
   * that the layer has, so that it keeps its own settings.
   */
  onChoose: (bind: (current?: LayoutBinding) => LayoutBinding) => void;
}): { open: () => void; picker: ReactNode } {
  const { t } = useTranslation(["layouts", "common"]);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<Chosen>();
  const bound = binding && {
    dataSourceId: binding.dataSourceId,
    selected: binding.record === "selected",
  };
  const regional = useOrganizationRegionalProfile();
  /** The value that a binding shows now, when its source has loaded. */
  const valueOf = (shown?: LayoutBinding) => {
    const data =
      shown &&
      queryClient.getQueryData(sourcePreviewQuery(shown.dataSourceId).queryKey);
    if (!shown || !data) return undefined;
    const loaded = previewSource(shown.dataSourceId, data);
    return liveValues(
      shown.record ? sampleItemOf(loaded) : loaded,
      regional,
    ).find(({ field }) => field === shown.field);
  };
  const connect = useConnectDataFlow(undefined, csrf, (dataSourceId) => {
    void queryClient.invalidateQueries({ queryKey: ["layout-data-sources"] });
    setChosen({ dataSourceId, selected: false });
    setOpen(true);
  });
  const nameOf = (id: string) =>
    sources.find((source) => source.id === id)?.name;
  const choose = (value: LiveValue) => {
    if (!chosen) return;
    onChoose((current) =>
      bindingFor({ ...chosen, value }, current, valueOf(current)),
    );
    setOpen(false);
  };
  return {
    open: () => {
      setChosen(bound);
      setOpen(true);
    },
    picker: (
      <>
        <AdaptiveWorkflow
          open={open}
          onOpenChange={setOpen}
          focusBody
          title={
            chosen
              ? chosen.selected
                ? t("details.fromSelected")
                : (nameOf(chosen.dataSourceId) ?? t("liveData.valuesTitle"))
              : t("liveData.sourcesTitle")
          }
          description={
            chosen
              ? t("liveData.valuesDescription")
              : t("liveData.sourcesDescription")
          }
          footer={
            chosen ? (
              <Button
                type="button"
                variant="outline"
                className="sm:mr-auto"
                onClick={() => setChosen(undefined)}
              >
                <ArrowLeft aria-hidden="true" />
                {t("liveData.otherSource")}
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setOpen(false)}
                >
                  {t("common:actions.cancel")}
                </Button>
                <Button
                  type="button"
                  disabled={!csrf}
                  onClick={() => {
                    setOpen(false);
                    connect.open();
                  }}
                >
                  <Plus aria-hidden="true" />
                  {t("liveData.connect")}
                </Button>
              </>
            )
          }
        >
          {chosen ? (
            <ValueChoices
              key={`${chosen.dataSourceId}:${chosen.selected}`}
              chosen={chosen}
              field={
                bound?.dataSourceId === chosen.dataSourceId &&
                bound.selected === chosen.selected
                  ? binding?.field
                  : undefined
              }
              onChoose={choose}
            />
          ) : (
            <SourceChoices
              value={bound?.selected ? "" : (bound?.dataSourceId ?? "")}
              sources={sources}
              selectedItemSource={selectedItemSource}
              onChoose={setChosen}
            />
          )}
        </AdaptiveWorkflow>
        {connect.flow}
      </>
    ),
  };
}

/** The sources, after the selected item on a details page. */
function SourceChoices({
  value,
  sources,
  selectedItemSource,
  onChoose,
}: {
  value: string;
  sources: DataSource[];
  selectedItemSource?: string;
  onChoose: (chosen: Chosen) => void;
}) {
  const { t } = useTranslation("layouts");
  return (
    <div className="grid gap-3">
      {selectedItemSource && (
        <Item
          variant="outline"
          size="sm"
          render={<button type="button" className="text-left hover:bg-muted" />}
          onClick={() =>
            onChoose({ dataSourceId: selectedItemSource, selected: true })
          }
        >
          <ItemMedia variant="icon" aria-hidden="true">
            <Pointer />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("details.fromSelected")}</ItemTitle>
            <ItemDescription>{t("liveData.selectedItemHint")}</ItemDescription>
          </ItemContent>
        </Item>
      )}
      {sources.length > 0 ? (
        <DataSourceChoices
          value={value}
          sources={sources}
          allowEmpty={false}
          onSelect={(dataSourceId) =>
            onChoose({ dataSourceId, selected: false })
          }
        />
      ) : (
        !selectedItemSource && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{t("liveData.noSourcesTitle")}</EmptyTitle>
              <EmptyDescription>{t("liveData.noSourcesHint")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
      )}
    </div>
  );
}

/** More values than this get a search field. */
const SEARCH_FROM = 9;

function ValueChoices({
  chosen,
  field,
  onChoose,
}: {
  chosen: Chosen;
  /** The value in use, when it comes from this source. */
  field?: string;
  onChoose: (value: LiveValue) => void;
}) {
  const { t } = useTranslation(["layouts", "common"]);
  const { values, records, loading, error, retry } = useLiveValues(chosen);
  const [query, setQuery] = useState("");
  if (loading)
    return (
      <div
        role="status"
        aria-label={t("common:status.loading")}
        className="grid gap-2"
      >
        {[0, 1, 2, 3].map((row) => (
          <Skeleton key={row} className="h-14 w-full" />
        ))}
      </div>
    );
  if (error)
    return (
      <Alert variant="destructive">
        <AlertDescription className="grid justify-items-start gap-2">
          {apiErrorMessage(error)}
          <Button type="button" variant="outline" size="sm" onClick={retry}>
            {t("common:actions.retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  if (!values.length)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{t("liveData.noValuesTitle")}</EmptyTitle>
          <EmptyDescription>{t("liveData.noValuesHint")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  const needle = query.trim().toLowerCase();
  const matches = values.filter(({ label, value }) =>
    `${label} ${value}`.toLowerCase().includes(needle),
  );
  const rows = (items: LiveValue[]) => (
    <ItemGroup className="gap-1.5">
      {items.map((item) => (
        <Item
          key={item.field}
          variant={item.field === field ? "muted" : "outline"}
          size="sm"
          render={
            <button
              type="button"
              className="flex-nowrap text-left hover:bg-muted"
              aria-pressed={item.field === field}
            />
          }
          onClick={() => onChoose(item)}
        >
          <ItemContent className="min-w-0">
            <ItemTitle>{item.label}</ItemTitle>
          </ItemContent>
          {(item.value || item.field === field) && (
            <ItemActions className="max-w-3/5 min-w-0">
              <span className="truncate text-muted-foreground">
                {item.value && item.value + item.unit}
              </span>
              {item.field === field && (
                <Check className="size-4 shrink-0" aria-hidden="true" />
              )}
            </ItemActions>
          )}
        </Item>
      ))}
    </ItemGroup>
  );
  const filled = matches.filter(({ value }) => value);
  const empty = matches.filter(({ value }) => !value);
  return (
    <div className="grid gap-3">
      {values.length >= SEARCH_FROM && (
        <Input
          type="search"
          value={query}
          placeholder={t("liveData.search")}
          aria-label={t("liveData.search")}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {records > 1 && (
        <p className="text-sm text-muted-foreground">
          {t("liveData.firstRecord", { count: records })}
        </p>
      )}
      {filled.length > 0 && rows(filled)}
      {empty.length > 0 && (
        <section className="grid gap-1.5" aria-label={t("liveData.emptyNow")}>
          <h3 className="text-sm font-medium text-muted-foreground">
            {t("liveData.emptyNow")}
          </h3>
          {rows(empty)}
        </section>
      )}
      {matches.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t("liveData.noMatch", { query })}
        </p>
      )}
    </div>
  );
}
