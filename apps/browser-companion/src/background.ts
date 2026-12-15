import {
  COMPANION_PROTOCOL,
  COMPANION_SOURCE,
  MAX_INPUT_BYTES,
  isPlayerUrl,
  parseCompanionMessage,
  parseScreenshotMessage,
  type CompanionCapabilities,
} from "@tilecast/companion-protocol";
import { shippedProviders, type CompanionProvider } from "./providers";
import { CaptureController, popupRequest } from "./capture-control";

/**
 * MV3 service worker. Ephemeral by design: connection and origin
 * configuration persist in extension storage, listeners register
 * synchronously at module load, and every wake rebuilds its state from
 * storage before answering. The worker revalidates everything the
 * content bridge relays: granted origin, /player/* path, live
 * connection, message shape, operation membership, and payload bounds.
 * There is deliberately no generic chrome.*, tabs, fetch, or script
 * RPC here — only describe and capability-scoped invoke.
 */

const STORE_ORIGINS = "grantedOrigins";
const STORE_CONNECTIONS = "connections";

interface StoredConnection {
  connectionId: string;
  origin: string;
  tabId: number;
  connectedAt: number;
  documentId?: string;
  url?: string;
}

export interface WorkerState {
  origins: string[];
  connections: StoredConnection[];
  providers: CompanionProvider[];
}

export async function loadState(): Promise<WorkerState> {
  const stored = await chrome.storage.local.get([
    STORE_ORIGINS,
    STORE_CONNECTIONS,
  ]);
  const origins = Array.isArray(stored[STORE_ORIGINS])
    ? (stored[STORE_ORIGINS] as unknown[]).filter(
        (entry): entry is string => typeof entry === "string",
      )
    : [];
  const connections = Array.isArray(stored[STORE_CONNECTIONS])
    ? (stored[STORE_CONNECTIONS] as StoredConnection[]).filter(
        (entry) =>
          typeof entry?.connectionId === "string" &&
          typeof entry?.origin === "string" &&
          typeof entry?.tabId === "number",
      )
    : [];
  return { origins, connections, providers: shippedProviders() };
}

async function saveConnections(connections: StoredConnection[]): Promise<void> {
  await chrome.storage.local.set({ [STORE_CONNECTIONS]: connections });
}

/** Grants one exact origin after the user approves the Chrome prompt. */
export async function grantOrigin(origin: string): Promise<string[]> {
  const state = await loadState();
  if (!state.origins.includes(origin)) {
    state.origins.push(origin);
    await chrome.storage.local.set({ [STORE_ORIGINS]: state.origins });
  }
  return state.origins;
}

export async function revokeOrigin(origin: string): Promise<void> {
  const state = await loadState();
  await chrome.storage.local.set({
    [STORE_ORIGINS]: state.origins.filter((entry) => entry !== origin),
    [STORE_CONNECTIONS]: state.connections.filter(
      (entry) => entry.origin !== origin,
    ),
  });
}

function providerCapabilities(
  providers: CompanionProvider[],
): CompanionCapabilities {
  const merged: CompanionCapabilities = {};
  for (const provider of providers) {
    let reported: CompanionCapabilities;
    try {
      reported = provider.describe();
    } catch {
      continue;
    }
    if (!reported || typeof reported !== "object") continue;
    for (const [id, report] of Object.entries(reported)) {
      if (merged[id] !== undefined) continue;
      if (
        typeof report?.version !== "number" ||
        !Number.isInteger(report.version) ||
        typeof report?.provider !== "string"
      ) {
        continue;
      }
      merged[id] = { version: report.version, provider: report.provider };
    }
  }
  return merged;
}

export interface BridgeRequest {
  connectionId: string;
  message: unknown;
}

export interface BridgeAnswer {
  message: unknown;
}

/**
 * Handles one content-bridge relay. Pure over the loaded state except
 * for connection persistence and provider invocation. Answers undefined
 * for anything that fails validation; the bridge stays silent rather
 * than leaking worker internals to the page.
 */
