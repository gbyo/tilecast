import {
  isPlayerUrl,
  originPattern,
  validScreenshotPayload,
  type ScreenshotPayload,
} from "@tilecast/companion-protocol";
import type { CaptureBinding } from "./capture-session";

export const CAPTURE_PERMISSIONS = ["tabCapture", "offscreen"];
const STORE = "screenshotGrant";
const OFFSCREEN = "offscreen.html";
const OFFSCREEN_TIMEOUT_MS = 5_000;

export interface CaptureConnection {
  tabId: number;
  documentId?: string;
  connectionId: string;
  origin: string;
  url?: string;
}

interface Grant {
  binding: CaptureBinding;
  origin: string;
  url: string;
}

type Connections = () => Promise<{
  origins: string[];
  connections: CaptureConnection[];
}>;

type PopupRequest = {
  target: "tilecast-screenshot-worker";
  kind: "start" | "status" | "stop";
  tabId: number;
};

export function popupRequest(value: unknown): PopupRequest | undefined {
  if (!value || typeof value !== "object") return undefined;
  const request = value as Record<string, unknown>;
  if (
    Object.keys(request).length !== 3 ||
    request.target !== "tilecast-screenshot-worker" ||
    !["start", "status", "stop"].includes(String(request.kind)) ||
    !Number.isSafeInteger(request.tabId) ||
    (request.tabId as number) < 0
  ) {
    return undefined;
  }
  return request as PopupRequest;
}

function isReady(value: unknown): boolean {
  return (
    !!value &&
    typeof value === "object" &&
    (value as { ready?: unknown }).ready === true
  );
}

/**
 * One locally armed tab at a time. Keep only the binding in session storage,
 * never credentials, media bytes, or the opaque stream ID. All operations are
 * serialized; a navigation invalidates in-flight authorization immediately.
 */
export class CaptureController {
  private tail: Promise<unknown> = Promise.resolve();
  private epoch = 0;
  private startingTab: number | undefined;

