import { studioRequest } from "@tilecast/studio";
import type { FeedDataset, SchoolDocument, SchoolOverview } from "./types";

const base = "/plugins/bell-schedule";
const csrf = (token: string) => ({ "X-CSRF-Token": token });

/** The plugin's own routes and the host's schedule and feed routes. */
export const api = {
  overview: () =>
    studioRequest<{ items: SchoolOverview[]; total: number }>(
      `${base}/overview`,
    ),
  changeDay: (
    id: string,
    date: string,
    change: { closed: boolean; dayType: string; label: string },
    token: string,
  ) =>
    studioRequest<SchoolOverview>(`${base}/schools/${id}/days/${date}`, {
      method: "PUT",
      headers: csrf(token),
      body: JSON.stringify(change),
    }),
  restoreDay: (id: string, date: string, token: string) =>
    studioRequest<SchoolOverview>(`${base}/schools/${id}/days/${date}`, {
      method: "DELETE",
      headers: csrf(token),
    }),
  school: (id: string) =>
    studioRequest<SchoolDocument>(`${base}/schools/${id}`),
  create: (body: object, token: string) =>
    studioRequest<SchoolDocument>(`${base}/schools`, {
      method: "POST",
      headers: csrf(token),
      body: JSON.stringify(body),
    }),
  update: (id: string, body: object, token: string) =>
    studioRequest<SchoolDocument>(`${base}/schools/${id}`, {
      method: "PUT",
      headers: csrf(token),
      body: JSON.stringify(body),
    }),
  remove: (id: string, token: string) =>
    studioRequest<void>(`${base}/schools/${id}`, {
      method: "DELETE",
      headers: csrf(token),
    }),
  feeds: () =>
    studioRequest<{ items: FeedDataset[] }>("/plugins/bell_schedule/feeds"),
};

export const queryKeys = {
  overview: ["bell-schedule", "overview"],
  feeds: ["bell-schedule", "feeds"],
  school: (id: string) => ["bell-schedule", "school", id],
} as const;
