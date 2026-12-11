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
import { PackageStatusCard } from "./DetailSidebar";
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
        className: "-ml-2 w-fit",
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
  showSettings,
  showJobs,
  packages,
  onRemoved,
}: {
  view: PluginDetailViewModel;
  installedPackage: InstalledPackage;
  csrfToken: string;
  showSettings: boolean;
  showJobs: boolean;
  packages: ReturnType<typeof usePackageLifecycle>;
  onRemoved: () => void;
}) {
  const { rollback, remove } = packages;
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

/**
 * One store entry on the shared plugin page, with this installation's status
 * and management. Every source shares it; the view model carries what
 * differs.
 */
export function StoreDetail({
  entry,
  csrfToken,
  canInstall,
  installingPlugin,
  onInstallPlugin,
  installingExternal,
  onInstallExternal,
  review,
  resolvingReview,
  onReviewMarketplace,
  onCancelReview,
  installError,
  packages,
  onRemoved,
}: {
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
}) {
  const { t } = useTranslation("plugins");
  const wide = useWideLayout();
  const view = buildDetailView(entry);
  const managed = Boolean(view?.external && view.installed);
  const installedQuery = usePackage(entry.packageId, managed);
  const preview = usePackagePreview(
    entry.packageId,
    view?.digest,
    csrfToken,
    canInstall && view?.sourceKind === "marketplace" && !view.installed,
  );
  const [updateOpen, setUpdateOpen] = useState(false);
  const openNative = useOpenNativeWorkflow();
  const hasLegacyPresentation = useHasManagedPresentationOf(
    entry.packageId,
    managed,
  );
  if (!view) return null;

  const installedPackage = managed ? installedQuery.data : undefined;
  const { checkUpdate, applyUpdate } = packages;
  const check =
    checkUpdate.data?.installed.packageId === view.packageId
      ? checkUpdate.data
      : undefined;
  const latest = check?.available ? check.latest : undefined;
  const updateAvailable = latest !== undefined || view.updateAvailable;
  const action = primaryAction(view, canInstall);
  const marketplaceReview = view.installed ? undefined : review;
  const externalError = packages.install.error;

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

  const actionControl = (className?: string) => (
    <PrimaryActionControl
      action={action}
      name={view.name}
      pending={pending}
      onRun={runPrimary}
      describedBy={incompatibleId}
      className={className}
    />
  );
  // Where the wide-viewport hero carries the action, the card keeps only the
  // reason there is none.
  const needsNote = action.kind === "none" && !view.installed;
  const note = needsNote ? (
    <p className="text-sm text-muted-foreground">{t("catalog.installNote")}</p>
  ) : null;

  // A package that cannot be read leaves both null, and the page refers to
  // the install review, which reports why.
  const previewed = view.installed ? undefined : preview.data;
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
  const capabilities = manifest ? manifest.capabilities : null;
  const loadingPackage =
    (managed && installedQuery.isLoading) || preview.isLoading;

  const technical = view.external
    ? technicalRows(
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
      )
    : [];

  const manageable = canInstall && managed;
  const settings = manageable && installedPackage?.capabilities?.studioUI;
  const jobs =
    manageable &&
    (installedPackage?.capabilities?.background ||
      installedPackage?.capabilities?.realtime);
  const hasManageBlock = manageable && installedPackage !== undefined;
  const requestsManagedPresentation = Boolean(
    installedPackage?.capabilities?.services?.some(
      (service) => service.id === "managed-presentations.manage",
    ),
  );
  // A feed may have taken over the legacy presentation. The section stays
  // while the presentation exists, for Create editable copy.
  const hasManagedPresentation =
    managed &&
    installedPackage !== undefined &&
    (requestsManagedPresentation || hasLegacyPresentation);

  return (
    <StudioCatalogHost>
      <PluginDetailLayout
        as="main"
        back={<StoreBackLink />}
        hero={
          <PluginDetailHero
            view={view}
            updateAvailable={updateAvailable}
            action={wide ? actionControl("min-w-36") : undefined}
          />
        }
        alerts={detailAlerts({
          view,
          installError,
          operationError: marketplaceReview ? undefined : externalError,
          updateError: checkUpdate.error,
          packageLoadFailed: managed && installedQuery.isError,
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
            latestVersion={
              latest?.version ??
              (view.updateAvailable ? view.version : undefined)
            }
            primaryAction={
              needsNote ? note : wide ? null : actionControl("w-full")
            }
            update={
              manageable
                ? {
                    checking: checkUpdate.isPending,
                    onCheck: () => {
                      applyUpdate.reset();
                      checkUpdate.mutate(view.packageId);
                    },
                    upToDate: Boolean(check && !check.available),
                    resolved: Boolean(latest && installedPackage),
                    // A listing can already know there is an update. Review
                    // then resolves it first and opens the surface as soon
                    // as the resolved review is in hand.
                    onReview: () => {
                      openNative(
                        {
                          path: presentationPath(
                            "package-review",
                            "update",
                            view.packageId,
                          ),
                          title: t("storeDetail.review.updateTitle", {
                            name: view.name,
                          }),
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
                    },
                  }
                : undefined
            }
          />
        }
        about={
          <PackageAboutCard
            view={view}
            verified={installedPackage?.trust === "verified"}
            listing={publicListing(view, t)}
          />
        }
        technical={
          technical.length > 0 && <TechnicalDetails rows={technical} />
        }
        manage={
          (hasManagedPresentation || hasManageBlock) && (
            <>
              {hasManagedPresentation && (
                <InstalledManagedPresentation
                  packageId={view.packageId}
                  requested={requestsManagedPresentation}
                />
              )}
              {hasManageBlock && installedPackage && (
                <PackageManageBlock
                  view={view}
                  installedPackage={installedPackage}
                  csrfToken={csrfToken}
                  showSettings={Boolean(settings)}
                  showJobs={Boolean(jobs)}
                  packages={packages}
                  onRemoved={onRemoved}
                />
              )}
            </>
          )
        }
        footer={
          <>
            {managed && installedQuery.isLoading && (
              <Skeleton className="h-24 rounded-xl" />
            )}

            {marketplaceReview && (
              <PackageReviewDialog
                open
                onOpenChange={(open) => {
                  if (!open) onCancelReview();
                }}
                review={marketplaceReview}
                updatePlane="catalog"
                canConfirm={canInstall}
                confirming={installingExternal}
                onConfirm={onInstallExternal}
                error={packages.install.error}
              />
            )}
            {latest && installedPackage && (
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
                    {
                      packageId: view.packageId,
                      digest: latest.digest,
                      adoptLegacy,
                    },
                    {
                      onSuccess: () => {
                        setUpdateOpen(false);
                        checkUpdate.reset();
                      },
                    },
                  )
                }
              />
            )}
          </>
        }
      >
        <AboutSection view={view} notes={attentionNotes(view)} />
        {installedPackage && (
          <PackageContent installedPackage={installedPackage} />
        )}
        {view.sourceKind !== "included" && (
          <ContributionsSection
            contributions={contributions}
            loading={loadingPackage}
          />
        )}
        <CapabilitiesSection
          rows={detailCapabilityRows(view, capabilities)}
          loading={loadingPackage}
        />
        <ConnectionReviewSection view={view} />
        <FeedReviewSection view={view} />
        <EventReviewSection view={view} />
        <WebhookReviewSection view={view} />
        <ProviderReviewSection view={view} />
        <CapabilityReviewSection view={view} />
        <RequirementsSection requirements={view.plugin?.requirements ?? []} />
      </PluginDetailLayout>
    </StudioCatalogHost>
  );
}
