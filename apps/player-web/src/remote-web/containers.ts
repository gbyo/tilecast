/**
 * The service worker's pending remote web containers: registered by the
 * Player page, served once to the Runtime's frame navigation, and forgotten
 * after CONTAINER_TTL_MS if never requested.
 */
import {
  REMOTE_WEB_ROUTE,
  containerResponse,
  validFramePlan,
  type FramePlan,
} from "./plan";

export const CONTAINER_TTL_MS = 30_000;
const MAX_PENDING = 8;

interface Pending {
  plan: FramePlan;
  frameSources: string[];
  expires: number;
}

export class RemoteWebContainers {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly now: () => number) {}

  /** Accepts a registration only when its plan and sources are valid. */
  register(data: unknown): boolean {
    this.expire();
    const value = data as {
      token?: unknown;
      plan?: unknown;
      frameSources?: unknown;
    };
    if (
      typeof value?.token !== "string" ||
      !/^[a-f0-9]{32}$/.test(value.token) ||
      !validFramePlan(value.plan, value.token, value.frameSources) ||
      this.pending.has(value.token) ||
      this.pending.size >= MAX_PENDING
    )
      return false;
    this.pending.set(value.token, {
      plan: value.plan,
      frameSources: value.frameSources as string[],
      expires: this.now() + CONTAINER_TTL_MS,
    });
    return true;
  }

  /** The container for a route path, once. */
  take(pathname: string): Response | null {
    this.expire();
    if (!pathname.startsWith(REMOTE_WEB_ROUTE)) return null;
    const token = pathname.slice(REMOTE_WEB_ROUTE.length);
    const entry = this.pending.get(token);
    if (!entry) return null;
    this.pending.delete(token);
    const { html, headers } = containerResponse(entry.plan, entry.frameSources);
    return new Response(html, { status: 200, headers });
  }

  private expire(): void {
    const now = this.now();
    for (const [token, entry] of this.pending)
      if (entry.expires <= now) this.pending.delete(token);
  }
}
