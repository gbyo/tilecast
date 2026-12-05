import type { components } from "@tilecast/api-schema/generated/openapi";
import { request } from "../../../api/client";

export type ModerationQueue = components["schemas"]["PluginModerationQueue"];
export type ModerationItem = components["schemas"]["PluginModerationItem"];
export type ModerationResult = components["schemas"]["PluginModerationResult"];
export type ModerationState = NonNullable<ModerationItem["state"]>;
export type ModerationDecision = {
  itemId: string;
  decision: "approved" | "rejected";
  note?: string;
};

/**
 * The Studio client for a plugin's moderation queues: core routes below
 * `/plugins/{pluginId}/moderation`, not routes of the plugin.
 */
export function moderationClient(pluginId: string) {
  const base = `/plugins/${pluginId}/moderation`;
  return {
    queues: () => request<ModerationQueue[]>(base),
    items: (queue: string, state: ModerationState, after = "") =>
      request<ModerationItem[]>(
        `${base}/${queue}/items?${new URLSearchParams({ state, ...(after && { after }) })}`,
      ),
    decide: (queue: string, decisions: ModerationDecision[], token: string) =>
      request<ModerationResult[]>(`${base}/${queue}/decisions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
        body: JSON.stringify({ decisions }),
      }),
    takeDown: (queue: string, itemId: string, note: string, token: string) =>
      request<ModerationResult>(
        `${base}/${queue}/items/${encodeURIComponent(itemId)}/takedown`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": token,
          },
          body: JSON.stringify(note ? { note } : {}),
        },
      ),
  };
}

/** The address of one image of an item, for an img element. */
export const moderationMediaUrl = (
  pluginId: string,
  queue: string,
  itemId: string,
  position: number,
) =>
  `/api/v1/plugins/${pluginId}/moderation/${queue}/items/${encodeURIComponent(itemId)}/media/${position}`;

export const moderationQueuesKey = (pluginId: string) =>
  ["plugin-moderation", pluginId] as const;

export const moderationItemsKey = (
  pluginId: string,
  queue: string,
  state: ModerationState,
  after = "",
) => ["plugin-moderation", pluginId, queue, state, after] as const;
