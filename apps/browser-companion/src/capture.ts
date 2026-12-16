import type {
  CompanionCapabilities,
  CompanionResult,
} from "@tilecast/companion-protocol";
import type { CompanionProvider, ProviderContext } from "./providers";

/**
 * Tab capture for the connected Browser Player tab.
 *
 * Chrome lets an extension capture a tab only after the user invokes the
 * extension on that tab. The popup asks Chrome for a stream ID bound to the
 * Player tab as both the captured tab and the consumer. The worker records
 * the ID as a grant for that tab's live connection. The page then claims
 * the ID once and opens the stream itself, so frames never cross the
 * Companion protocol, and only a document in that tab can use the ID.
 *
 * Capture starts automatically when Chrome permits it. The worker asks Chrome
 * for a new stream ID when the Player page connects, which covers a reload,
 * and when a capture fails, a bounded number of times. Chrome refuses that
 * request until the user has invoked the extension on the tab, and forgets
 * the invocation when the tab leaves the origin, closes, or the browser
 * restarts. Opening the popup then starts capture again.
 *
 * Grants live in session storage: they survive worker suspension, but not
 * a browser restart, and a page reload gets a new connection that no grant
 * matches.
 */

export const CAPTURE_CAPABILITY = "capture.tab";
export const CAPTURE_PROVIDER = "tab_capture";

/** Chrome refuses a stream ID within seconds; an older grant is dropped. */
export const CLAIM_WINDOW_MS = 10_000;

/** Grants one connection may get without the user, the first included. */
export const MAX_CAPTURE_ATTEMPTS = 3;

/** Page-reported ends after which the worker asks Chrome again. */
export const RETRY_REASONS: ReadonlySet<string> = new Set([
  "expired",
  "track_ended",
  "capture_failed",
]);

const STREAM_ID = /^[A-Za-z0-9+/=]{8,128}$/;
const END_REASON = /^[a-z][a-z0-9_]{0,47}$/;

export type CaptureStage = "granted" | "capturing";

export interface CaptureGrant {
  tabId: number;
  connectionId: string;
  stage: CaptureStage;
  /** Present until the page claims it. */
  streamId?: string;
  issuedAt: number;
  /** Which grant this is for the connection, from 1. */
  attempt?: number;
}

export interface CaptureEnd {
  tabId: number;
  reason: string;
  at: number;
}

export interface CaptureRecords {
  grants: CaptureGrant[];
  ended: CaptureEnd[];
}

/** The popup's capture controls, answered by the worker. */
export const CAPTURE_CONTROL = "tilecast-capture-control";

export interface CaptureStatus {
  /** The Player page in this tab completed the Companion handshake. */
  connected: boolean;
  stage: "off" | "granted" | "capturing";
  /** Why the last capture in this tab ended, if it did. */
  ended?: string;
}

export const STORE_GRANTS = "captureGrants";
export const STORE_ENDED = "captureEnded";

export function validStreamId(value: unknown): value is string {
  return typeof value === "string" && STREAM_ID.test(value);
}

/** Total: malformed stored entries are dropped. */
export function parseRecords(stored: Record<string, unknown>): CaptureRecords {
  const grants = Array.isArray(stored[STORE_GRANTS])
    ? (stored[STORE_GRANTS] as CaptureGrant[]).filter(
        (entry) =>
          Number.isInteger(entry?.tabId) &&
          typeof entry?.connectionId === "string" &&
          (entry?.stage === "granted" || entry?.stage === "capturing") &&
          (entry?.streamId === undefined || validStreamId(entry.streamId)) &&
          typeof entry?.issuedAt === "number" &&
          (entry?.attempt === undefined || Number.isInteger(entry.attempt)),
      )
    : [];
  const ended = Array.isArray(stored[STORE_ENDED])
    ? (stored[STORE_ENDED] as CaptureEnd[]).filter(
        (entry) =>
          Number.isInteger(entry?.tabId) &&
          typeof entry?.reason === "string" &&
          END_REASON.test(entry.reason) &&
          typeof entry?.at === "number",
      )
    : [];
  return { grants, ended };
}

