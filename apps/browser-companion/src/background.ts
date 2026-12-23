import {
  COMPANION_PROTOCOL,
  COMPANION_SOURCE,
  MAX_INPUT_BYTES,
  isPlayerUrl,
  parseCompanionMessage,
  type CompanionCapabilities,
  type CompanionResult,
} from "@tilecast/companion-protocol";
import {
  CAPTURE_CONTROL,
  CAPTURE_CAPABILITY,
  CLAIM_WINDOW_MS,
  MAX_CAPTURE_ATTEMPTS,
  RETRY_REASONS,
  parseRecords,
  type CaptureGrant,
  type CaptureStatus,
  STORE_ENDED,
  STORE_GRANTS,
  validStreamId,
  withGrant,
  withoutGrant,
  type CaptureRecords,
} from "./capture";
import {
  shippedProviders,
  type CompanionProvider,
  type ProviderContext,
} from "./providers";

/**
 * MV3 service worker. Ephemeral by design: connection and origin
 * configuration persist in extension storage, listeners register
 * synchronously at module load, and every wake rebuilds its state from
 * storage before answering. The worker revalidates everything the
 * content bridge relays: granted origin, /player/* path, live
 * connection, message shape, operation membership, and payload bounds.
 * There is deliberately no generic chrome.*, tabs, fetch, or script
 * RPC here — only describe and capability-scoped invoke, plus the
 * popup's capture controls, which only the extension's own popup can
 * send.
 */

/**
 * Asks Chrome for a stream ID that captures the tab, with the tab as the
 * consumer. Chrome refuses until the user has invoked the extension there.
 */
export type StreamFor = (tabId: number) => Promise<string>;

const STORE_ORIGINS = "grantedOrigins";
const STORE_CONNECTIONS = "connections";

interface StoredConnection {
  connectionId: string;
  origin: string;
  tabId: number;
  connectedAt: number;
}

export interface WorkerState {
  origins: string[];
  connections: StoredConnection[];
  providers: CompanionProvider[];
  capture: CaptureRecords;
}

async function saveCapture(records: CaptureRecords): Promise<void> {
  await chrome.storage.session.set({
    [STORE_GRANTS]: records.grants,
    [STORE_ENDED]: records.ended,
  });
}

export async function loadState(): Promise<WorkerState> {
  const stored = await chrome.storage.local.get([
    STORE_ORIGINS,
    STORE_CONNECTIONS,
  ]);
  const capture = parseRecords(
    await chrome.storage.session.get([STORE_GRANTS, STORE_ENDED]),
  );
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
  const state: WorkerState = {
    origins,
    connections,
    providers: [],
    capture,
  };
  state.providers = shippedProviders(capture, async (records) => {
    state.capture = records;
    await saveCapture(records);
  });
  return state;
}

// Serialize service-worker events before loading their storage snapshots.
// A failed event must not prevent subsequent events from running.
let stateTail: Promise<void> = Promise.resolve();

