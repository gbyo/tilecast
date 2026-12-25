import {
  InstalledManagedPresentation,
  useHasManagedPresentationOf,
} from "../../components/ManagedPresentation";
import { ConnectionReviewSection } from "./ConnectionReviewSection";
import { EventReviewSection } from "./EventReviewSection";
import { WebhookReviewSection } from "./WebhookReviewSection";
import { CapabilityReviewSection } from "./CapabilityReviewSection";
import { ProviderReviewSection } from "./ProviderReviewSection";
import { FeedReviewSection } from "./FeedReviewSection";
import {
  presentationPath,
  useOpenNativeWorkflow,
} from "@/native-presentation/openNativePresentation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, CircleAlert } from "lucide-react";
import { Link } from "react-router";
import {
  contributionRows,
  type PluginsT,
} from "@tilecast/catalog/plugin-model";
import {
  AboutSection,
  CapabilitiesSection,
  ContributionsSection,
  PackageAboutCard,
  PluginDetailHero,
  PluginDetailLayout,
  PluginScreenshotCarousel,
  ReleaseHistorySection,
  RequirementsSection,
} from "@tilecast/catalog/plugins";
import type {
  GitHubInstallReview,
  InstalledPackage,
  PluginStoreEntry,
  PluginSummary,
} from "../../api/types";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { buttonVariants } from "../../components/ui/button";
import { Skeleton } from "../../components/ui/skeleton";
import { useWideLayout } from "../../hooks/use-wide-layout";
import { PackageJobs } from "../PackageJobs";
import { PackageStudioUI } from "../PackageStudioUI";
import {
  usePackage,
  usePackagePreview,
  type usePackageLifecycle,
} from "../pluginCatalog";
import { StudioCatalogHost } from "../StudioCatalogHost";
import { PackageStatusCard, type UpdateControls } from "./DetailSidebar";
import {
  buildDetailView,
  detailCapabilityRows,
  primaryAction,
  type PluginDetailViewModel,
} from "./detailView";
import { OperationError } from "./OperationError";
import { PackageConfiguration } from "./PackageConfiguration";
import { PackageContent } from "./PackageContent";
import { PackageDangerZone, PackageManagement } from "./PackageManagement";
import { PackageReviewDialog } from "./PackageReviewDialog";
import { PrimaryActionControl } from "./PrimaryActionControl";
import { IncompatibleAlert } from "./ReviewBody";
import { TechnicalDetails } from "./TechnicalDetails";
import { technicalRows } from "./technicalDetailsModel";

const incompatibleId = "detail-incompatible";

export function StoreBackLink() {
  const { t } = useTranslation("plugins");
  return (
    <Link
      to="/plugins/store"
      className={buttonVariants({
        variant: "ghost",
        size: "sm",
        className: "-ml-2 w-fit max-md:hidden",
      })}
    >
      <ArrowLeft data-icon="inline-start" aria-hidden="true" />
      {t("store.backToExplore")}
    </Link>
  );
}

/**
 * Everything that went wrong or blocks the action, in one place above the
 * content. Nothing, not an empty row, when there is nothing to say.
 */
