import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  RefreshCw,
} from "lucide-react";
import type { InstalledPackage } from "../../api/types";
import { Button } from "../../components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";
import { Spinner } from "../../components/ui/spinner";
import type { PluginDetailViewModel } from "./detailView";

/** What the person can do about updates, owned by the page. */
export type UpdateControls = {
  checking: boolean;
  onCheck: () => void;
  /** The last check found nothing newer. */
  upToDate: boolean;
  /** A check has resolved an update, so reviewing it needs no further lookup. */
  resolved: boolean;
  /** Opens the update review, resolving the update first when needed. */
  onReview: () => void;
};

/**
 * The page's operational summary. It reads in this order: the current state,
 * the one thing to do about it, then the supporting version and
 * compatibility facts. On narrow viewports this card sits directly below the
 * hero and carries the install action; on a wide viewport the hero carries
 * it instead.
 */
export function PackageStatusCard({
  view,
  installedPackage,
  latestVersion,
  primaryAction,
  update,
}: {
  view: PluginDetailViewModel;
  installedPackage?: InstalledPackage;
  /** A newer version, from the listing or from a resolved check. */
  latestVersion?: string;
  /** Rendered full width; omitted where the hero holds the action. */
  primaryAction?: ReactNode;
  /** Present when the person may manage this installed package. */
  update?: UpdateControls;
}) {
  const { t, i18n } = useTranslation("plugins");
  const installedVersion = installedPackage?.version ?? view.installedVersion;
  const updateKnown =
    view.installed &&
    latestVersion !== undefined &&
    installedVersion !== undefined &&
    latestVersion !== installedVersion;
  const current = update?.upToDate === true && !updateKnown;
  const installedOn = installedPackage?.installedAt
    ? new Date(installedPackage.installedAt)
    : undefined;

  return (
    <Card role="region" aria-labelledby="package-status-title">
      <CardHeader>
        <CardTitle id="package-status-title">
          {t("storeDetail.status.title")}
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <StatusSummary
          view={view}
          installedVersion={installedVersion}
          latestVersion={latestVersion}
          updateKnown={updateKnown}
          current={current}
        />

        {primaryAction}
        {update && (
          <UpdateActions
            update={update}
            updateKnown={updateKnown}
            current={current}
          />
        )}
        {view.external && <CompatibilityNote view={view} />}
      </CardContent>
      {installedOn && !Number.isNaN(installedOn.getTime()) && (
        <CardFooter className="text-xs text-muted-foreground">
          {t("storeDetail.status.installedOn", {
            date: installedOn.toLocaleDateString(i18n.language, {
              dateStyle: "medium",
            }),
          })}
        </CardFooter>
      )}
    </Card>
  );
}

/** The current state in one line, with the version facts beneath it. */
function StatusSummary({
  view,
  installedVersion,
  latestVersion,
  updateKnown,
  current,
}: {
  view: PluginDetailViewModel;
  installedVersion: string | undefined;
  latestVersion: string | undefined;
  updateKnown: boolean;
  current: boolean;
}) {
  const { t } = useTranslation("plugins");
  return (
    <div className="grid gap-1" aria-live="polite">
      {!view.compatible ? (
        <p className="flex items-center gap-2 text-base font-semibold">
          <CircleAlert className="size-5 text-destructive" aria-hidden="true" />
          {t("storeDetail.status.notCompatible")}
        </p>
      ) : updateKnown ? (
        <>
          <p className="flex items-center gap-2 text-base font-semibold">
            <RefreshCw className="size-5" aria-hidden="true" />
            {t("store.detail.updateAvailable")}
          </p>
          <p className="flex items-center gap-2 text-sm text-muted-foreground tabular-nums">
            <span className="sr-only">
              {t("storeDetail.review.versionChange", {
                from: installedVersion,
                to: latestVersion,
              })}
            </span>
            <span aria-hidden="true">{installedVersion}</span>
            <ArrowRight className="size-3.5" aria-hidden="true" />
            <span aria-hidden="true" className="font-medium text-foreground">
              {latestVersion}
            </span>
          </p>
        </>
      ) : current ? (
        <p
          role="status"
          className="flex items-center gap-2 text-base font-semibold"
        >
          <CircleCheck className="size-5" aria-hidden="true" />
          {t("storeDetail.status.upToDate", {
            version: installedVersion ?? view.version,
          })}
        </p>
      ) : view.installed ? (
        <>
          <p className="flex items-center gap-2 text-base font-semibold">
            <CircleCheck className="size-5" aria-hidden="true" />
            {t("catalog.installed")}
          </p>
          {view.external && (installedVersion ?? view.version) && (
            <p className="text-sm text-muted-foreground tabular-nums">
              {t("store.detail.version", {
                version: installedVersion ?? view.version,
              })}
            </p>
          )}
        </>
      ) : (
        <>
          <p className="flex items-center gap-2 text-base font-semibold">
            <CircleDashed className="size-5" aria-hidden="true" />
            {t("storeDetail.status.notInstalled")}
          </p>
          {view.version && (
            <p className="text-sm text-muted-foreground tabular-nums">
              {t("store.detail.version", { version: view.version })}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Check, review, and re-check, depending on what the last check found. */
function UpdateActions({
  update,
  updateKnown,
  current,
}: {
  update: UpdateControls;
  updateKnown: boolean;
  current: boolean;
}) {
  const { t } = useTranslation("plugins");
  return (
    <div className="grid gap-2">
      {updateKnown ? (
        <Button disabled={update.checking} onClick={update.onReview}>
          {update.checking && (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          )}
          {t("storeDetail.update.review")}
        </Button>
      ) : !current ? (
        <Button
          variant="outline"
          disabled={update.checking}
          onClick={update.onCheck}
        >
          {update.checking && (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          )}
          {t("storeDetail.update.check")}
        </Button>
      ) : null}
      {(updateKnown ? update.resolved : current) && (
        <Button
          variant="ghost"
          size="sm"
          disabled={update.checking}
          onClick={update.onCheck}
        >
          {update.checking && (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          )}
          {t("storeDetail.update.checkAgain")}
        </Button>
      )}
    </div>
  );
}

/** Whether this server satisfies the package's Tilecast range, and the range. */
function CompatibilityNote({ view }: { view: PluginDetailViewModel }) {
  const { t } = useTranslation("plugins");
  const newest = view.releases?.[0];
  return (
    <p className="flex items-start gap-2 text-sm text-muted-foreground">
      {view.compatible ? (
        <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      ) : (
        <CircleAlert
          className="mt-0.5 size-4 shrink-0 text-destructive"
          aria-hidden="true"
        />
      )}
      <span>
        {view.compatible
          ? t("storeDetail.status.compatible")
          : t("storeDetail.status.incompatible")}
        <span className="block text-xs">
          {t("store.detail.requires", { range: view.tilecastRange })}
        </span>
        {newest && newest.version !== view.version && (
          <span className="mt-1 block text-xs">
            {t("storeDetail.status.newerRequires", {
              version: newest.version,
              range: newest.tilecastRange,
            })}
          </span>
        )}
      </span>
    </p>
  );
}