export function withWorkerState<T>(
  operation: (state: WorkerState) => Promise<T>,
): Promise<T> {
  const result = stateTail.then(async () => operation(await loadState()));
  stateTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function saveConnections(connections: StoredConnection[]): Promise<void> {
  await chrome.storage.local.set({ [STORE_CONNECTIONS]: connections });
}

function rebuildProviders(state: WorkerState): void {
  state.providers = shippedProviders(state.capture, async (records) => {
    state.capture = records;
    await saveCapture(records);
  });
}

/**
 * Grants capture to a connection without the user. Answers false when
 * Chrome refuses the stream ID, which leaves capture off until the popup
 * opens on the tab.
 */
async function startCapture(
  state: WorkerState,
  connection: StoredConnection,
  streamFor: StreamFor,
  attempt: number,
): Promise<boolean> {
  let streamId: string;
  try {
    streamId = await streamFor(connection.tabId);
  } catch {
    return false;
  }
  if (!validStreamId(streamId)) return false;
  // Read persisted records after the asynchronous Chrome request.
  state.capture = parseRecords(
    await chrome.storage.session.get([STORE_GRANTS, STORE_ENDED]),
  );
  state.capture = withGrant(state.capture, {
    tabId: connection.tabId,
    connectionId: connection.connectionId,
    stage: "granted",
    streamId,
    issuedAt: Date.now(),
    attempt,
  });
  await saveCapture(state.capture);
  rebuildProviders(state);
  return true;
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
  context: ProviderContext,
): CompanionCapabilities {
  const merged: CompanionCapabilities = {};
  for (const provider of providers) {
    let reported: CompanionCapabilities;
    try {
      reported = provider.describe(context);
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

function described(
  connectionId: string,
  id: string,
  capabilities: CompanionCapabilities,
) {
  return {
    source: COMPANION_SOURCE,
    kind: "companion-described",
    protocol: COMPANION_PROTOCOL,
    connectionId,
    id,
    capabilities,
  };
}

/** Bounded copy of provider result data; anything malformed is dropped. */
function boundedData(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] =>
      /^[a-z][A-Za-z0-9]{0,31}$/.test(entry[0]) &&
      typeof entry[1] === "string" &&
      entry[1].length <= 512,
  );
  return entries.length > 0 && entries.length <= 8
    ? Object.fromEntries(entries)
    : undefined;
}

/**
 * Handles one content-bridge relay. Pure over the loaded state except
 * for connection persistence, provider invocation, and, with `streamFor`,
 * starting capture. Answers undefined for anything that fails validation;
 * the bridge stays silent rather than leaking worker internals to the page.
 */
export async function handleBridgeMessage(
  state: WorkerState,
  senderUrl: string | undefined,
  senderTabId: number | undefined,
  request: BridgeRequest,
  streamFor?: StreamFor,
  push?: CapabilityPush,
): Promise<BridgeAnswer | undefined> {
  if (senderUrl === undefined || !isPlayerUrl(senderUrl)) return undefined;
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
    if (senderTabId === undefined) return undefined;
    // A new document in the tab is a new connection. The grant belonged to
    // the old document; the new one gets its own stream ID below.
    const connections = state.connections.filter(
      (entry) =>
        entry.connectionId !== request.connectionId &&
        entry.tabId !== senderTabId,
    );
    const connection: StoredConnection = {
      connectionId: request.connectionId,
      origin,
      tabId: senderTabId,
      connectedAt: Date.now(),
    };
    connections.push(connection);
    if (
      state.capture.grants.some(
        (grant) =>
          grant.tabId === senderTabId &&
          grant.connectionId !== request.connectionId,
      )
    ) {
      state.capture = withoutGrant(
        state.capture,
        (grant) => grant.tabId === senderTabId,
        "page_reloaded",
        Date.now(),
      );
      await saveCapture(state.capture);
      rebuildProviders(state);
    }
    // Request capture automatically. A successful handshake carries capture.tab.
    // The grant is stored before the connection, so the popup never sees
    // this connection without the grant the worker is about to make.
    if (streamFor) await startCapture(state, connection, streamFor, 1);
    await saveConnections(connections);
    state.connections = connections;
    return {
      message: described(
        request.connectionId,
        "handshake",
        providerCapabilities(state.providers, {
          connectionId: request.connectionId,
          tabId: senderTabId,
          origin,
        }),
      ),
    };
  }
  if (!live) return undefined;
  if (senderTabId !== undefined && senderTabId !== live.tabId) return undefined;
  const context: ProviderContext = {
    connectionId: live.connectionId,
    tabId: live.tabId,
    origin,
  };
  switch (parsed.kind) {
    case "companion-describe":
      return {
        message: described(
          request.connectionId,
          parsed.id,
          providerCapabilities(state.providers, context),
        ),
      };
    case "companion-invoke": {
      if (JSON.stringify(parsed.input).length > MAX_INPUT_BYTES) {
        return undefined;
      }
      const capabilities = providerCapabilities(state.providers, context);
      // The operation names its capability: only a described capability
      // is invokable. The merged set gates membership; the owning
      // provider runs it.
      const owner = state.providers.find((provider) => {
        try {
          return provider.describe(context)[parsed.operation] !== undefined;
        } catch {
          return false;
        }
      });
      if (!owner || capabilities[parsed.operation] === undefined) {
        return undefined;
      }
      const before = state.capture.grants.find(
        (grant) => grant.connectionId === live.connectionId,
      );
      try {
        let result = await owner.invoke(
          parsed.operation,
          parsed.input,
          context,
        );
        const replacement = await retryCapture(
          state,
          live,
          parsed,
          result,
          before,
          streamFor,
          push,
        );
        if (replacement) result = replacement;
        if (
          !result ||
          typeof result.success !== "boolean" ||
          typeof result.code !== "string"
        ) {
          return undefined;
        }
        const data = boundedData(result.data);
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
              ...(data ? { data } : {}),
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
      state.capture = withoutGrant(
        state.capture,
        (grant) => grant.connectionId === request.connectionId,
        "disconnected",
        Date.now(),
      );
      await saveCapture(state.capture);
      return undefined;
    }
    default:
      return undefined;
  }
}

/**
 * A capture that failed in the page gets a new stream ID, a bounded number
 * of times per connection. Ends the page or the Server decided, such as a
 * replaced binding, wait for the popup.
 */
async function retryCapture(
  state: WorkerState,
  live: StoredConnection,
  parsed: { operation: string; input: Record<string, unknown> },
  result: CompanionResult | undefined,
  before: CaptureGrant | undefined,
  streamFor: StreamFor | undefined,
  push: CapabilityPush | undefined,
): Promise<CompanionResult | undefined> {
  if (!streamFor || !before || parsed.operation !== CAPTURE_CAPABILITY) return;
  const failed =
    (parsed.input.action === "ended" &&
      typeof parsed.input.reason === "string" &&
      RETRY_REASONS.has(parsed.input.reason)) ||
    (parsed.input.action === "claim" &&
      result?.code === "capture_grant_expired");
  if (!failed) return;
  const attempt = (before.attempt ?? 1) + 1;
  if (attempt > MAX_CAPTURE_ATTEMPTS) return;
  if (state.capture.grants.some((grant) => grant.tabId === live.tabId)) return;
  if (!(await startCapture(state, live, streamFor, attempt))) return;
  // Return the replacement stream through the still-pending claim instead
  // of pushing a capability the starting page would ignore and revoke.
  if (parsed.input.action === "claim") {
    const context = {
      connectionId: live.connectionId,
      tabId: live.tabId,
      origin: live.origin,
    };
    const owner = state.providers.find(
      (provider) => provider.describe(context)[CAPTURE_CAPABILITY],
    );
    return owner?.invoke(CAPTURE_CAPABILITY, { action: "claim" }, context);
  }
  if (push) await pushCapabilities(state, live, push);
}

// ------------------------------------------------------------ capture control

type CaptureControl =
  | { type: typeof CAPTURE_CONTROL; action: "status"; tabId: number }
  | {
      type: typeof CAPTURE_CONTROL;
      action: "grant";
      tabId: number;
      streamId: string;
    }
  | { type: typeof CAPTURE_CONTROL; action: "revoke"; tabId: number };

function parseCaptureControl(value: unknown): CaptureControl | undefined {
  const message = value as Record<string, unknown> | null;
  if (!message || message.type !== CAPTURE_CONTROL) return undefined;
  if (!Number.isInteger(message.tabId)) return undefined;
  if (message.action === "status" || message.action === "revoke") {
    return message as CaptureControl;
  }
  if (message.action === "grant" && validStreamId(message.streamId)) {
    return message as CaptureControl;
  }
  return undefined;
}

/** Only the extension's own popup page may send capture controls. */
export function fromPopup(
  sender: chrome.runtime.MessageSender,
  extensionId: string,
  popupUrl: string,
): boolean {
  return (
    sender.id === extensionId &&
    sender.tab === undefined &&
    sender.url === popupUrl
  );
}

function liveConnection(
  state: WorkerState,
  tabId: number,
): StoredConnection | undefined {
  return state.connections
    .filter(
      (entry) => entry.tabId === tabId && state.origins.includes(entry.origin),
    )
    .sort((a, b) => b.connectedAt - a.connectedAt)[0];
}

function captureStatus(state: WorkerState, tabId: number): CaptureStatus {
  const live = liveConnection(state, tabId);
  const grant = state.capture.grants.find(
    (entry) =>
      entry.tabId === tabId && entry.connectionId === live?.connectionId,
  );
  const ended = state.capture.ended.find((entry) => entry.tabId === tabId);
  return {
    connected: live !== undefined,
    stage: grant?.stage ?? "off",
    ...(grant === undefined && ended ? { ended: ended.reason } : {}),
  };
}

/** Tells the Player tab its capability set changed. */
export type CapabilityPush = (
  tabId: number,
  connectionId: string,
  message: unknown,
) => Promise<void>;

async function pushCapabilities(
  state: WorkerState,
  connection: StoredConnection,
  push: CapabilityPush,
): Promise<void> {
  try {
    await push(
      connection.tabId,
      connection.connectionId,
      described(
        connection.connectionId,
        "push",
        providerCapabilities(state.providers, {
          connectionId: connection.connectionId,
          tabId: connection.tabId,
          origin: connection.origin,
        }),
      ),
    );
  } catch {
    // The page is gone or not listening; its next describe answers.
  }
}

/**
 * Handles one popup capture control. A grant needs a live connection for
 * the tab: the stream ID is useless to any other document, and recording
 * it against the wrong connection would let a later page claim it.
 */
export async function handleCaptureControl(
  state: WorkerState,
  value: unknown,
  push: CapabilityPush,
  now: number = Date.now(),
): Promise<CaptureStatus | undefined> {
  const control = parseCaptureControl(value);
  if (!control) return undefined;
  const live = liveConnection(state, control.tabId);
  if (control.action === "grant") {
    if (!live) return captureStatus(state, control.tabId);
    // A capture that runs, or a grant the page can still claim, stays. A
    // replacement would send the page a stream it never opens.
    const current = state.capture.grants.find(
      (grant) =>
        grant.tabId === control.tabId &&
        grant.connectionId === live.connectionId,
    );
    if (
      current &&
      (current.stage === "capturing" ||
        now - current.issuedAt <= CLAIM_WINDOW_MS)
    ) {
      return captureStatus(state, control.tabId);
    }
    state.capture = withGrant(state.capture, {
      tabId: control.tabId,
      connectionId: live.connectionId,
      stage: "granted",
      streamId: control.streamId,
      issuedAt: now,
    });
  } else if (control.action === "revoke") {
    // Only Disconnect turns capture off.
    state.capture = withoutGrant(
      state.capture,
      (grant) => grant.tabId === control.tabId,
      "disconnected",
      now,
    );
  } else {
    return captureStatus(state, control.tabId);
  }
  await saveCapture(state.capture);
  rebuildProviders(state);
  if (live) await pushCapabilities(state, live, push);
  return captureStatus(state, control.tabId);
}

/** A closed tab takes its connection and any capture grant with it. */
export async function forgetTab(tabId: number): Promise<void> {
  await withWorkerState(async (state) => {
    await saveConnections(
      state.connections.filter((entry) => entry.tabId !== tabId),
    );
    await saveCapture(
      withoutGrant(
        state.capture,
        (grant) => grant.tabId === tabId,
        undefined,
        0,
      ),
    );
  });
}

/**
 * A document that starts loading in the tab ends its capture grant. Chrome
 * can keep a tab capture across navigations, so the grant must not wait for
 * the next document's handshake, which a page without the Player never
 * sends. Without the `tabs` permission the event carries no URL, so a
 * reload and a navigation look the same.
 */
export async function forgetGrantOnNavigation(
  tabId: number,
  now: number = Date.now(),
): Promise<void> {
  await withWorkerState(async (state) => {
    if (!state.capture.grants.some((grant) => grant.tabId === tabId)) return;
    await saveCapture(
      withoutGrant(
        state.capture,
        (grant) => grant.tabId === tabId,
        "page_changed",
        now,
      ),
    );
  });
}

const sendToTab: CapabilityPush = async (tabId, connectionId, message) => {
  await chrome.tabs.sendMessage(tabId, { connectionId, message });
};

const tabStream: StreamFor = (tabId) =>
  chrome.tabCapture.getMediaStreamId({
    targetTabId: tabId,
    consumerTabId: tabId,
  });

// Synchronous listener registration: the worker may wake for a message
// with no other module state alive.
chrome.tabs.onRemoved.addListener((tabId) => {
  void forgetTab(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") void forgetGrantOnNavigation(tabId);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  void withWorkerState(async (state) => {
    if (
      fromPopup(sender, chrome.runtime.id, chrome.runtime.getURL("popup.html"))
    ) {
      sendResponse(
        (await handleCaptureControl(state, message, sendToTab)) ?? null,
      );
      return;
    }
    const answer = await handleBridgeMessage(
      state,
      sender.url,
      sender.tab?.id,
      message as BridgeRequest,
      tabStream,
      sendToTab,
    );
    sendResponse(answer ?? null);
  }).catch(() => sendResponse(null));
  return true;
});
