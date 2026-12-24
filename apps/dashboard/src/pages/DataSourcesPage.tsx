import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ArrowUpDown,
  Database,
  EllipsisVertical,
  Plus,
  SearchX,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useParams,
} from "react-router";
import { api, ApiError } from "../api/client";
import { hasNextPage } from "../api/pagination";
import { apiErrorMessage, useFormatLocale } from "../i18n";
import type { DataSource, DataSourceDefinition } from "../api/types";
import {
  galleryHiddenProviders,
  pluginManagedProviders,
} from "../content/dataSourceProviderMeta";
import { useAuth } from "../auth/AuthProvider";
import { DashboardSearch } from "../components/DashboardListToolbar";
import { useTypedFilter } from "../components/FilterBar";
import { useNow } from "../components/overview/format";
import { formatScheduleUpdated } from "../components/schedules/scheduleLibraryModel";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Separator } from "../components/ui/separator";
import { useCompactLayout } from "../hooks/use-compact-layout";
import { usePhoneLayout } from "../hooks/use-phone-layout";
import { Alert, AlertDescription } from "../components/ui/alert";
import { useConfirm } from "../components/ConfirmDialog";
import { Button, buttonVariants } from "../components/ui/button";
import {
  ActionContextMenu,
  ActionMenuButton,
  type StudioAction,
  type StudioActionGroup,
} from "../components/studio/ActionMenu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toast";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/ui/table";
import { DataSourceProviderGallery } from "../content/DataSourceCreateFlow";
import { DataSourceEditor } from "../content/data-sources/dispatcher";
import { providerLabel, sourceIcon } from "../content/dataSourceProviderMeta";
import { SourceStatus } from "../content/DataSourcePicker";
import {
  EditorProblem,
  EditorSkeleton,
} from "../components/content/widget-editor/WidgetEditorProblems";
import { hasCapability } from "../auth/capabilities";