/** One grant per tab: a new one replaces the old, and records its start. */
export function withGrant(
  records: CaptureRecords,
  grant: CaptureGrant,
): CaptureRecords {
  return {
    grants: [
      ...records.grants.filter((entry) => entry.tabId !== grant.tabId),
      grant,
    ],
    ended: records.ended.filter((entry) => entry.tabId !== grant.tabId),
  };
}

/** Removes the tab's grant and, with a reason, records why it ended. */
export function withoutGrant(
  records: CaptureRecords,
  matches: (grant: CaptureGrant) => boolean,
  reason: string | undefined,
  now: number,
): CaptureRecords {
  const removed = records.grants.filter(matches);
  const ended =
    reason === undefined
      ? records.ended
      : [
          ...records.ended.filter(
            (entry) => !removed.some((grant) => grant.tabId === entry.tabId),
          ),
          ...removed.map((grant) => ({ tabId: grant.tabId, reason, at: now })),
        ].slice(-32);
  return {
    grants: records.grants.filter((grant) => !matches(grant)),
    ended,
  };
}

const result = (
  success: boolean,
  code: string,
  message: string,
  data?: Record<string, string>,
): CompanionResult => ({ success, code, message, ...(data ? { data } : {}) });

/**
 * The capture provider. Describes `capture.tab` only to the connection that
 * holds a grant, and answers three page actions: `claim` (the stream ID,
 * once, inside the claim window), `active` (the stream opened), and `ended`
 * (the page stopped capturing, with a bounded reason).
 */
export function captureProvider(
  records: CaptureRecords,
  save: (records: CaptureRecords) => Promise<void>,
  now: () => number = Date.now,
): CompanionProvider {
  const grantFor = (context: ProviderContext) =>
    records.grants.find(
      (grant) =>
        grant.connectionId === context.connectionId &&
        grant.tabId === context.tabId,
    );
  return {
    id: "tab-capture",
    describe(context): CompanionCapabilities {
      return grantFor(context)
        ? { [CAPTURE_CAPABILITY]: { version: 1, provider: CAPTURE_PROVIDER } }
        : {};
    },
    async invoke(operation, input, context) {
      const grant = grantFor(context);
      if (operation !== CAPTURE_CAPABILITY || !grant) {
        return result(false, "capture_not_granted", "Capture is not on.");
      }
      const replace = async (next: CaptureRecords) => {
        records = next;
        await save(next);
      };
      switch (input.action) {
        case "claim": {
          if (grant.streamId === undefined) {
            return result(
              false,
              "capture_grant_used",
              "This capture grant was already used.",
            );
          }
          if (now() - grant.issuedAt > CLAIM_WINDOW_MS) {
            await replace(
              withoutGrant(
                records,
                (entry) => entry === grant,
                "expired",
                now(),
              ),
            );
            return result(
              false,
              "capture_grant_expired",
              "The capture grant expired before the player used it.",
            );
          }
          const streamId = grant.streamId;
          await replace({
            ...records,
            grants: records.grants.map((entry) =>
              entry === grant ? { ...entry, streamId: undefined } : entry,
            ),
          });
          return result(true, "granted", "Capture granted.", { streamId });
        }
        case "active":
          await replace({
            ...records,
            grants: records.grants.map((entry) =>
              entry === grant ? { ...entry, stage: "capturing" } : entry,
            ),
          });
          return result(true, "recorded", "Capture is on.");
        case "ended": {
          const reason =
            typeof input.reason === "string" && END_REASON.test(input.reason)
              ? input.reason
              : "ended";
          await replace(
            withoutGrant(records, (entry) => entry === grant, reason, now()),
          );
          return result(true, "recorded", "Capture ended.");
        }
        default:
          return result(false, "invalid_action", "Unknown capture action.");
      }
    },
  };
}