export async function handleBridgeMessage(
  state: WorkerState,
  senderUrl: string | undefined,
  senderTabId: number | undefined,
  request: BridgeRequest,
  senderDocumentId?: string,
): Promise<BridgeAnswer | undefined> {
  if (
    senderTabId === undefined ||
    senderUrl === undefined ||
    !isPlayerUrl(senderUrl)
  ) {
    return undefined;
  }
  const origin = new URL(senderUrl).origin;
  if (!state.origins.includes(origin)) return undefined;
  const parsed = parseCompanionMessage(request.message);
  if (!parsed || parsed.connectionId !== request.connectionId) {
    return undefined;
  }
  const live = state.connections.find(
    (entry) =>
      entry.connectionId === request.connectionId && entry.origin === origin,
  );
  if (parsed.kind === "companion-handshake") {
    if (parsed.player !== "tilecast-browser-player") return undefined;
    // A different tab must not take over an existing connection ID.
    if (
      state.connections.some(
        (entry) =>
          entry.connectionId === request.connectionId &&
          (entry.tabId !== senderTabId ||
            entry.origin !== origin ||
            entry.documentId !== senderDocumentId),
      )
    ) {
      return undefined;
    }
    // A new document in this tab replaces its previous connection.
    const connections = state.connections.filter(
      (entry) => entry.tabId !== senderTabId,
    );
    connections.push({
      connectionId: request.connectionId,
      origin,
      tabId: senderTabId,
      connectedAt: Date.now(),
      documentId: senderDocumentId,
      url: senderUrl,
    });
    await saveConnections(connections);
    state.connections = connections;
    return {
      message: {
        source: COMPANION_SOURCE,
        kind: "companion-described",
        protocol: COMPANION_PROTOCOL,
        connectionId: request.connectionId,
        id: "handshake",
        capabilities: providerCapabilities(state.providers),
      },
    };
  }
  if (!live) return undefined;
  if (
    senderTabId !== live.tabId ||
    live.documentId !== senderDocumentId
  ) {
    return undefined;
  }
  switch (parsed.kind) {
    case "companion-describe":
      return {
        message: {
          source: COMPANION_SOURCE,
          kind: "companion-described",
          protocol: COMPANION_PROTOCOL,
          connectionId: request.connectionId,
          id: parsed.id,
          capabilities: providerCapabilities(state.providers),
        },
      };
    case "companion-invoke": {
      if (JSON.stringify(parsed.input).length > MAX_INPUT_BYTES) {
        return undefined;
      }
      const described = providerCapabilities(state.providers);
      // The operation names its capability: only a described capability
      // is invokable. The merged set gates membership; the owning
      // provider runs it.
      const owner = state.providers.find((provider) => {
        try {
          return provider.describe()[parsed.operation] !== undefined;
        } catch {
          return false;
        }
      });
      if (!owner || described[parsed.operation] === undefined) return undefined;
      try {
        const result = await owner.invoke(parsed.operation, parsed.input);
        if (
          !result ||
          typeof result.success !== "boolean" ||
          typeof result.code !== "string"
        ) {
          return undefined;
        }
        return {
          message: {
            source: COMPANION_SOURCE,
            kind: "companion-result",
            protocol: COMPANION_PROTOCOL,
            connectionId: request.connectionId,
            id: parsed.id,
            result: {
              success: result.success,
              code: result.code.slice(0, 80),
              ...(typeof result.message === "string" && result.message !== ""
                ? { message: result.message.slice(0, 240) }
                : {}),
            },
          },
        };
      } catch {
        return {
          message: {
            source: COMPANION_SOURCE,
            kind: "companion-result",
            protocol: COMPANION_PROTOCOL,
            connectionId: request.connectionId,
            id: parsed.id,
            result: {
              success: false,
              code: "provider_failed",
              message: "The provider failed.",
            },
          },
        };
      }
    }
    case "companion-bye": {
      const connections = state.connections.filter(
        (entry) => entry.connectionId !== request.connectionId,
      );
      await saveConnections(connections);
      state.connections = connections;
      return undefined;
    }
    default:
      return undefined;
  }
}

const capture = new CaptureController(loadState);
const invalidate = (tabId?: number) => {
  void capture.invalidate(tabId).catch(() => undefined);
};

// Capture can survive top-level navigation in Chromium. Explicitly terminate
// the source for any navigation, closed or replaced tab, or removed grant.
chrome.tabs.onUpdated.addListener((tabId, changes) => {
  if (changes.status === "loading" || changes.url !== undefined) {
    invalidate(tabId);
  }
});
chrome.tabs.onRemoved.addListener((tabId) => invalidate(tabId));
chrome.tabs.onReplaced.addListener((_added, removed) => invalidate(removed));
chrome.permissions.onRemoved.addListener(() => invalidate());
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[STORE_ORIGINS]) {
    const { oldValue, newValue } = changes[STORE_ORIGINS]!;
    if (
      Array.isArray(oldValue) &&
      oldValue.some((origin) => !Array.isArray(newValue) || !newValue.includes(origin))
    ) {
      invalidate();
    }
  }
});

// Synchronous listener registration: the worker may wake for a message
// with no other module state alive.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const request = popupRequest(message);
  if (request) {
    if (
      sender.id !== chrome.runtime.id ||
      sender.tab !== undefined ||
      sender.url !== chrome.runtime.getURL("popup.html")
    ) {
      return;
    }
    void capture.popup(request).then(sendResponse);
    return true;
  }
  // The page bridge is registered in the top frame only. Do not accept
  // requests relayed by extension pages or a nested frame.
  if (
    sender.frameId !== 0 ||
    sender.tab?.id === undefined ||
    !sender.documentId
  ) {
    return;
  }
  const relay = message as BridgeRequest | null;
  const screenshot = parseScreenshotMessage(relay?.message);
  if (screenshot) {
    if (
      screenshot.kind !== "request" ||
      relay?.connectionId !== screenshot.connectionId ||
      !sender.url ||
      sender.id !== chrome.runtime.id
    ) return;
    void capture.snapshot(
      sender.tab.id,
      sender.documentId,
      screenshot.connectionId,
      sender.url,
    ).then((image) => sendResponse({
      message: { ...screenshot, kind: "result", screenshot: image },
    }));
    return true;
  }
  void (async () => {
    const state = await loadState();
    const answer = await handleBridgeMessage(
      state,
      sender.url,
      sender.tab?.id,
      message as BridgeRequest,
      sender.documentId,
    );
    // Capture is report-only: it does not become a generic package operation.
    const described = parseCompanionMessage(answer?.message);
    if (
      described?.kind === "companion-described" &&
      sender.url &&
      sender.tab?.id !== undefined &&
      sender.documentId &&
      await capture.readyFor(
        sender.tab.id,
        sender.documentId,
        described.connectionId,
        sender.url,
      )
    ) {
      described.capabilities["capture.screenshot"] = {
        version: 1,
        provider: "browser_companion",
      };
    }
    sendResponse(answer ?? null);
  })();
  return true;
});