function detailAlerts({
  view,
  installError,
  operationError,
  updateError,
  packageLoadFailed,
  t,
}: {
  view: PluginDetailViewModel;
  installError: unknown;
  operationError: unknown;
  updateError: unknown;
  packageLoadFailed: boolean;
  t: PluginsT;
}) {
  const any =
    !view.compatible ||
    Boolean(installError) ||
    Boolean(operationError) ||
    Boolean(updateError) ||
    packageLoadFailed;
  if (!any) return undefined;
  return (
    <>
      {!view.compatible && (
        <IncompatibleAlert id={incompatibleId} range={view.tilecastRange} />
      )}
      <OperationError error={installError} />
      <OperationError error={operationError} />
      <OperationError error={updateError} />
      {packageLoadFailed && (
        <Alert variant="destructive">
          <AlertDescription>{t("packages.loadError")}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

/**
 * The management column of an installed package: settings, jobs, rollback,
 * and removal, in that order. Rollback and removal clear each other's error
 * so only the latest operation speaks.
 */
function PackageManageBlock({
  view,
  installedPackage,
  csrfToken,
  packages,
  onRemoved,
}: {
  view: PluginDetailViewModel;
  installedPackage: InstalledPackage;
  csrfToken: string;
  packages: ReturnType<typeof usePackageLifecycle>;
  onRemoved: () => void;
}) {
  const { rollback, remove } = packages;
  const capabilities = installedPackage.capabilities;
  const showSettings = Boolean(capabilities?.studioUI);
  const showJobs = Boolean(capabilities?.background || capabilities?.realtime);
  return (
    <div className="grid content-start gap-8">
      {showSettings && (
        <PackageStudioUI
          key={installedPackage.digest}
          packageId={view.packageId}
          csrfToken={csrfToken}
        />
      )}
      <PackageConfiguration installedPackage={installedPackage} />
      {showJobs && <PackageJobs packageId={view.packageId} />}
      {installedPackage.hasRollback && (
        <PackageManagement
          name={view.name}
          pending={rollback.isPending}
          error={rollback.error}
          onRollback={() => {
            rollback.reset();
            remove.reset();
            rollback.mutate(view.packageId);
          }}
        />
      )}
      <PackageDangerZone
        packageId={view.packageId}
        pending={remove.isPending}
        error={remove.error}
        onRemove={() => {
          rollback.reset();
          remove.reset();
          remove.mutate(view.packageId, { onSuccess: onRemoved });
        }}
      />
    </div>
  );
}

/** The release's notes about an included plugin. */
function attentionNotes(view: PluginDetailViewModel) {
  const attention = view.plugin?.attention ?? [];
  if (attention.length === 0) return undefined;
  return attention.map((note) => (
    <Alert key={note.code}>
      <CircleAlert aria-hidden="true" />
      <AlertDescription>{note.message}</AlertDescription>
    </Alert>
  ));
}

/**
 * The plugin's page on the public website. Custom repositories are private to
 * the installation and have none.
 */
function publicListing(view: PluginDetailViewModel, t: PluginsT) {
  if (view.sourceKind === "custom") return undefined;
  return {
    href: `https://tilecast.org/plugins/${encodeURIComponent(view.packageId)}/`,
    label: t("store.detail.publicListing"),
  };
}

type StoreDetailProps = {
  entry: PluginStoreEntry;
  csrfToken: string;
  canInstall: boolean;
  installingPlugin: boolean;
  onInstallPlugin: (plugin: PluginSummary) => void;
  installingExternal: boolean;
  onInstallExternal: () => void;
  /** The marketplace review for this entry, once resolved. */
  review: GitHubInstallReview | undefined;
  resolvingReview: boolean;
  onReviewMarketplace: () => void;
  onCancelReview: () => void;
  installError: unknown;
  packages: ReturnType<typeof usePackageLifecycle>;
  onRemoved: () => void;
};

/** The package reads are enabled only for the same surfaces as before:
 * installed external packages, or Marketplace review previews for installers.
 */
function useDetailPackage(
  view: PluginDetailViewModel,
  { csrfToken, canInstall }: Pick<StoreDetailProps, "csrfToken" | "canInstall">,
) {
  const managed = view.external && view.installed;
  const installedQuery = usePackage(view.packageId, managed);
  const preview = usePackagePreview(
    view.packageId,
    view.digest,
    csrfToken,
    canInstall && view.sourceKind === "marketplace" && !view.installed,
  );
  const installedPackage = managed ? installedQuery.data : undefined;
  const previewed = view.installed ? undefined : preview.data;
  return {
    installedPackage,
    ...packageMetadata(installedPackage, previewed),
    manageable: canInstall && managed,
    loadingInstalled: managed && installedQuery.isLoading,
    loadingPackage: (managed && installedQuery.isLoading) || preview.isLoading,
    packageLoadFailed: managed && installedQuery.isError,
  };
}

/** A failed read leaves the contribution and capability sections unknown,
 * rather than implying that the package makes no requests.
 */
function packageMetadata(
  installedPackage: InstalledPackage | undefined,
  previewed: GitHubInstallReview | undefined,
) {
  const contributions = installedPackage
    ? contributionRows(installedPackage.contributions)
    : previewed
      ? contributionRows(
          previewed.contributions.map(({ type, path, id }) => ({
            kind: type,
            path,
            id,
          })),
        )
      : null;
  const manifest = installedPackage ?? previewed;
  return {
    contributions,
    capabilities: manifest ? manifest.capabilities : null,
  };
}

/** Owns the install action and its native/browser fallback. The layout only
 * decides which of the two responsive positions gets the action.
 */
function usePrimaryInstallControls(
  view: PluginDetailViewModel,
  openNative: ReturnType<typeof useOpenNativeWorkflow>,
  {
    canInstall,
    installingPlugin,
    installingExternal,
    resolvingReview,
    onInstallPlugin,
    onReviewMarketplace,
    onInstallExternal,
  }: StoreDetailProps,
) {
  const { t } = useTranslation("plugins");
  const wide = useWideLayout();
  const action = primaryAction(view, canInstall);
  const runPrimary = () => {
    if (view.plugin) onInstallPlugin(view.plugin);
    else if (view.sourceKind === "marketplace") {
      openNative(
        {
          path: presentationPath("package-review", "install", view.packageId),
          title: t("storeDetail.review.installTitle", { name: view.name }),
          size: "full",
        },
        onReviewMarketplace,
      );
    } else onInstallExternal();
  };
  const pending = view.plugin
    ? installingPlugin
    : view.sourceKind === "marketplace"
      ? resolvingReview
      : installingExternal;
  const actionControl = (className: string) => (
    <PrimaryActionControl
      action={action}
      name={view.name}
      pending={pending}
      onRun={runPrimary}
      describedBy={incompatibleId}
      className={className}
    />
  );
  const needsNote = action.kind === "none" && !view.installed;
  return {
    heroAction: wide ? actionControl("min-w-36") : undefined,
    statusAction: needsNote ? (
      <p className="text-sm text-muted-foreground">
        {t("catalog.installNote")}
      </p>
    ) : wide ? null : (
      actionControl("w-full")
    ),
  };
}

/** Update checks, native review navigation, and the browser review share one
 * state owner. A check for a different package must not appear on this page.
 */
function useDetailUpdate(
  view: PluginDetailViewModel,
  installedPackage: InstalledPackage | undefined,
  manageable: boolean,
  openNative: ReturnType<typeof useOpenNativeWorkflow>,
  { packages, canInstall }: Pick<StoreDetailProps, "packages" | "canInstall">,
) {
  const { t } = useTranslation("plugins");
  const [updateOpen, setUpdateOpen] = useState(false);
  const { checkUpdate, applyUpdate } = packages;
  const check =
    checkUpdate.data?.installed.packageId === view.packageId
      ? checkUpdate.data
      : undefined;
  const latest = check?.available ? check.latest : undefined;
  const onCheck = () => {
    applyUpdate.reset();
    checkUpdate.mutate(view.packageId);
  };
  const onReview = () => {
    openNative(
      {
        path: presentationPath("package-review", "update", view.packageId),
        title: t("storeDetail.review.updateTitle", { name: view.name }),
        size: "full",
      },
      () => {
        if (latest && installedPackage) {
          setUpdateOpen(true);
          return;
        }
        applyUpdate.reset();
        checkUpdate.mutate(view.packageId, {
          onSuccess: (result) => {
            if (result.available) setUpdateOpen(true);
          },
        });
      },
    );
  };
  const update: UpdateControls | undefined = manageable
    ? {
        checking: checkUpdate.isPending,
        onCheck,
        upToDate: Boolean(check && !check.available),
        resolved: Boolean(latest && installedPackage),
        onReview,
      }
    : undefined;
  const reviewDialog = latest && installedPackage && (
    <PackageReviewDialog
      open={updateOpen}
      onOpenChange={setUpdateOpen}
      review={latest}
      installed={installedPackage}
      adoption={check?.adoption}
      canConfirm={canInstall}
      confirming={applyUpdate.isPending}
      error={applyUpdate.error}
      onConfirm={(adoptLegacy) =>
        applyUpdate.mutate(
          { packageId: view.packageId, digest: latest.digest, adoptLegacy },
          {
            onSuccess: () => {
              setUpdateOpen(false);
              checkUpdate.reset();
            },
          },
        )
      }
    />
  );
  return {
    update,
    reviewDialog,
    error: checkUpdate.error,
    updateAvailable: latest !== undefined || view.updateAvailable,
    latestVersion:
      latest?.version ?? (view.updateAvailable ? view.version : undefined),
  };
}

function packageTechnicalDetails(
  view: PluginDetailViewModel,
  installedPackage: InstalledPackage | undefined,
  t: PluginsT,
) {
  if (!view.external) return undefined;
  const rows = technicalRows(
    {
      packageId: view.packageId,
      digest: installedPackage?.digest ?? view.digest,
      registry: installedPackage?.registryReference,
      signer: installedPackage?.signerIdentity,
      source: installedPackage?.sourceReference,
      runtimeModule: installedPackage?.runtime?.module,
      jobIds: [
        ...(installedPackage?.capabilities?.background?.jobs ?? []),
        ...(installedPackage?.capabilities?.realtime?.jobs ?? []),
      ].map((job) => job.id),
      contributions: installedPackage?.contributions,
    },
    t,
  );
  return rows.length > 0 ? <TechnicalDetails rows={rows} /> : undefined;
}

/** Managed presentations are visible even to Viewers; installation
 * management remains restricted to people who may install packages.
 */
function packageManagement(
  view: PluginDetailViewModel,
  installedPackage: InstalledPackage | undefined,
  hasLegacyPresentation: boolean,
  { canInstall, csrfToken, packages, onRemoved }: StoreDetailProps,
) {
  if (!installedPackage) return undefined;
  const requestsManagedPresentation = Boolean(
    installedPackage.capabilities?.services?.some(
      (service) => service.id === "managed-presentations.manage",
    ),
  );
  // A feed may have taken over the legacy presentation. The section stays
  // while the presentation exists, for Create editable copy.
  const hasManagedPresentation =
    requestsManagedPresentation || hasLegacyPresentation;
  if (!hasManagedPresentation && !canInstall) return undefined;
  return (
    <>
      {hasManagedPresentation && (
        <InstalledManagedPresentation
          packageId={view.packageId}
          requested={requestsManagedPresentation}
        />
      )}
      {canInstall && (
        <PackageManageBlock
          view={view}
          installedPackage={installedPackage}
          csrfToken={csrfToken}
          packages={packages}
          onRemoved={onRemoved}
        />
      )}
    </>
  );
}

/** The public catalog components own the shared rendering. This page
 * assembles the installation-specific reads, actions and review surfaces.
 */
function StoreDetailContent({
  view,
  ...props
}: StoreDetailProps & { view: PluginDetailViewModel }) {
  const { t } = useTranslation("plugins");
  const detail = useDetailPackage(view, props);
  const { installedPackage } = detail;
  const hasLegacyPresentation = useHasManagedPresentationOf(
    view.packageId,
    Boolean(view.external && view.installed),
  );
  // Both actions share the native workflow's pending-navigation guard.
  const openNative = useOpenNativeWorkflow();
  const primary = usePrimaryInstallControls(view, openNative, props);
  const update = useDetailUpdate(
    view,
    installedPackage,
    detail.manageable,
    openNative,
    props,
  );
  const marketplaceReview = view.installed ? undefined : props.review;

  return (
    <StudioCatalogHost>
      <PluginDetailLayout
        as="main"
        back={<StoreBackLink />}
        hero={
          <PluginDetailHero
            view={view}
            updateAvailable={update.updateAvailable}
            action={primary.heroAction}
          />
        }
        alerts={detailAlerts({
          view,
          installError: props.installError,
          operationError: marketplaceReview
            ? undefined
            : props.packages.install.error,
          updateError: update.error,
          packageLoadFailed: detail.packageLoadFailed,
          t,
        })}
        screenshots={
          view.screenshots.length > 0 && (
            <PluginScreenshotCarousel screenshots={view.screenshots} />
          )
        }
        status={
          <PackageStatusCard
            view={view}
            installedPackage={installedPackage}
            latestVersion={update.latestVersion}
            primaryAction={primary.statusAction}
            update={update.update}
          />
        }
        about={
          <PackageAboutCard
            view={view}
            verified={installedPackage?.trust === "verified"}
            listing={publicListing(view, t)}
          />
        }
        technical={packageTechnicalDetails(view, installedPackage, t)}
        manage={packageManagement(
          view,
          installedPackage,
          hasLegacyPresentation,
          props,
        )}
        footer={
          <>
            {detail.loadingInstalled && (
              <Skeleton className="h-24 rounded-xl" />
            )}
            {marketplaceReview && (
              <PackageReviewDialog
                open
                onOpenChange={(open) => {
                  if (!open) props.onCancelReview();
                }}
                review={marketplaceReview}
                updatePlane="catalog"
                canConfirm={props.canInstall}
                confirming={props.installingExternal}
                onConfirm={props.onInstallExternal}
                error={props.packages.install.error}
              />
            )}
            {update.reviewDialog}
          </>
        }
      >
        <AboutSection view={view} notes={attentionNotes(view)} />
        {installedPackage && (
          <PackageContent installedPackage={installedPackage} />
        )}
        {view.sourceKind !== "included" && (
          <ContributionsSection
            contributions={detail.contributions}
            loading={detail.loadingPackage}
          />
        )}
        <CapabilitiesSection
          rows={detailCapabilityRows(view, detail.capabilities)}
          loading={detail.loadingPackage}
        />
        <ConnectionReviewSection view={view} />
        <FeedReviewSection view={view} />
        <EventReviewSection view={view} />
        <WebhookReviewSection view={view} />
        <ProviderReviewSection view={view} />
        <CapabilityReviewSection view={view} />
        <RequirementsSection requirements={view.plugin?.requirements ?? []} />
        <ReleaseHistorySection
          releases={view.releases}
          installedVersion={installedPackage?.version ?? view.installedVersion}
        />
      </PluginDetailLayout>
    </StudioCatalogHost>
  );
}

/** Every source shares the same plugin page when it has a detail block. */
export function StoreDetail(props: StoreDetailProps) {
  const view = buildDetailView(props.entry);
  if (!view) return null;
  return <StoreDetailContent {...props} view={view} />;
}
