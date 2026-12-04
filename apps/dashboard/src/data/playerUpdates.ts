import { queryOptions } from "@tanstack/react-query";
import { api } from "../api/client";

export const playerUpdateQueries = {
  releases: () =>
    queryOptions({
      queryKey: ["player-releases"],
      queryFn: api.playerReleases,
      refetchInterval: (q) =>
        q.state.data?.items.some((r) => r.cacheStatus === "downloading")
          ? 1_000
          : 10_000,
    }),
  recommendations: () =>
    queryOptions({
      queryKey: ["player-update-recommendations"],
      queryFn: api.updateRecommendations,
      refetchInterval: 10_000,
    }),
};
