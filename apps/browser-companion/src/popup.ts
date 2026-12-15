import { isPlayerUrl, originPattern } from "@tilecast/companion-protocol";
import { syncBridgeRegistration } from "./bridge-registration";
import { CAPTURE_CONTROL, type CaptureStatus } from "./capture";

/**
 * Action popup: the setup UX. The user opens the Browser Player, invokes
 * the extension, and the popup offers to connect exactly the visible
 * player origin — never every site, never by default. On approval the
 * worker persists the origin grant and registers the isolated bridge
 * for /player/* on the granted origins only.
 */

async function grantedOrigins(): Promise<string[]> {
  const stored = await chrome.storage.local.get(["grantedOrigins"]);
  return (
    Array.isArray(stored["grantedOrigins"])
      ? (stored["grantedOrigins"] as unknown[])
      : []
  ).filter((entry): entry is string => typeof entry === "string");
}

async function currentPlayerTab(): Promise<
  { id: number; url: string } | undefined
> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (tab?.id === undefined || tab.url === undefined) return undefined;
  if (!isPlayerUrl(tab.url)) return undefined;
  return { id: tab.id, url: tab.url };
}

async function isConnected(origin: string): Promise<boolean> {
  return (await grantedOrigins()).includes(origin);
}

async function connect(
  url: string,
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

const ENDED: Record<string, string> = {
  page_reloaded: "Capture stopped because the player page reloaded.",
  page_changed:
    "Capture stopped because the player page reloaded or navigated.",
  binding_replaced:
    "Capture stopped because this player was connected to another screen.",
  session_ended: "Capture stopped because the server ended this player.",
  turned_off: "Capture was turned off.",
  disconnected: "Capture stopped because the player disconnected.",
  expired: "The player did not start capture in time. Try again.",
  track_ended: "The browser stopped the capture.",
  capture_failed: "The player could not open the capture. Try again.",
  companion_disconnected: "Capture stopped because the Companion disconnected.",
};

/**
 * The capture section. Opening this popup is the user invocation Chrome
 * requires before it gives out a tab stream ID, so the ID is requested
 * here, for this tab only, as both the captured tab and the consumer.
 */
async function renderCapture(tabId: number): Promise<void> {
  const section = document.getElementById("capture") as HTMLElement;
  const text = document.getElementById("capture-status") as HTMLElement;
  const button = document.getElementById("capture-action") as HTMLButtonElement;
  const status = await captureControl("status", tabId);
  section.hidden = false;
  if (!status || !status.connected) {
    text.textContent =
      "Reload the player page so it can connect, then open this popup again.";
    button.hidden = true;
    return;
  }
  if (status.stage === "off") {
    text.textContent = status.ended
      ? `${ENDED[status.ended] ?? "Capture stopped."} Capture is off.`
      : "Capture is off.";
    button.hidden = false;
    button.textContent = "Turn on capture";
    button.onclick = async () => {
      button.disabled = true;
      let streamId: string;
      try {
        streamId = await chrome.tabCapture.getMediaStreamId({
          targetTabId: tabId,
          consumerTabId: tabId,
        });
      } catch {
        text.textContent = "The browser refused to capture this tab.";
        button.disabled = false;
        return;
      }
      await captureControl("grant", tabId, streamId);
      button.disabled = false;
      await waitForCapture(tabId);
    };
    return;
  }
  text.textContent =
    status.stage === "capturing"
      ? "Capture is on for this player tab."
      : "Starting capture.";
  button.hidden = false;
  button.textContent = "Turn off capture";
  button.onclick = async () => {
    await captureControl("revoke", tabId);
    await renderCapture(tabId);
  };
}

/** The page claims the grant within seconds; show the result. */
async function waitForCapture(tabId: number): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const status = await captureControl("status", tabId);
    if (status?.stage !== "granted") break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await renderCapture(tabId);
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

function render(status: string, action: string | null): void {
  document.getElementById("status")!.textContent = status;
  const button = document.getElementById("action") as HTMLButtonElement;
  if (action === null) {
    button.hidden = true;
    return;
  }
  button.hidden = false;
  button.textContent = action;
}

document.addEventListener("DOMContentLoaded", () => {
  void (async () => {
    const tab = await currentPlayerTab();
    if (!tab) {
      render(
        "Open a Tilecast Browser Player page, then open this popup again.",
        null,
      );
      return;
    }
    const origin = new URL(tab.url).origin;
    if (await isConnected(origin)) {
      render(`Connected to ${origin}.`, "Disconnect");
      await renderCapture(tab.id);
      (document.getElementById("action") as HTMLButtonElement).onclick =
        async () => {
          await disconnect(origin, tab.id);
          render(`Disconnected from ${origin}.`, null);
          (document.getElementById("capture") as HTMLElement).hidden = true;
        };
      return;
    }
    render(`This player runs at ${origin}.`, "Connect this player");
    (document.getElementById("action") as HTMLButtonElement).onclick =
      async () => {
        const outcome = await connect(tab.url);
        if (outcome === "connected") {
          render(
            `Connected to ${origin}. Reload the player page to finish.`,
            "Disconnect",
          );
          (document.getElementById("action") as HTMLButtonElement).onclick =
            async () => {
              await disconnect(origin, tab.id);
              render(`Disconnected from ${origin}.`, null);
            };
        } else if (outcome === "declined") {
          render("The browser permission request was declined.", "Try again");
        } else {
          render("Connecting failed. Try again.", "Try again");
        }
      };
  })();
});