  constructor(private readonly connections: Connections) {}

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task, task);
    this.tail = result.catch(() => undefined);
    return result;
  }

  private async grant(): Promise<Grant | undefined> {
    const value = (await chrome.storage.session.get([STORE]))[STORE];
    return value as Grant | undefined;
  }

  private async send(kind: "start" | "status" | "stop" | "snapshot", grant: Grant, streamId?: string) {
    // A closed offscreen context or stalled getUserMedia must not pin
    // the serial queue and prevent revocation from ever taking effect.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        chrome.runtime.sendMessage({
          target: "tilecast-screenshot-offscreen",
          kind,
          binding: grant.binding,
          ...(streamId === undefined ? {} : { streamId }),
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("capture_timeout")), OFFSCREEN_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async close(): Promise<void> {
    const previous = await this.grant();
    await chrome.storage.session.remove([STORE]);
    if (previous) {
      try {
        await this.send("stop", previous);
      } catch {
        // The document may already have been destroyed.
      }
    }
    try {
      await chrome.offscreen.closeDocument();
    } catch {
      // No document, or the optional permission has already been removed.
    }
  }

  private async current(grant: Grant, requireActive: boolean): Promise<boolean> {
    try {
      const tab = await chrome.tabs.get(grant.binding.tabId);
      if (
        tab.url !== grant.url ||
        tab.pendingUrl !== undefined ||
        tab.status !== "complete" ||
        (requireActive && !tab.active)
      ) {
        return false;
      }
      const state = await this.connections();
      const entry = state.connections.find(
        (connection) =>
          connection.tabId === grant.binding.tabId &&
          connection.documentId === grant.binding.documentId &&
          connection.connectionId === grant.binding.connectionId &&
          connection.origin === grant.origin &&
          connection.url === grant.url,
      );
      if (
        !entry ||
        !state.origins.includes(grant.origin) ||
        !(await chrome.permissions.contains({
          permissions: CAPTURE_PERMISSIONS,
          origins: [originPattern(grant.url)!],
        }))
      ) {
        return false;
      }
      // Target Chrome's actual document ID, not the latest document in the tab.
      const result = await chrome.tabs.sendMessage(
        grant.binding.tabId,
        {
          target: "tilecast-screenshot-content",
          connectionId: grant.binding.connectionId,
        },
        { documentId: grant.binding.documentId },
      );
      return isReady(result);
    } catch {
      return false;
    }
  }

  async popup(request: PopupRequest): Promise<{ ready: boolean }> {
    if (request.kind === "stop" && this.startingTab === request.tabId) {
      this.epoch += 1;
    }
    return this.serial(async () => {
      try {
        if (request.kind === "start") {
          return { ready: await this.start(request.tabId) };
        }
        const grant = await this.grant();
        if (!grant || grant.binding.tabId !== request.tabId) {
          return { ready: false };
        }
        if (request.kind === "stop") {
          await this.close();
          return { ready: false };
        }
        if (!(await this.current(grant, true)) || !isReady(await this.send("status", grant))) {
          await this.close();
          return { ready: false };
        }
        return { ready: true };
      } catch {
        await this.close().catch(() => undefined);
        return { ready: false };
      }
    });
  }

  private async start(tabId: number): Promise<boolean> {
    const epoch = this.epoch;
    this.startingTab = tabId;
    try {
      const state = await this.connections();
      const connection = state.connections.find((entry) => entry.tabId === tabId);
      if (
        !connection?.documentId ||
        !connection.url ||
        !isPlayerUrl(connection.url) ||
        new URL(connection.url).origin !== connection.origin
      ) {
        return false;
      }
      const grant: Grant = {
        binding: {
          tabId,
          connectionId: connection.connectionId,
          documentId: connection.documentId,
          grantId: crypto.randomUUID(),
        },
        origin: connection.origin,
        url: connection.url,
      };
      if (!(await this.current(grant, true)) || epoch !== this.epoch) {
        return false;
      }
      await this.close();
      await chrome.offscreen.createDocument({
        url: OFFSCREEN,
        reasons: ["USER_MEDIA"],
        justification: "Capture a single JPEG on request from the authorized Tilecast Player tab.",
      });
      if (!(await this.current(grant, true)) || epoch !== this.epoch) {
        await this.close();
        return false;
      }
      // Chrome authorizes this specific target through the extension action.
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
      await chrome.storage.session.set({ [STORE]: grant });
      if (
        !isReady(await this.send("start", grant, streamId)) ||
        epoch !== this.epoch ||
        !(await this.current(grant, true)) ||
        epoch !== this.epoch
      ) {
        await this.close();
        return false;
      }
      return true;
    } catch {
      await this.close().catch(() => undefined);
      return false;
    } finally {
      this.startingTab = undefined;
    }
  }

  async readyFor(
    tabId: number,
    documentId: string,
    connectionId: string,
    url: string,
  ): Promise<boolean> {
    return this.serial(async () => {
      try {
        const grant = await this.grant();
        if (
          !grant ||
          grant.binding.tabId !== tabId ||
          grant.binding.documentId !== documentId ||
          grant.binding.connectionId !== connectionId ||
          grant.url !== url
        ) {
          return false;
        }
        if (
          !(await this.current(grant, true)) ||
          !isReady(await this.send("status", grant))
        ) {
          await this.close();
          return false;
        }
        return true;
      } catch {
        return false;
      }
    });
  }

  /** One bounded frame for the exact locally armed document. No credentials,
   * arbitrary URLs or stream handles are accepted from the Player page. */
  snapshot(
    tabId: number,
    documentId: string,
    connectionId: string,
    url: string,
  ): Promise<ScreenshotPayload | null> {
    return this.serial(async () => {
      const epoch = this.epoch;
      this.startingTab = tabId;
      try {
        const grant = await this.grant();
        if (
          !grant ||
          grant.binding.tabId !== tabId ||
          grant.binding.documentId !== documentId ||
          grant.binding.connectionId !== connectionId ||
          grant.url !== url
        ) {
          return null;
        }
        if (!(await this.current(grant, true)) || epoch !== this.epoch) {
          await this.close();
          return null;
        }
        const result = await this.send("snapshot", grant);
        if (
          epoch !== this.epoch ||
          !(await this.current(grant, true)) ||
          epoch !== this.epoch
        ) {
          await this.close();
          return null;
        }
        return validScreenshotPayload(result) ? result : null;
      } catch {
        await this.close().catch(() => undefined);
        return null;
      } finally {
        this.startingTab = undefined;
      }
    });
  }

  /** Stop on navigation, closed/replaced tabs, or permission revocation. */
  invalidate(tabId?: number): Promise<void> {
    if (tabId === undefined || this.startingTab === tabId) this.epoch += 1;
    return this.serial(async () => {
      const grant = await this.grant();
      if (tabId === undefined || grant?.binding.tabId === tabId) {
        await this.close();
      }
    });
  }
}
