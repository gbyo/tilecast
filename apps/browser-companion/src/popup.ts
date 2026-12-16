import { isPlayerUrl, originPattern } from "@tilecast/companion-protocol";
import { syncBridgeRegistration } from "./bridge-registration";
import { CAPTURE_CONTROL, type CaptureStatus } from "./capture";

/**
 * Action popup: the setup UX, as three steps. The user opens the Browser
 * Player, invokes the extension, and the popup offers to connect exactly
 * the visible player origin — never every site, never by default. On
 * approval the worker persists the origin grant, the bridge is registered
 * for /player/* on the granted origins only, and the popup runs the bridge
 * in the open tab, so the page connects without a reload. Capture then
 * starts without another click: opening this popup is the user invocation
 * Chrome requires before it gives out a tab stream ID.
 */

// ------------------------------------------------------------------ actions

async function grantedOrigins(): Promise<string[]> {
  const stored = await chrome.storage.local.get(["grantedOrigins"]);
  return (
    Array.isArray(stored["grantedOrigins"])
      ? (stored["grantedOrigins"] as unknown[])
      : []
  ).filter((entry): entry is string => typeof entry === "string");
}

async function activeTab(): Promise<{ id: number; url?: string } | undefined> {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    return tab?.id === undefined ? undefined : { id: tab.id, url: tab.url };
  } catch {
    return undefined;
  }
}

async function connect(
  url: string,
  tabId: number,
): Promise<"connected" | "declined" | "failed"> {
  const pattern = originPattern(url);
  if (!pattern) return "failed";
  const origin = new URL(url).origin;
  let granted: boolean;
  try {
    granted = await chrome.permissions.request({ origins: [pattern] });
  } catch {
    return "failed";
  }
  if (!granted) return "declined";
  const origins = await grantedOrigins();
  const next = origins.includes(origin) ? origins : [...origins, origin];
  try {
    await syncBridgeRegistration(chrome.scripting, next);
  } catch {
    // Restore the bridge for the origins that were already granted.
    try {
      await syncBridgeRegistration(chrome.scripting, origins);
    } catch {
      // Nothing more to restore from here.
    }
    await chrome.permissions.remove({ origins: [pattern] });
    return "failed";
  }
  if (next !== origins)
    await chrome.storage.local.set({ grantedOrigins: next });
  // The registration applies to documents that load from now on. The open
  // page already listens, so the bridge runs in it now. A page that does
  // not answer is offered a reload.
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"],
    });
  } catch {
    // The reload offer covers a tab the browser would not script.
  }
  return "connected";
}

async function captureControl(
  action: "status" | "revoke",
  tabId: number,
): Promise<CaptureStatus | null>;
async function captureControl(
  action: "grant",
  tabId: number,
  streamId: string,
): Promise<CaptureStatus | null>;
async function captureControl(
  action: "status" | "grant" | "revoke",
  tabId: number,
  streamId?: string,
): Promise<CaptureStatus | null> {
  try {
    return (await chrome.runtime.sendMessage({
      type: CAPTURE_CONTROL,
      action,
      tabId,
      ...(streamId === undefined ? {} : { streamId }),
    })) as CaptureStatus | null;
  } catch {
    return null;
  }
}

