import type { QueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { PlayerRelease } from "../../api/types";
import { playerUpdateQueries } from "../../data/playerUpdates";
import { deployable, plannable } from "./model";

/** Cache work is server-owned. Deployment remains a separate explicit request
 * once the signed artifact is fully verified. Unmounting stops the draft from
 * issuing that request; it does not cancel a shared server download. */
export async function prepareUpdate(
  client: QueryClient,
  release: PlayerRelease,
  csrf: string,
  signal: AbortSignal,
  unavailable: () => Error,
) {
  if (deployable(release)) return;
  const refresh = async () => {
    const catalog = await client.fetchQuery({
      ...playerUpdateQueries.releases(),
      staleTime: 0,
    });
    signal.throwIfAborted();
    const current = catalog.items.find((item) => item.id === release.id);
    if (!current || !plannable(current, true)) throw unavailable();
    return current;
  };
  let current = await refresh();
  if (deployable(current)) return;
  if (current.cacheStatus !== "downloading") {
    try {
      await api.cachePlayerRelease(release.id, csrf);
    } catch (error) {
      // Another authorized operator may already have started the same cache.
      current = await refresh();
      if (deployable(current)) return;
      if (current.cacheStatus !== "downloading") throw error;
    }
  }
  const deadline = Date.now() + 16 * 60_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    await new Promise<void>((resolve) => setTimeout(resolve, 1_000));
    current = await refresh();
    if (deployable(current)) return;
    if (current.cacheStatus !== "downloading") throw unavailable();
  }
  throw unavailable();
}
