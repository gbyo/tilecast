import type { PlaylistAssignment, Screen } from "../api/types";
import type {
  ScreenStatusEvidence,
  SetupIntent,
  VerificationStage,
} from "./setupJourney";

/**
 * Removes credentials, query strings and fragments from free text. URLs keep
 * their scheme, host and path, which is what a person needs to compare
 * addresses; anything after `?` or `#` can carry a launch secret.
 */
export function redact(text: string) {
  const value = text
    .replace(/\b(https?|wss?):\/\/[^\s"'<>]+/gi, (url) =>
      url.replace(/[?#].*$/, "?[redacted]"),
    )
    .replace(/tc_device_[A-Za-z0-9._~-]+/g, "[redacted]")
    .replace(
      /\b(Bearer|Pairing|Basic)\s+[A-Za-z0-9._~+/=-]+/gi,
      "$1 [redacted]",
    )
    .replace(
      /\b(token|secret|password|code|key|launch|session)=[^&\s]+/gi,
      "$1=[redacted]",
    );
  return value.length > 300 ? `${value.slice(0, 300)}…` : value;
}

const line = (key: string, value: string | number | boolean | undefined) =>
  value === undefined || value === ""
    ? undefined
    : `${key}: ${redact(String(value))}`;

/**
 * A plain summary of what setup observed, for pasting into a support
 * request. It holds Server and Player observations only: no setup or
 * pairing code, credential, launch link, address or account detail, and it
 * is never sent anywhere by Studio.
 */
export function setupDiagnosticsSummary({
  screen,
  stages,
  intent,
  assignment,
  status,
  now = new Date(),
}: {
  screen?: Screen;
  stages: readonly VerificationStage[];
  intent?: SetupIntent;
  assignment?: PlaylistAssignment;
  status?: ScreenStatusEvidence;
  now?: Date;
}) {
  const lines = [
    "Tilecast first display setup",
    line("generated", now.toISOString()),
    line("screen.status", screen?.status),
    line("screen.platform", screen?.playerFamily || screen?.platform),
    line("screen.playerVersion", screen?.playerVersion),
    line(
      "screen.resolution",
      screen?.screenWidth && screen.screenHeight
        ? `${screen.screenWidth}x${screen.screenHeight}`
        : undefined,
    ),
    line("screen.lastContactAt", screen?.lastContactAt),
    ...stages.map((stage) =>
      line(
        `stage.${stage.id}`,
        stage.reason ? `${stage.state} (${stage.reason})` : stage.state,
      ),
    ),
    line("intent.source", intent?.source),
    line("intent.contentType", intent?.contentType),
    line("intent.baselineManifest", intent?.manifestVersion),
    line("server.manifestVersion", assignment?.manifestVersion),
    line(
      "player.activeManifest",
      status?.activeManifestVersion ?? assignment?.playerActiveManifestVersion,
    ),
    line(
      "player.pendingManifest",
      status?.pendingManifestVersion ??
        assignment?.playerPendingManifestVersion,
    ),
    line("player.synchronization", assignment?.synchronizationStatus),
    line("player.downloadQueue", assignment?.downloadQueueCount),
    line("player.synchronizationError", assignment?.lastSynchronizationError),
    line("player.playbackError", assignment?.lastPlaybackError),
    line("player.health", status?.healthReason),
    line(
      "player.presentation",
      status?.presentationSession
        ? `${status.presentationSession.presentationType} since ${status.presentationSession.startedAt}${
            intent &&
            status.presentationSession.presentationId === intent.presentationId
              ? " (intended)"
              : " (other)"
          }`
        : undefined,
    ),
  ];
  return lines.filter((item): item is string => item !== undefined).join("\n");
}