async function disconnect(origin: string, tabId: number): Promise<void> {
  // The page stops capturing when its capability disappears.
  await captureControl("revoke", tabId);
  const pattern = originPattern(origin);
  const stored = await chrome.storage.local.get(["connections"]);
  const remaining = (await grantedOrigins()).filter(
    (entry) => entry !== origin,
  );
  const connections = (
    Array.isArray(stored["connections"]) ? stored["connections"] : []
  ) as { origin?: string }[];
  await chrome.storage.local.set({
    grantedOrigins: remaining,
    connections: connections.filter((entry) => entry.origin !== origin),
  });
  try {
    // The other granted origins keep their bridge.
    await syncBridgeRegistration(chrome.scripting, remaining);
  } catch {
    // The worker grant is already gone, so a stale match stays inert.
  }
  if (pattern) {
    try {
      await chrome.permissions.remove({ origins: [pattern] });
    } catch {
      // Chrome keeps the prompt state; the worker grant is already gone.
    }
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls the worker until `done` holds or the time runs out. */
async function waitFor(
  tabId: number,
  done: (status: CaptureStatus | null) => boolean,
  timeoutMs: number,
): Promise<CaptureStatus | null> {
  const deadline = Date.now() + timeoutMs;
  let status = await captureControl("status", tabId);
  while (!done(status) && Date.now() < deadline) {
    await sleep(250);
    status = await captureControl("status", tabId);
  }
  return status;
}

// --------------------------------------------------------------------- view

type StepState = "pending" | "current" | "busy" | "done" | "problem";
type StepId = "open" | "connect" | "capture";

const STATE_LABEL: Record<StepState, string> = {
  pending: "Not started.",
  current: "Next step.",
  busy: "In progress.",
  done: "Done.",
  problem: "Needs attention.",
};

interface Action {
  label: string;
  run: () => Promise<void>;
}

function step(
  id: StepId,
  state: StepState,
  detail: string,
  action?: Action,
): void {
  const item = document.getElementById(`step-${id}`) as HTMLElement;
  item.dataset.state = state;
  if (state === "current" || state === "busy" || state === "problem") {
    item.setAttribute("aria-current", "step");
  } else {
    item.removeAttribute("aria-current");
  }
  (item.querySelector(".state") as HTMLElement).textContent =
    STATE_LABEL[state];
  (item.querySelector(".detail") as HTMLElement).textContent = detail;
  const button = item.querySelector("button") as HTMLButtonElement;
  if (!action) {
    button.hidden = true;
    button.onclick = null;
    return;
  }
  button.hidden = false;
  button.disabled = false;
  button.textContent = action.label;
  button.onclick = () => {
    button.disabled = true;
    void action.run();
  };
}

function showOrigin(origin: string | undefined): void {
  const line = document.getElementById("origin") as HTMLElement;
  line.hidden = origin === undefined;
  line.textContent = origin === undefined ? "" : new URL(origin).host;
}

function showFooter(onDisconnect: (() => Promise<void>) | undefined): void {
  const footer = document.getElementById("footer") as HTMLElement;
  footer.hidden = onDisconnect === undefined;
  const button = document.getElementById("disconnect") as HTMLButtonElement;
  button.disabled = false;
  button.onclick = onDisconnect
    ? () => {
        button.disabled = true;
        void onDisconnect();
      }
    : null;
}

const CAPTURE_PENDING = "Capture then starts by itself and stays on.";
const CAPTURE_ON =
  "On. Studio can show previews, snapshots, and Watch Live of this tab.";

const ENDED: Record<string, string> = {
  page_reloaded: "Capture stopped when the player page reloaded.",
  page_changed: "Capture stopped when the player page reloaded or navigated.",
  binding_replaced:
    "Capture stopped because this player was connected to another screen.",
  session_ended: "Capture stopped because the server ended this player.",
  disconnected: "Capture stopped because the player disconnected.",
  expired: "The player did not start capture in time.",
  track_ended: "The browser stopped the capture.",
  capture_failed: "The player could not open the capture.",
  companion_disconnected: "Capture stopped because the Companion disconnected.",
};

// --------------------------------------------------------------------- flow

interface PlayerTab {
  id: number;
  url: string;
  origin: string;
}

async function show(): Promise<void> {
  const tab = await activeTab();
  if (!tab?.url || !isPlayerUrl(tab.url)) {
    showOrigin(undefined);
    showFooter(undefined);
    step(
      "open",
      "current",
      "In this tab, go to your Tilecast address followed by /player, then open the Companion again.",
    );
    step(
      "connect",
      "pending",
      "Chrome asks once to let the Companion use that one address.",
    );
    step("capture", "pending", CAPTURE_PENDING);
    return;
  }
  const player: PlayerTab = {
    id: tab.id,
    url: tab.url,
    origin: new URL(tab.url).origin,
  };
  showOrigin(player.origin);
  step("open", "done", "Browser Player found in this tab.");
  if (!(await grantedOrigins()).includes(player.origin)) {
    offerConnect(player);
    return;
  }
  await afterConnect(player);
}

function offerConnect(player: PlayerTab, problem?: string): void {
  showFooter(undefined);
  step(
    "connect",
    problem ? "problem" : "current",
    problem ??
      `Chrome asks once to let the Companion use ${new URL(player.origin).host}. It gets no access to other sites.`,
    {
      label: problem ? "Try again" : "Connect",
      run: async () => {
        step("connect", "busy", "Waiting for Chrome's permission.");
        const outcome = await connect(player.url, player.id);
        if (outcome === "declined") {
          offerConnect(
            player,
            "Chrome's permission request was declined. The Companion needs it to reach this player.",
          );
        } else if (outcome === "failed") {
          offerConnect(player, "Connecting failed.");
        } else {
          await afterConnect(player);
        }
      },
    },
  );
  step("capture", "pending", CAPTURE_PENDING);
}

/** Waits for the page to answer the bridge, then turns capture on. */
async function afterConnect(player: PlayerTab): Promise<void> {
  showFooter(async () => {
    await disconnect(player.origin, player.id);
    offerConnect(player);
  });
  step("connect", "busy", "Connecting to the player page.");
  step("capture", "pending", CAPTURE_PENDING);
  const status = await waitFor(player.id, (next) => !!next?.connected, 6_000);
  if (status?.connected) {
    step("connect", "done", "Connected.");
    await ensureCapture(player, true);
    return;
  }
  step(
    "connect",
    "problem",
    "The player page did not answer. Reload it to finish connecting.",
    {
      label: "Reload player page",
      run: async () => {
        try {
          await chrome.tabs.reload(player.id);
        } catch {
          // The next status check reports the page as before.
        }
        step("connect", "busy", "Waiting for the player page to load.");
        const reloaded = await waitFor(
          player.id,
          (next) => !!next?.connected,
          20_000,
        );
        if (reloaded?.connected) {
          step("connect", "done", "Connected.");
          await ensureCapture(player, true);
        } else {
          await afterConnect(player);
        }
      },
    },
  );
}

/**
 * Capture is always on. The worker starts it when the page connects, if
 * Chrome lets it; otherwise the popup asks Chrome, here, for this tab only,
 * as both the captured tab and the consumer.
 */
async function ensureCapture(
  player: PlayerTab,
  automatic: boolean,
): Promise<void> {
  step("capture", "busy", "Starting capture.");
  let status = await waitFor(
    player.id,
    (next) => next?.stage !== "granted",
    5_000,
  );
  if (status?.stage === "off" && status.connected) {
    let streamId: string | undefined;
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({
        targetTabId: player.id,
        consumerTabId: player.id,
      });
    } catch {
      streamId = undefined;
    }
    if (streamId === undefined) {
      retryCapture(
        player,
        "Chrome refused to capture this tab. Select the Companion in the toolbar while this tab is in front.",
      );
      return;
    }
    await captureControl("grant", player.id, streamId);
    status = await waitFor(
      player.id,
      (next) => next?.stage !== "granted",
      5_000,
    );
  }
  if (status?.stage === "capturing") {
    step("capture", "done", CAPTURE_ON);
    return;
  }
  if (!status?.connected) {
    await afterConnect(player);
    return;
  }
  if (status.stage === "granted") {
    retryCapture(player, "The player has not started capture yet.");
    return;
  }
  // The worker retries a failed capture itself; one more pass covers it.
  if (automatic) {
    await ensureCapture(player, false);
    return;
  }
  retryCapture(
    player,
    (status.ended && ENDED[status.ended]) || "Capture did not start.",
  );
}

function retryCapture(player: PlayerTab, problem: string): void {
  step("capture", "problem", problem, {
    label: "Try again",
    run: () => ensureCapture(player, false),
  });
}

/** Studio's semantic tokens switch on the `dark` class. */
function followColorScheme(): void {
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () =>
    document.documentElement.classList.toggle("dark", query.matches);
  apply();
  query.addEventListener("change", apply);
}

followColorScheme();
document.addEventListener("DOMContentLoaded", () => {
  void show();
});
