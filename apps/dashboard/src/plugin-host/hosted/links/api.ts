import type { components } from "@tilecast/api-schema/generated/openapi";
import { request } from "../../../api/client";

export type PluginLinks = components["schemas"]["PluginLinks"];
export type PluginLinkKind = components["schemas"]["PluginLinkKind"];
export type PluginLink = components["schemas"]["PluginLink"];
export type PluginApprovedLinkOrigin =
  components["schemas"]["PluginApprovedLinkOrigin"];

/**
 * The Studio client for a plugin's public links: core routes below
 * `/plugins/{pluginId}`, not routes of the plugin.
 */
export function linksClient(pluginId: string) {
  const base = `/plugins/${pluginId}`;
  return {
    list: (kind?: string, cursor?: string) => {
      const query = new URLSearchParams();
      if (kind) query.set("kind", kind);
      if (cursor) query.set("cursor", cursor);
      return request<PluginLinks>(`${base}/links${query.size ? `?${query}` : ""}`);
    },
    remove: (code: string, token: string) =>
      request<void>(`${base}/links/${code}`, {
        method: "DELETE",
        headers: { "X-CSRF-Token": token },
      }),
    approveOrigin: (kind: string, origin: string, token: string) =>
      request<PluginApprovedLinkOrigin>(`${base}/link-kinds/${kind}/origins`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
        body: JSON.stringify({ origin }),
      }),
    revokeOrigin: (kind: string, origin: string, token: string) =>
      request<void>(
        `${base}/link-kinds/${kind}/origins?${new URLSearchParams({ origin })}`,
        { method: "DELETE", headers: { "X-CSRF-Token": token } },
      ),
  };
}

export const linksKey = (pluginId: string) =>
  ["plugin-links", pluginId] as const;
