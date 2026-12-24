// Choosing a Data Source provider, and connecting new data without leaving a Widget or a
// Layout.
//
// Both live under content/ rather than in the Data Sources page because creating data from
// inside another editor uses the same gallery and the same provider editors as the page.
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { DashboardSearch } from "../components/DashboardListToolbar";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "../components/ui/item";
import type { DataSourceDefinition, DataSourceProvider } from "../api/types";
import { usePackages } from "../plugins/pluginCatalog";
import { useConfirm } from "../components/ConfirmDialog";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "../components/ui/drawer";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../components/ui/sheet";
import { usePhoneLayout } from "../hooks/use-phone-layout";
import { DataSourceEditor } from "./data-sources/dispatcher";
import {
  galleryDescriptionText,
  providerLabel,
  sourceIcon,
} from "./dataSourceProviderMeta";

// Gallery headings, common kinds first. A category without an entry here, from a
// plugin or package, keeps its own name and follows these.
const galleryCategories = [
  { key: "feeds", categories: ["Feeds"] },
  { key: "structured", categories: ["Structured"] },
  { key: "information", categories: ["Information"] },
  { key: "live", categories: ["Live Information", "External"] },
] as const;

function useDataSourceDefinitions(
  providers?: DataSourceProvider[],
  exclude?: DataSourceProvider[],
) {
  const definitions = useQuery({
    queryKey: ["content-definitions"],
    queryFn: api.contentDefinitions,
    staleTime: 5 * 60_000,
  });
  const all = definitions.data?.dataSources ?? [];
  const providerIds = new Set(providers);
  const excludedIds = new Set(exclude);
  return {
    isLoading: definitions.isLoading,
    all,
    // An empty or absent list means "everything in the catalog"; a Widget that accepts
    // only some providers must not be offered the rest. Superseded providers
    // remain editable for saved content but leave new creation once their
    // replacement proves parity.
    offered: all.filter(
      (definition) =>
        !definition.deprecation?.deprecated &&
        (!providerIds.size || providerIds.has(definition.id)) &&
        !excludedIds.has(definition.id),
    ),
  };
}