export function DataSourcesPage() {
  const { t } = useTranslation(["content", "common"]);
  const auth = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const csrf = auth.status?.csrfToken ?? "";
  const canManage = hasCapability(auth.status, "datasource.edit");
  const [search, setSearch] = useState("");
  const [provider, setProvider] = useState("");
  const [sortAscending, setSortAscending] = useState(false);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const phone = usePhoneLayout();
  const compact = useCompactLayout();
  const typedSearch = useTypedFilter(search, setSearch);
  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (provider) params.set("provider", provider);
  const dataSources = useInfiniteQuery({
    queryKey: ["data-sources", params.toString()],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => api.listDataSourcesPage(params, pageParam),
    getNextPageParam: (page) => (hasNextPage(page) ? page.page + 1 : undefined),
  });
  const definitions = useQuery({
    queryKey: ["content-definitions"],
    queryFn: api.contentDefinitions,
  });
  const catalog = useQuery({
    queryKey: ["provider-catalog"],
    queryFn: api.providerCatalog,
  });
  // A plugin's feeds are listed like any source, but only the plugin changes
  // them.
  const managedProviders = new Set(pluginManagedProviders(catalog.data));
  const hiddenProviders = new Set(
    galleryHiddenProviders(catalog.data).filter(
      (id) => !managedProviders.has(id),
    ),
  );
  const providerOptions = (definitions.data?.dataSources ?? [])
    .filter((item) => !hiddenProviders.has(item.id))
    .map((item) => ({ value: item.id, label: item.name }));
  const definitionsByProvider = new Map<string, DataSourceDefinition>(
    (definitions.data?.dataSources ?? [])
      .filter((item) => !hiddenProviders.has(item.id))
      .map((item) => [item.id, item]),
  );
  const loadedSources =
    dataSources.data?.pages.flatMap((page) => page.items) ?? [];
  const visibleDataSources = loadedSources.filter(
    (source) => !hiddenProviders.has(source.provider),
  );
  // A plugin's feed is not in the definitions; the provider catalog names it
  // and the plugin that publishes it.
  const providerName = (id: string) => {
    const definition = definitionsByProvider.get(id);
    if (definition) return definition.name;
    const entry = catalog.data?.providers?.find(
      (item) => item.role === "data_source" && item.id === id,
    );
    if (!entry) return providerLabel(id, t);
    return managedProviders.has(id) && entry.group
      ? `${entry.group}: ${entry.label}`
      : entry.label;
  };
  // The server total includes sources this list hides, so it is only shown
  // when it can be exact or nothing has been hidden.
  const total = dataSources.data?.pages.at(-1)?.total;
  const count = !dataSources.data
    ? undefined
    : !dataSources.hasNextPage
      ? visibleDataSources.length
      : loadedSources.length === visibleDataSources.length
        ? total
        : undefined;
  const duplicate = useMutation({
    mutationFn: (id: string) => api.duplicateDataSource(id, csrf),
    onSuccess: (created) => {
      toast.add({ title: t("dataSources.duplicated"), type: "success" });
      void queryClient.invalidateQueries({ queryKey: ["data-sources"] });
      void navigate(`/data-sources/${created.id}`);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteDataSource(id, csrf),
    onSuccess: () => {
      toast.add({ title: t("dataSources.deleteSuccess"), type: "success" });
      void queryClient.invalidateQueries({ queryKey: ["data-sources"] });
    },
  });
  const requestDelete = async (source: DataSource) => {
    const confirmed = await confirm({
      title: t("dataSources.list.deleteTitle", {
        name: source.name || t("dataSources.providerNames.dataSource"),
      }),
      body: t("dataSources.list.deleteDescription"),
      action: t("common:actions.delete"),
      destructive: true,
    });
    if (confirmed) remove.mutate(source.id);
  };
  const actionsFor = (source: DataSource): StudioActionGroup[] => {
    const canEdit = canManage && !managedProviders.has(source.provider);
    const primary: StudioAction[] = [
      {
        id: "open",
        label: canEdit
          ? t("common:actions.edit")
          : t("dataSources.list.openAction"),
        icon: "edit",
        onSelect: () => void navigate(`/data-sources/${source.id}`),
      },
    ];
    if (canEdit)
      primary.push({
        id: "duplicate",
        label: t("dataSources.list.duplicateAction"),
        icon: "duplicate",
        disabled: duplicate.isPending,
        onSelect: () => duplicate.mutate(source.id),
      });
    const danger: StudioAction[] = canEdit
      ? [
          {
            id: "delete",
            label: t("common:actions.delete"),
            icon: "trash",
            role: "destructive",
            disabled: remove.isPending,
            onSelect: () => void requestDelete(source),
          },
        ]
      : [];
    return [{ actions: primary }, { actions: danger }];
  };
  const actionError = duplicate.error ?? remove.error;
  // A failed initial load is terminal: the error alert is the state, not the
  // empty library. Stale data from an earlier success still renders during a
  // refetch failure.
  const initialLoadFailed = dataSources.isError && !dataSources.data;
  const sortedSources = [...visibleDataSources].sort((a, b) =>
    sortAscending
      ? a.updatedAt.localeCompare(b.updatedAt)
      : b.updatedAt.localeCompare(a.updatedAt),
  );

  const filtered = search !== "" || provider !== "";
  const createLabel = t("dataSources.list.createButton");
  const createLink = canManage && (
    <Link
      className={buttonVariants({
        variant: "default",
        className: "ml-auto shrink-0",
      })}
      to="/data-sources/new"
      aria-label={phone ? createLabel : undefined}
    >
      <Plus aria-hidden="true" />
      {phone ? t("dataSources.list.createShort") : createLabel}
    </Link>
  );
  const countLine =
    count !== undefined ? (
      <p className="text-sm text-muted-foreground tabular-nums">
        {t("dataSources.list.count", { count })}
      </p>
    ) : dataSources.isLoading ? (
      <Skeleton className="h-5 w-24" />
    ) : null;
  const sortValue = sortAscending ? "oldest" : "updated";
  const sortText = sortAscending
    ? t("dataSources.list.sort.oldest")
    : t("dataSources.list.sort.updated");
  const sortName = t("dataSources.list.sort.buttonLabel", { value: sortText });
  const typeItems = [
    { value: "__all__", label: t("dataSources.list.allTypes") },
    ...providerOptions,
  ];

  return (
    <section className="w-full min-w-0 space-y-5">
      <h1 className="sr-only">{t("dataSources.list.title")}</h1>
      {!phone && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {countLine}
            {createLink}
          </div>
          <Separator />
        </div>
      )}
      <div
        className="flex flex-wrap items-center gap-2"
        role="group"
        aria-label={t("dataSources.list.toolbarLabel")}
      >
        <div
          className={compact ? "flex basis-full gap-2" : "contents"}
          onBlur={typedSearch.onBlur}
        >
          <DashboardSearch
            value={typedSearch.value}
            onValueChange={typedSearch.onChange}
            label={t("dataSources.list.searchLabel")}
            placeholder={t("dataSources.list.searchLabel")}
            className={
              compact
                ? "min-w-0 max-w-none flex-1"
                : "max-w-none min-w-40 basis-40"
            }
          />
          {phone && createLink}
        </div>
        <Select
          items={typeItems}
          value={provider || "__all__"}
          onValueChange={(next) =>
            setProvider(!next || next === "__all__" ? "" : next)
          }
        >
          <SelectTrigger
            className={compact ? "min-w-0 flex-1 basis-40" : "w-52"}
            aria-label={t("dataSources.list.providerFilter")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {typeItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button variant="outline" />}
            aria-label={sortName}
            title={sortName}
          >
            <ArrowUpDown aria-hidden="true" />
            <span className="max-xl:sr-only">{sortText}</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-52">
            <DropdownMenuGroup>
              <DropdownMenuLabel>
                {t("dataSources.list.sort.menuTitle")}
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={sortValue}
                onValueChange={(next) => setSortAscending(next === "oldest")}
              >
                <DropdownMenuRadioItem value="updated" closeOnClick>
                  {t("dataSources.list.sort.updated")}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="oldest" closeOnClick>
                  {t("dataSources.list.sort.oldest")}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {phone && countLine}
      </div>
      {dataSources.isError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>
              {dataSources.error instanceof ApiError
                ? apiErrorMessage(dataSources.error)
                : t("dataSources.list.loadError")}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={dataSources.isFetching}
              onClick={() => void dataSources.refetch()}
            >
              {t("common:actions.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {actionError && (
        <Alert variant="destructive">
          <AlertDescription>
            {actionError instanceof ApiError
              ? apiErrorMessage(actionError)
              : t("dataSources.list.actionError")}
          </AlertDescription>
        </Alert>
      )}
      {dataSources.isLoading ? (
        <div className="grid gap-2" aria-label={t("dataSources.list.loading")}>
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : initialLoadFailed ? null : sortedSources.length === 0 && filtered ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SearchX aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("dataSources.list.filteredEmptyTitle")}</EmptyTitle>
            <EmptyDescription>
              {t("dataSources.list.filteredEmptyHint")}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setSearch("");
                setProvider("");
              }}
            >
              {t("dataSources.list.clearFilters")}
            </Button>
          </EmptyContent>
        </Empty>
      ) : sortedSources.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Database aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("dataSources.list.emptyTitle")}</EmptyTitle>
            <EmptyDescription>
              {t("dataSources.list.emptyDescription")}
            </EmptyDescription>
          </EmptyHeader>
          {canManage && (
            <EmptyContent>
              <Link
                className={buttonVariants({ variant: "default" })}
                to="/data-sources/new"
              >
                {t("dataSources.list.createButton")}
              </Link>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <>
          <div className="grid gap-2 lg:hidden">
            {sortedSources.map((source) => (
              <DataSourceMobileCard
                key={source.id}
                source={source}
                providerName={providerName(source.provider)}
                actions={actionsFor(source)}
              />
            ))}
          </div>
          <div className="hidden overflow-x-auto rounded-xl border border-border lg:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-2/5">
                    {t("dataSources.list.columns.name")}
                  </TableHead>
                  <TableHead>
                    {t("dataSources.list.columns.provider")}
                  </TableHead>
                  <TableHead>{t("dataSources.list.columns.status")}</TableHead>
                  <TableHead className="text-end">
                    {t("dataSources.list.columns.cachedRecords")}
                  </TableHead>
                  <TableHead
                    aria-sort={sortAscending ? "ascending" : "descending"}
                  >
                    {t("dataSources.list.columns.updated")}
                  </TableHead>
                  <TableHead className="w-12">
                    <span className="sr-only">
                      {t("dataSources.list.columns.actions")}
                    </span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedSources.map((source) => (
                  <DataSourceRow
                    key={source.id}
                    source={source}
                    providerName={providerName(source.provider)}
                    actions={actionsFor(source)}
                  />
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}
      {dataSources.hasNextPage && (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            disabled={dataSources.isFetchingNextPage}
            onClick={() => void dataSources.fetchNextPage()}
          >
            {dataSources.isFetchingNextPage
              ? t("common:status.loading")
              : t("common:actions.loadMore")}
          </Button>
        </div>
      )}
      {confirmDialog}
    </section>
  );
}

function DataSourceMobileCard({
  source,
  providerName,
  actions,
}: {
  source: DataSource;
  providerName: string;
  actions: StudioActionGroup[];
}) {
  const { t } = useTranslation(["content", "common"]);
  const locale = useFormatLocale();
  const menuLabel = t("dataSources.list.rowActions", { name: source.name });
  const now = useNow();
  const updatedLabel = formatScheduleUpdated(source.updatedAt, now, locale);
  return (
    <ActionContextMenu
      label={menuLabel}
      title={source.name}
      actions={actions}
      render={
        <article className="grid gap-3 rounded-xl border border-border p-3" />
      }
    >
      <div className="flex min-w-0 items-start gap-3">
        <div className="min-w-0 flex-1">
          <Link
            to={`/data-sources/${source.id}`}
            title={source.name}
            className="block truncate font-medium underline-offset-4 hover:underline"
          >
            {source.name}
          </Link>
          <span className="mt-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span className="shrink-0" aria-hidden="true">
              {sourceIcon(source.provider, undefined, 16)}
            </span>
            <span className="truncate">{providerName}</span>
          </span>
        </div>
        <ActionMenuButton
          label={menuLabel}
          actions={actions}
          variant="ghost"
          size="icon-sm"
          triggerIcon={<EllipsisVertical size={16} aria-hidden="true" />}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SourceStatus status={source.status} />
        <span className="text-xs text-muted-foreground">
          {t("dataSources.list.columns.cachedRecords")}:{" "}
          {source.cachedRecordCount}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {t("dataSources.list.columns.updated")}: {updatedLabel}
      </p>
    </ActionContextMenu>
  );
}

function DataSourceRow({
  source,
  providerName,
  actions,
}: {
  source: DataSource;
  providerName: string;
  actions: StudioActionGroup[];
}) {
  const { t } = useTranslation(["content", "common"]);
  const locale = useFormatLocale();
  const now = useNow();
  const menuLabel = t("dataSources.list.rowActions", { name: source.name });
  return (
    <ActionContextMenu
      label={menuLabel}
      title={source.name}
      actions={actions}
      render={<TableRow data-slot="data-source-row" />}
    >
      <TableCell>
        <Link
          to={`/data-sources/${source.id}`}
          className="font-medium underline-offset-4 hover:underline"
        >
          {source.name}
        </Link>
      </TableCell>
      <TableCell>
        <span className="flex items-center gap-2">
          <span aria-hidden="true">
            {sourceIcon(source.provider, undefined, 18)}
          </span>
          {providerName}
        </span>
      </TableCell>
      <TableCell>
        <SourceStatus status={source.status} />
      </TableCell>
      <TableCell className="text-end tabular-nums">
        {source.cachedRecordCount}
      </TableCell>
      <TableCell className="whitespace-nowrap text-muted-foreground">
        {formatScheduleUpdated(source.updatedAt, now, locale)}
      </TableCell>
      <TableCell className="text-end">
        <ActionMenuButton
          label={menuLabel}
          actions={actions}
          variant="ghost"
          size="icon-sm"
          triggerIcon={<EllipsisVertical size={15} aria-hidden="true" />}
        />
      </TableCell>
    </ActionContextMenu>
  );
}

export function DataSourceEditorPage() {
  const { t } = useTranslation(["content", "common"]);
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { id, provider: providerParam } = useParams();
  const csrf = auth.status?.csrfToken ?? "";
  const detail = useQuery({
    queryKey: ["data-source", id],
    queryFn: () => api.getDataSource(id!),
    enabled: Boolean(id),
  });
  const definitions = useQuery({
    queryKey: ["content-definitions"],
    queryFn: api.contentDefinitions,
  });
  const catalog = useQuery({
    queryKey: ["provider-catalog"],
    queryFn: api.providerCatalog,
  });
  const dataSource = detail.data;
  const provider = providerParam ?? dataSource?.provider;
  const close = () => void navigate("/data-sources");
  // A new Data Source moves to its own route; a saved one stays where it is.
  const saved = (value: { id: string }) => {
    if (!id) void navigate(`/data-sources/${value.id}`, { replace: true });
  };
  const definition = definitions.data?.dataSources?.find(
    (candidate) => candidate.id === provider,
  );
  // Providers authored through a canonical plugin surface (their contribution
  // names a canonical creator/editor and hides them from the gallery) redirect
  // to that surface, so legacy /data-sources/... links keep working without
  // the generic UI naming the provider.
  const canonical = (providerId: string | undefined) =>
    catalog.data?.providers?.find(
      (entry) => entry.role === "data_source" && entry.id === providerId,
    )?.uiHints;
  const creator = providerParam
    ? canonical(providerParam)?.canonicalCreator
    : undefined;
  if (creator) {
    return <Navigate to={creator} replace />;
  }
  if (!id && !providerParam) {
    if (catalog.isLoading)
      return (
        <Skeleton
          className="h-24"
          aria-label={t("dataSources.detail.loadingSource")}
        />
      );
    return (
      <section className="app-editor-route">
        <DataSourceProviderGallery
          page
          exclude={galleryHiddenProviders(catalog.data)}
          onClose={close}
          onChoose={(choice) => void navigate(`/data-sources/new/${choice}`)}
        />
      </section>
    );
  }
  if (id && detail.isLoading)
    return <EditorSkeleton label={t("dataSources.detail.loadingSource")} />;
  const hints = provider ? canonical(provider) : undefined;
  const editor = hints?.canonicalEditor;
  // A plugin's page needs plugins.use. A reader without it stays on the
  // read-only Data Source details.
  if (editor && id && hasCapability(auth.status, "plugins.use")) {
    return (
      <Navigate to={`${editor.replace(":id", id)}${location.search}`} replace />
    );
  }
  if (definitions.isLoading)
    return <EditorSkeleton label={t("dataSources.loading.definition")} />;
  if ((id && !dataSource) || !provider || !definition)
    return (
      <EditorProblem
        icon={<Database aria-hidden="true" />}
        title={t("dataSources.detail.unavailableTitle")}
        description={
          detail.error
            ? apiErrorMessage(detail.error)
            : t("dataSources.detail.unavailableDescription")
        }
        onBack={close}
        backLabel={t("dataSources.detail.backButton")}
      />
    );
  const canEdit = hasCapability(auth.status, "datasource.edit");
  if (!dataSource && !canEdit)
    return (
      <EditorProblem
        icon={<Database aria-hidden="true" />}
        title={t("dataSources.detail.noPermissionTitle")}
        onBack={close}
        backLabel={t("dataSources.detail.backButton")}
      />
    );
  return (
    <DataSourceEditor
      // A duplicate opens on the same route, and is its own editing session.
      key={dataSource?.id ?? `new:${provider}`}
      provider={provider}
      dataSource={dataSource}
      csrf={csrf}
      readOnly={
        !canEdit ||
        hints?.library === "managed" ||
        // Only the provider's own editor saves it; a caller who reaches
        // this page instead lacks plugin access.
        editor !== undefined
      }
      onClose={close}
      onSaved={saved}
      page
    />
  );
}
