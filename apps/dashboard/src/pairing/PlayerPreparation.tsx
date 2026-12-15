import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import type { SetupDevice } from "../api/domains/system";
import { useAuth } from "../auth/AuthProvider";
import { useCapabilities } from "../auth/capabilities";
import { Button } from "../components/ui/button";
import { Progress } from "../components/ui/progress";
import { Spinner } from "../components/ui/spinner";
import { useFormatLocale } from "../i18n";
import { formatBytes } from "../lib/formatBytes";

type Preparation = Awaited<ReturnType<typeof api.prepareSetupPlayer>>;

const PROGRESS_REFRESH_MS = 2000;

/** The queries that show a Player once its download is cached. */
const READY_QUERIES = [["player-setup-options"], ["edge-install-availability"]];

/**
 * A new installation has no cached Player. When the person may manage Player
 * releases, the Server fetches the newest Stable release for the device, so
 * setup shows progress and then a download instead of the release library.
 * Otherwise, and when nothing can be fetched, the fallback is shown.
 */
export function PlayerPreparation({
  devices,
  fallback,
}: {
  devices: SetupDevice[];
  fallback: ReactNode;
}) {
  const { can } = useCapabilities();
  if (!can("player.releases")) return fallback;
  return <PreparationStatus devices={devices} fallback={fallback} />;
}

function PreparationStatus({
  devices,
  fallback,
}: {
  devices: SetupDevice[];
  fallback: ReactNode;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const locale = useFormatLocale();
  const csrf = useAuth().status?.csrfToken ?? "";
  const client = useQueryClient();
  const key = ["setup-preparation", devices];
  // Once nothing is downloading, the setup catalog shows the cached Player.
  // Only a finished download changes the catalog.
  const settle = (items: Preparation[]) => {
    if (
      !items.some((item) => item.state === "preparing") &&
      items.some((item) => item.state === "ready")
    )
      for (const queryKey of READY_QUERIES)
        void client.invalidateQueries({ queryKey });
    return items;
  };
  const start = useQuery({
    queryKey: [...key, "start"],
    queryFn: async () =>
      settle(
        await Promise.all(
          devices.map((device) => api.prepareSetupPlayer(device, csrf)),
        ),
      ),
    staleTime: Infinity,
    retry: false,
  });
  const started = start.data?.some((item) => item.state === "preparing");
  const progress = useQuery({
    queryKey: [...key, "progress", start.dataUpdatedAt],
    queryFn: async () =>
      settle(
        await Promise.all(
          devices.map((device) => api.setupPreparation(device)),
        ),
      ),
    enabled: Boolean(started),
    refetchInterval: (query) =>
      query.state.data?.some((item) => item.state === "preparing")
        ? PROGRESS_REFRESH_MS
        : false,
  });
  const items = progress.data ?? start.data;
  if (start.isPending)
    return (
      <p
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <Spinner aria-hidden="true" /> {t("setup.preparing")}
      </p>
    );
  if (items?.some((item) => item.state === "preparing")) {
    const total = items.reduce((sum, item) => sum + item.sizeBytes, 0);
    const done = items.reduce(
      (sum, item) =>
        sum +
        (item.state === "preparing" ? item.downloadedBytes : item.sizeBytes),
      0,
    );
    return (
      <div role="status" className="grid gap-2 text-sm text-muted-foreground">
        <p className="flex items-center gap-2">
          <Spinner aria-hidden="true" /> {t("setup.preparing")}
        </p>
        <Progress
          value={total > 0 ? (done / total) * 100 : null}
          aria-label={t("setup.preparing")}
        />
        {total > 0 ? (
          <p className="tabular-nums">
            {t("setup.preparingProgress", {
              done: formatBytes(done, locale),
              total: formatBytes(total, locale),
            })}
          </p>
        ) : null}
      </div>
    );
  }
  if (start.isError || items?.some((item) => item.state === "failed"))
    return (
      <div role="alert" className="grid gap-2 text-sm">
        <p>{t("setup.prepareFailed")}</p>
        <Button
          variant="outline"
          size="sm"
          className="w-fit"
          disabled={start.isFetching}
          onClick={() => void start.refetch()}
        >
          {start.isFetching && <Spinner aria-hidden="true" />}
          {t("common:actions.retry")}
        </Button>
      </div>
    );
  return fallback;
}