export function DataSourceProviderGallery({
  providers,
  exclude,
  description,
  onChoose,
  onClose,
  page = false,
}: {
  /** Standing alone on its route, with its own page heading. */
  page?: boolean;
  providers?: DataSourceProvider[];
  // Providers this surface must never offer, whatever the catalog contains.
  exclude?: DataSourceProvider[];
  description?: string;
  onChoose: (provider: DataSourceProvider) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  const definitions = useDataSourceDefinitions(providers, exclude);
  const pluginCatalog = useQuery({
    queryKey: ["plugins"],
    queryFn: api.plugins,
    staleTime: 5 * 60_000,
  });
  const packages = usePackages();
  // Provenance for plugin-owned Data Sources, mirroring the Widget
  // gallery: the gallery is built from the effective catalog, and
  // installation state decides whether a plugin-owned provider can be
  // created. An uninstalled plugin's provider stays visible but disabled
  // with its owning plugin named, so the definition never looks
  // silently broken. The Server enforces the same decision
  // authoritatively; while the plugin catalog is loading or unreadable,
  // plugin-owned providers stay listed but disabled.
  const installedPlugins = new Map(
    (pluginCatalog.data?.items ?? []).map((plugin) => [plugin.id, plugin]),
  );
  const installedPackages = new Map(
    (packages.data ?? []).map((pkg) => [pkg.packageId, pkg]),
  );
  const sourceInfo = (definition: DataSourceDefinition) => {
    const source = definition.source;
    if (!source) return null;
    if (source.kind === "package" && source.packageId) {
      // Package definitions join the catalog on activation, so they are
      // always installed when the gallery shows them.
      const pkg = installedPackages.get(source.packageId);
      const name = pkg?.manifest.name ?? source.packageId;
      return {
        badge: t("dataSources.createFlow.sourcePackage", { name }),
        unavailable: null as string | null,
      };
    }
    if (source.kind !== "plugin") return null;
    const plugin = installedPlugins.get(source.pluginId);
    const name = plugin?.name ?? source.pluginId;
    // Until installation state is known the provider cannot be created,
    // because the Server rejects a plugin that is not installed.
    if (!pluginCatalog.isSuccess) {
      return {
        badge: t("dataSources.createFlow.sourcePlugin", { name }),
        unavailable: pluginCatalog.isError
          ? t("dataSources.createFlow.pluginUnknown", { name })
          : t("dataSources.createFlow.pluginChecking", { name }),
      };
    }
    if (plugin && !plugin.installed) {
      return {
        badge: t("dataSources.createFlow.sourcePlugin", { name }),
        unavailable: t("dataSources.createFlow.requiresPlugin", { name }),
      };
    }
    return {
      badge: t("dataSources.createFlow.sourcePlugin", { name }),
      unavailable: null as string | null,
    };
  };
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase();
  const matching = definitions.offered.filter(
    (definition) =>
      !query ||
      `${definition.name} ${galleryDescriptionText(definition)}`
        .toLocaleLowerCase()
        .includes(query),
  );
  const known = new Set<string>(
    galleryCategories.flatMap((group) => group.categories),
  );
  const groups = [
    ...galleryCategories.map(({ key, categories }) => ({
      key,
      label: t(`dataSources.createFlow.categories.${key}`),
      items: matching.filter((definition) =>
        (categories as readonly string[]).includes(definition.category),
      ),
    })),
    ...[...new Set(matching.map((definition) => definition.category))]
      .filter((category) => !known.has(category))
      .map((category) => ({
        key: category,
        label: category,
        items: matching.filter(
          (definition) => definition.category === category,
        ),
      })),
  ].filter((group) => group.items.length > 0);
  const Heading = page ? "h1" : "h2";
  // The gallery is plain content: the /data-sources/new route renders it as a page
  // and ConnectDataFlow hosts it inside the shared Dialog, which owns overlay,
  // Escape, focus trap, and focus restoration.
  return (
    <section className="@container grid w-full min-w-0 content-start gap-5">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <Heading
            className={
              page ? "text-2xl font-semibold" : "text-xl font-semibold"
            }
          >
            {t("dataSources.createFlow.galleryTitle")}
          </Heading>
          <p className="text-sm text-muted-foreground">
            {description ?? t("dataSources.createFlow.galleryDescription")}
          </p>
        </div>
        {page ? (
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common:actions.cancel")}
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("common:actions.close")}
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </Button>
        )}
      </div>
      <DashboardSearch
        value={search}
        onValueChange={setSearch}
        label={t("dataSources.createFlow.search")}
        placeholder={t("dataSources.createFlow.search")}
        className="max-w-md"
      />
      {groups.map((group) => (
        <div key={group.key} className="grid gap-2">
          <h3 className="text-sm font-medium text-muted-foreground">
            {group.label}
          </h3>
          <div className="grid grid-cols-1 gap-2 @xl:grid-cols-2 @4xl:grid-cols-3">
            {group.items.map((definition) => {
              const provenance = sourceInfo(definition);
              const disabled = provenance?.unavailable != null;
              return (
                <Item
                  key={definition.id}
                  variant="outline"
                  className="min-w-0 flex-nowrap items-start text-left hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
                  render={
                    <button
                      type="button"
                      disabled={disabled}
                      aria-describedby={
                        disabled
                          ? `data-source-availability-${definition.id}`
                          : undefined
                      }
                      onClick={() => onChoose(definition.id)}
                    />
                  }
                >
                  <ItemMedia className="text-muted-foreground">
                    {sourceIcon(definition.id, definition, 20)}
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle>{definition.name}</ItemTitle>
                    <ItemDescription className="line-clamp-none">
                      {galleryDescriptionText(definition)}
                    </ItemDescription>
                    {provenance?.badge && (
                      <span className="text-xs text-muted-foreground">
                        {provenance.badge}
                      </span>
                    )}
                    {disabled && provenance?.unavailable && (
                      <small
                        id={`data-source-availability-${definition.id}`}
                        className="text-xs text-muted-foreground"
                      >
                        {provenance.unavailable}
                      </small>
                    )}
                  </ItemContent>
                </Item>
              );
            })}
          </div>
        </div>
      ))}
      {!definitions.isLoading && matching.length === 0 && (
        <p className="text-sm text-muted-foreground" role="status">
          {query
            ? t("dataSources.createFlow.noMatches")
            : t("dataSources.createFlow.noProviders")}
        </p>
      )}
    </section>
  );
}

