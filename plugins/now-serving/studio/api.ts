import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { studioRequest, useStudioSession } from "@tilecast/studio";
import type { Queue } from "./types";

const base = "/plugins/now-serving";
const overviewKey = ["now-serving", "overview"] as const;
type Overview = { items: Queue[]; total: number };

export type QueueAction =
  | { kind: "call"; counter: string; ticket?: string }
  | { kind: "repeat"; call: string }
  | { kind: "undo"; call: string }
  | { kind: "next"; number: number; clear: boolean };

function send(queue: string, action: QueueAction, token: string) {
  const path = `${base}/queues/${queue}`;
  const headers = { "X-CSRF-Token": token };
  switch (action.kind) {
    case "call":
      return studioRequest<Queue>(`${path}/calls`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          counter: action.counter,
          ticket: action.ticket ?? "",
        }),
      });
    case "repeat":
      return studioRequest<Queue>(`${path}/calls/${action.call}/repeat`, {
        method: "POST",
        headers,
      });
    case "undo":
      return studioRequest<Queue>(`${path}/calls/${action.call}`, {
        method: "DELETE",
        headers,
      });
    case "next":
      return studioRequest<Queue>(`${path}/next`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ number: action.number, clear: action.clear }),
      });
  }
}

/** The queues, read again often enough to follow the other counters. */
export const useQueues = (refetchInterval: number) =>
  useQuery({
    queryKey: overviewKey,
    queryFn: () => studioRequest<Overview>(`${base}/overview`),
    refetchInterval,
  });

/** The Data Source of each queue, by queue ID. */
export const useQueueDataSources = () =>
  useQuery({
    queryKey: ["now-serving", "feeds"],
    queryFn: () =>
      studioRequest<{ items: { id: string; instanceId?: string }[] }>(
        "/plugins/now_serving/feeds",
      ),
    select: ({ items }) =>
      new Map(items.map((item) => [item.instanceId, item.id])),
  });

/** Runs one action and shows the queue as the Server answers it. */
export function useQueueAction(queue: string) {
  const client = useQueryClient();
  const session = useStudioSession();
  return useMutation({
    // A poll that left before the call must not bring the old number back.
    onMutate: () => client.cancelQueries({ queryKey: overviewKey }),
    mutationFn: (action: QueueAction) => send(queue, action, session.csrfToken),
    onSuccess: (next) =>
      client.setQueryData<Overview>(
        overviewKey,
        (current) =>
          current && {
            ...current,
            items: current.items.map((item) =>
              item.id === next.id ? next : item,
            ),
          },
      ),
  });
}