// ConnectDataFlow runs the gallery and then the chosen provider's editor inside an overlay,
// so connecting data from a Widget or a Layout never navigates away from work in progress.
export function ConnectDataFlow({
  provider,
  providers,
  exclude,
  csrf,
  presentation = "dialog",
  onChooseProvider,
  onBack,
  onClose,
  onCreated,
}: {
  // The provider chosen so far. Undefined means the gallery step.
  provider?: DataSourceProvider;
  providers?: DataSourceProvider[];
  exclude?: DataSourceProvider[];
  csrf: string;
  /**
   * A centered dialog, or a side panel beside the work it serves. Phone-sized
   * content uses a Drawer; iPad and desktop use a Sheet so an author keeps
   * seeing the Widget they are connecting data to.
   */
  presentation?: "dialog" | "panel";
  onChooseProvider: (provider: DataSourceProvider) => void;
  onBack: () => void;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  const phone = usePhoneLayout();
  const definitions = useDataSourceDefinitions(providers, exclude);
  const definition = definitions.all.find(
    (candidate) => candidate.id === provider,
  );
  const dialogLabel =
    definition && !definition.legacyEditor
      ? definition.name
      : provider !== undefined
        ? providerLabel(provider, t)
        : "";
  // What the editor would lose if this step went away now.
  const edited = useRef(false);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const leaveEditor = (leave: () => void) => {
    if (!edited.current) {
      leave();
      return;
    }
    void confirm({
      title: t("dataSources.editor.discard.title"),
      body: t("dataSources.editor.discard.body", {
        name: t("dataSources.editor.newName", { name: dialogLabel }),
      }),
      cancel: t("dataSources.editor.discard.keepEditing"),
      action: t("common:actions.discardChanges"),
    }).then((confirmed) => {
      if (!confirmed) return;
      edited.current = false;
      leave();
    });
  };
  const dialogContentRef = useRef<HTMLDivElement>(null);
  const previousProvider = useRef(provider);
  useEffect(() => {
    if (previousProvider.current === provider) return;
    previousProvider.current = provider;
    dialogContentRef.current
      ?.querySelector<HTMLElement>(
        'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      )
      ?.focus();
  }, [provider]);
  const dialogDescription = t("dataSources.createFlow.connectDescription");
  const title =
    provider === undefined
      ? t("dataSources.createFlow.galleryTitle")
      : t("dataSources.createFlow.createTitle", {
          label: dialogLabel,
        });
  const body =
    provider === undefined ? (
      <DataSourceProviderGallery
        providers={providers}
        exclude={exclude}
        description={dialogDescription}
        onChoose={onChooseProvider}
        onClose={onClose}
      />
    ) : (
      <div className="grid w-full min-w-0 gap-5">
        <div className="grid justify-items-start gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ms-2"
            onClick={() => leaveEditor(onBack)}
          >
            <ArrowLeft aria-hidden="true" />
            {t("dataSources.createFlow.backAll")}
          </Button>
          <h2 className="text-xl font-semibold">{title}</h2>
        </div>
        <DataSourceEditor
          provider={provider}
          csrf={csrf}
          onClose={onBack}
          onSaved={(created) => onCreated(created.id)}
          onEditedChange={(next) => {
            edited.current = next;
          }}
        />
        {confirmDialog}
      </div>
    );
  const onOpenChange = (open: boolean) => {
    if (!open) leaveEditor(onClose);
  };
  if (presentation === "panel" && phone)
    return (
      <Drawer open onOpenChange={onOpenChange}>
        <DrawerContent
          ref={dialogContentRef}
          className="max-h-[calc(100dvh-2rem)]"
        >
          <DrawerHeader className="sr-only">
            <DrawerTitle>{title}</DrawerTitle>
            <DrawerDescription>{dialogDescription}</DrawerDescription>
          </DrawerHeader>
          <div className="min-h-0 overflow-y-auto px-4 pb-4">{body}</div>
        </DrawerContent>
      </Drawer>
    );
  if (presentation === "panel")
    return (
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent
          ref={dialogContentRef}
          side="right"
          showCloseButton={provider !== undefined}
          className="w-full overflow-y-auto p-6 sm:max-w-lg lg:max-w-3xl"
        >
          <SheetHeader className="sr-only">
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription>{dialogDescription}</SheetDescription>
          </SheetHeader>
          {body}
        </SheetContent>
      </Sheet>
    );
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        ref={dialogContentRef}
        showCloseButton={provider !== undefined}
        className={
          provider === undefined
            ? "max-h-[calc(100dvh-2rem)] w-[min(48rem,calc(100vw-2rem))] max-w-none overflow-y-auto"
            : "max-h-[calc(100dvh-2rem)] overflow-y-auto sm:w-[calc(100vw-2rem)] sm:max-w-3xl"
        }
      >
        <DialogHeader className="sr-only">
          <DialogTitle render={<div />}>{title}</DialogTitle>
          <DialogDescription>{dialogDescription}</DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}
