/**
 * Studio's implementation of the native bridge protocol, version 1. The
 * normative contract is packages/native-bridge-schema; protocol.test.ts runs
 * this code against that package's shared fixtures.
 */

export const NATIVE_BRIDGE_VERSION = 1;
/** The WebKit script message handler a native host registers. */
export const NATIVE_HANDLER_NAME = "tilecastNative";
/** The function a native host calls to deliver a message to Studio. */
export const NATIVE_RECEIVER_NAME = "tilecastNativeReceiver";

/** Capabilities the native host offers, from its config/get reply. */
export type NativeCapabilities = {
  nativeNavigation: boolean;
  /** The host keeps a native credential that follows Studio's sign-out. */
  authLifecycle: boolean;
  /** The host presents /__native/modal routes in a native sheet. */
  nativePresentations: boolean;
  /** The host presents the system share sheet for system/share. */
  systemShare: boolean;
  /** The host stages a bounded file export for the system share sheet. */
  systemFileExport?: boolean;
  /** The host performs standard system feedback for system/haptic. */
  systemHaptics: boolean;
  /** The host scans one QR code for system/scan-qr. */
  systemQrScanner: boolean;
  /** The host can present a set of geographic points in its native map UI. */
  systemMap: boolean;
  /** The host can choose media with system pickers and upload it itself. */
  nativeMediaIntake: boolean;
  /** The host can deliver a deep link's path with navigation/open-path. */
  deepLinks: boolean;
  /**
   * The host reads navigation/state.resource for system integrations such
   * as Handoff, Quick Notes, and on-device search.
   */
  resourceContext?: boolean;
  /**
   * The host offers a full-page screenshot of the main page: it sends
   * capture/prepare and capture/end.
   */
  fullPageCapture?: boolean;
  /**
   * The host takes media dropped from other apps on a drop zone Studio arms
   * with system/media-drop-target, and uploads it itself.
   */
  nativeMediaDrop?: boolean;
  /** The host shows a native alert for alert/present, on either page. */
  nativeAlerts: boolean;
  /**
   * The host relays a presentation's input and result, reports how a
   * presentation ended, renders primary actions and the cancel navigation,
   * and refuses an open with reason busy while another presentation shows.
   */
  presentationWorkflows?: boolean;
};

export const noNativeCapabilities: NativeCapabilities = {
  nativeNavigation: false,
  authLifecycle: false,
  nativePresentations: false,
  systemShare: false,
  systemHaptics: false,
  systemQrScanner: false,
  systemMap: false,
  nativeMediaIntake: false,
  deepLinks: false,
  nativeAlerts: false,
};

/**
 * The kind of page this document is, as the host's config/get reply says.
 * main is the one Studio page with native navigation and the auth
 * lifecycle; presentation is the page that renders native presentations.
 */
export type BridgeContext = "main" | "presentation";

/** Capabilities Studio reports to the host in frontend/ready. */
export type FrontendCapabilities = {
  authLifecycle?: boolean;
  nativePresentations?: boolean;
  nativeMediaIntake?: boolean;
  systemMap?: boolean;
  deepLinks?: boolean;
  nativeAlerts?: boolean;
  presentationWorkflows?: boolean;
  /** Studio lays a qualified page out for a host's full-page capture. */
  fullPageCapture?: boolean;
};

/**
 * What this Studio supports: it handles auth/sign-out-request, it has the
 * presentation routes and messages, it handles system/media-intake-completed,
 * it navigates for a deep link, and it handles alert/action.
 */
export const studioCapabilities: FrontendCapabilities = {
  authLifecycle: true,
  nativePresentations: true,
  nativeMediaIntake: true,
  systemMap: true,
  deepLinks: true,
  nativeAlerts: true,
  presentationWorkflows: true,
  fullPageCapture: true,
};

/** The one presentation route root a host knows. Studio owns its children. */
export const PRESENTATION_ROOT = "/__native/modal";

/** compact and full are defined; a host shows any other size as full. */
export type PresentationSize = "compact" | "full";

export type PresentationAction = {
  id: string;
  label: string;
  icon: string;
  disabled?: boolean;
  busy?: boolean;
  /**
   * primary is the confirming action of the step, such as Save, Add, or
   * Done. A host without presentationWorkflows shows it as an icon action.
   */
  role?: "primary";
};

export type PresentationMenuItem = {
  id: string;
  label: string;
  icon?: string;
  disabled?: boolean;
  busy?: boolean;
};

/** A complete snapshot of the native header. It replaces the last one. */
export type PresentationHeader = {
  title: string;
  subtitle?: string;
  /**
   * close dismisses; back reports the action id "back". cancel dismisses a
   * dismissible presentation and otherwise reports the action id "cancel".
   * Send cancel only to a host that offers presentationWorkflows.
   */
  navigation?: "close" | "back" | "cancel";
  navigationLabel?: string;
  menuLabel?: string;
  actions?: PresentationAction[];
  menu?: PresentationMenuItem[];
};

/** Bounded and opaque to the host. Never a credential or a secret. */
export type PresentationInput = Record<string, unknown>;
/** Bounded and opaque to the host. Studio validates it on both pages. */
export type PresentationResultValue = Record<string, unknown>;

export const MAX_PRESENTATION_INPUT_BYTES = 16_384;
export const MAX_PRESENTATION_RESULT_BYTES = 32_768;

export type PresentationOpenPayload = {
  presentationId: string;
  path: string;
  title: string;
  subtitle?: string;
  size?: PresentationSize;
  dismissible?: boolean;
  /** Needs presentationWorkflows on both sides. */
  input?: PresentationInput;
  /** The result type the caller awaits. Needs presentationWorkflows. */
  result?: string;
};

/** How a presentation ended. A value Studio does not know reads as cancelled. */
export type PresentationOutcome = "completed" | "cancelled" | "failed";

export type PresentationEndedPayload = {
  presentationId: string;
  outcome: PresentationOutcome;
  resultType?: string;
  value?: PresentationResultValue;
};

export type PresentationUpdatePayload = {
  presentationId: string;
  header?: PresentationHeader;
  size?: PresentationSize;
  dismissible?: boolean;
};

/**
 * Semantic feedback. Studio names the meaning and the host chooses the
 * hardware effect. A host accepts a value it does not know and does nothing.
 */
export const hapticFeedbacks = [
  "selection",
  "success",
  "warning",
  "error",
  "start",
  "stop",
] as const;
export type HapticFeedback = (typeof hapticFeedbacks)[number];

/** Normal, user-visible content for the system share sheet. */
export type SystemSharePayload = {
  title?: string;
  text?: string;
  url?: string;
};

export const systemMapTones = [
  "default",
  "positive",
  "warning",
  "critical",
  "muted",
] as const;
export type SystemMapTone = (typeof systemMapTones)[number];

export type SystemMapPoint = {
  id: string;
  title: string;
  subtitle?: string;
  latitude: number;
  longitude: number;
  tone?: SystemMapTone;
  actionId?: string;
};

export type SystemMapPayload = {
  mapId: string;
  title: string;
  points: SystemMapPoint[];
};

export type MediaIntakeKind = "image" | "video";

export type FileExportPayload =
  | { requestId: string; operation: "start"; filename: string }
  | { requestId: string; operation: "append"; data: string }
  | { requestId: string; operation: "finish" | "cancel" };

export type MediaIntakePayload = {
  requestId: string;
  accept?: MediaIntakeKind[];
  multiple?: boolean;
  /**
   * The Media folder the host uploads into. A restricted account must name
   * one of its folders; the server checks it again when each upload ends.
   */
  folderId?: string;
};

/** A drop zone's visible part, in CSS pixels from the viewport's top left. */
export type DropZoneRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** The largest drop zone side the host accepts, in CSS pixels. */
export const MAX_DROP_ZONE_LENGTH = 8192;

export type MediaDropTargetPayload = {
  requestId: string;
  accept?: MediaIntakeKind[];
  /** As for system/media-intake: absent only where the root is allowed. */
  folderId?: string;
  rect: DropZoneRect;
};

export type MediaIntakeOutcome =
  "completed" | "partial" | "failed" | "cancelled";

export type MediaIntakeCompletedPayload = {
  requestId: string;
  outcome: MediaIntakeOutcome;
  uploadedCount: number;
};

export type QrScanOutcome = "scanned" | "cancelled" | "unavailable";

export type QrScanRequestPayload = {
  requestId: string;
};

export type QrScanResultPayload = {
  requestId: string;
  outcome: QrScanOutcome;
  value?: string;
};

export type AlertButton = {
  id: string;
  /** Already localized. */
  label: string;
  /** Advisory. The host styles cancel and destructive; anything else is default. */
  role?: "default" | "cancel" | "destructive";
};

export type AlertPresentPayload = {
  alertId: string;
  title: string;
  message?: string;
  /** One to three buttons. */
  actions: AlertButton[];
};

/**
 * The chrome of the current page. With back, the host shows a native
 * navigation bar: a back button labelled with the previous page, and the
 * title. Studio's router decides where back goes, so no path is sent.
 */
export type NavigationChromePayload = {
  title?: string;
  back?: { label: string };
};

export type NavigationCatalogPayload = {
  groups: {
    id: string;
    title?: string;
    items: {
      id: string;
      title: string;
      icon: string;
      mobilePlacement: "primary" | "more";
    }[];
  }[];
};

/**
 * The Studio resource a page shows, for a host's system integrations. Studio
 * sends it only after its own authorized read of the resource, and only to a
 * host that offers resourceContext. It names the resource; it never carries
 * its contents.
 */
export type ResourceContext = {
  /** Studio's resource type, such as screen or playlist. */
  type: string;
  /** The identifier, as it appears in one segment of the path. */
  id: string;
  /** The display name Studio shows for it. */
  title: string;
};

export type NavigationStatePayload = {
  activeDestinationId: string | null;
  path: string;
  resource?: ResourceContext | null;
  /** A same-location resource refresh, not a navigation acknowledgement. */
  resourceOnly?: boolean;
};

/** Messages Studio sends, keyed by type. */
/**
 * The tallest document, in CSS pixels, that a full-page capture may have:
 * the largest PDF page that readers display reliably. Studio refuses a
 * taller page rather than send a cut-off document.
 */
export const MAX_CAPTURE_LENGTH = 14_400;

export type CaptureRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Why Studio cannot lay a page out for a capture now. */
export type CaptureRefusal = "unsupported" | "not-ready" | "too-large" | "busy";

export type CapturePreparedPayload =
  | {
      captureId: string;
      outcome: "ready";
      width: number;
      height: number;
      visibleRect: CaptureRect;
    }
  | { captureId: string; outcome: "refused"; reason: string };

export type FrontendToNativePayloads = {
  "config/get": Record<string, never>;
  "frontend/ready": { capabilities?: FrontendCapabilities };
  "navigation/catalog": NavigationCatalogPayload;
  "navigation/state": NavigationStatePayload;
  /** Studio finished its own logout. Carries no credential. */
  "auth/signed-out": Record<string, never>;
  /** Main page: present a /__native/modal route natively. */
  "presentation/open": PresentationOpenPayload;
  /** Presentation page: booted, signed in, and listening. */
  "presentation/ready": Record<string, never>;
  "presentation/update": PresentationUpdatePayload;
  "presentation/close": { presentationId: string };
  /** Dismiss, then navigate the main Studio page to path. */
  "presentation/navigate": { presentationId: string; path: string };
  /** Return the result of the active presentation and end it. */
  "presentation/complete": {
    presentationId: string;
    value: PresentationResultValue;
  };
  /** Either page: standard system feedback for a meaningful state change. */
  "system/haptic": { feedback: HapticFeedback };
  /** Either page: the system share sheet for normal user-visible content. */
  "system/share": SystemSharePayload;
  /** Main page: whether the host can start media intake now. */
  "system/media-intake-status": Record<string, never>;
  /** Either attached page: choose media with system pickers and upload it natively. */
  "system/media-intake": MediaIntakePayload;
  /**
   * Either attached page: a drag from another app is over a drop zone. The
   * host places its drop target over the rect and takes the drop.
   */
  "system/media-drop-target": MediaDropTargetPayload;
  "system/file-export": FileExportPayload;
  /** Either page: scan one QR code. The host answers system/qr-scan-result. */
  "system/scan-qr": QrScanRequestPayload;
  /** Main page: present bounded geographic points in the host's native map. */
  "system/map-present": SystemMapPayload;
  /** Main page: dismiss the matching native map if it is still showing. */
  "system/map-dismiss": { mapId: string };
  /** Either page: show a native alert. The host answers alert/action. */
  "alert/present": AlertPresentPayload;
  /** Either page: withdraw an alert this page presented. */
  "alert/cancel": { alertId: string };
  /** Main page: describe the native navigation bar for this page. */
  "navigation/chrome": NavigationChromePayload;
  /** Main page: the answer to the host's capture/prepare. */
  "capture/prepared": CapturePreparedPayload;
};

export type FrontendToNativeType = keyof FrontendToNativePayloads;

/** Messages a native host sends, keyed by type. */
export type NativeToFrontendPayloads = {
  "navigation/request": { destinationId: string };
  /** The host asks Studio to sign out with its normal logout. */
  "auth/sign-out-request": Record<string, never>;
  /** Main page: a presentation asked Studio to navigate here. */
  "navigation/open-path": { path: string };
  /** Presentation page: show this route for this presentation. */
  "presentation/show": {
    presentationId: string;
    path: string;
    input?: PresentationInput;
    result?: string;
  };
  /** Presentation page: the user chose a header action. */
  "presentation/action": { presentationId: string; actionId: string };
  /** Presentation page: the native sheet went away. */
  "presentation/dismissed": { presentationId: string };
  /** Main page: a presentation ended, so what it changed may be stale. */
  "presentation/ended": PresentationEndedPayload;
  /** Main page: native media intake finished. Studio refetches its media. */
  "system/media-intake-completed": MediaIntakeCompletedPayload;
  /** Either page: the outcome of a system/scan-qr this page requested. */
  "system/qr-scan-result": QrScanResultPayload;
  /** Main page: the user chose an action exposed by a native map point. */
  "system/map-action": { mapId: string; actionId: string };
  /** Main page: the native map went away. */
  "system/map-dismissed": { mapId: string };
  /** The user chose a button of an alert this page presented. */
  "alert/action": { alertId: string; actionId: string };
  /** Main page: the user tapped the native back button. */
  "navigation/back": Record<string, never>;
  /** Main page: lay the whole page out for a full-page screenshot. */
  "capture/prepare": { captureId: string };
  /** Main page: the host finished with the capture. Restore the layout. */
  "capture/end": { captureId: string };
};

export type NativeToFrontendType = keyof NativeToFrontendPayloads;

export type NativeToFrontendMessage = {
  [Type in NativeToFrontendType]: {
    type: Type;
    id?: string;
    payload: NativeToFrontendPayloads[Type];
  };
}[NativeToFrontendType];

export type NativeReply =
  | { ok: true; id?: string; payload: Record<string, unknown> }
  | {
      ok: false;
      id?: string;
      error: {
        code: NativeErrorCode;
        supportedVersions?: number[];
        /** busy: another presentation shows. */
        reason?: string;
      };
    };

export type NativeErrorCode =
  | "malformed"
  | "unknown_type"
  | "unsupported_version"
  | "forbidden"
  | "unavailable";

export type Decoded<Message> =
  | { outcome: "accept"; message: Message }
  | { outcome: "malformed" }
  | { outcome: "unknownType"; type: string }
  | { outcome: "unsupportedVersion"; version: number };

const messageTypePattern = /^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)+$/;
const destinationIdPattern = /^[a-z0-9][a-z0-9._:-]*$/;
const errorCodes = new Set<string>([
  "malformed",
  "unknown_type",
  "unsupported_version",
  "forbidden",
  "unavailable",
]);

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(value: JsonObject, allowed: readonly string[]) {
  const permitted = new Set(allowed);
  return Object.keys(value).every((key) => permitted.has(key));
}

function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

const resultTypePattern = /^[a-z][a-z0-9.-]*$/;
const tokenPattern = /^[a-z][a-z0-9-]*$/;

function isToken(value: unknown): value is string {
  return isBoundedString(value, 32) && tokenPattern.test(value);
}

export function isResultType(value: unknown): value is string {
  return isBoundedString(value, 64) && resultTypePattern.test(value);
}

/** A JSON object of at most max bytes as UTF-8 JSON. */
export function isBoundedObject(
  value: unknown,
  max: number,
): value is Record<string, unknown> {
  if (!isObject(value)) return false;
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length <= max;
  } catch {
    return false;
  }
}

export function isDestinationId(value: unknown): value is string {
  return isBoundedString(value, 128) && destinationIdPattern.test(value);
}

/** Presentation and action ids share the destination id pattern. */
export function isOpaqueId(value: unknown): value is string {
  return isBoundedString(value, 64) && destinationIdPattern.test(value);
}

/** QR scan request ids allow the longer bound the schema sets. */
export function isQrScanRequestId(value: unknown): value is string {
  return isBoundedString(value, 128) && destinationIdPattern.test(value);
}

// Whitespace, controls, and backslashes, which browsers read as slashes.
// eslint-disable-next-line no-control-regex
const unsafePathCharacter = /[\s\\\u0000-\u001f\u007f]/;

/** The path component, before any query or fragment. */
function pathComponent(value: string) {
  return value.split(/[?#]/, 1)[0] ?? "";
}

/** A . or .. segment, also percent-encoded, could leave a route tree. */
function hasDotSegment(path: string) {
  return path
    .split("/")
    .some((segment) =>
      [".", ".."].includes(segment.toLowerCase().replaceAll("%2e", ".")),
    );
}

function isSafeRelativePath(value: unknown, max: number): value is string {
  return (
    isBoundedString(value, max) &&
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !unsafePathCharacter.test(value) &&
    !hasDotSegment(pathComponent(value))
  );
}

function isInTree(path: string, root: string) {
  return path === root || path.startsWith(`${root}/`);
}

/**
 * A same-origin path inside the reserved presentation tree. Hosts accept
 * nothing else in presentation/open and presentation/show.
 */
export function isPresentationPath(value: unknown): value is string {
  return (
    isSafeRelativePath(value, 1024) &&
    isInTree(pathComponent(value), PRESENTATION_ROOT)
  );
}

/**
 * An ordinary same-origin Studio path a presentation may navigate the main
 * page to. The reserved /__native tree is never a destination.
 */
export function isStudioPath(value: unknown): value is string {
  return (
    isSafeRelativePath(value, 2048) &&
    !isInTree(pathComponent(value), "/__native")
  );
}

/**
 * Where a deep link may go: an ordinary Studio path that is not part of an
 * authentication flow. Sign-in, first-run setup, and OAuth approval are
 * reached only by their own flows, never by a link.
 */
const authenticationRoots = ["/login", "/setup", "/oauth"] as const;

export function isDeepLinkPath(value: unknown): value is string {
  return (
    isStudioPath(value) &&
    !authenticationRoots.some((root) => isInTree(pathComponent(value), root))
  );
}

export function isHapticFeedback(value: unknown): value is HapticFeedback {
  return (hapticFeedbacks as readonly unknown[]).includes(value);
}

const credentialPrefixes = ["tca_", "tcr_", "tc_device_", "tc_pair"];
const sensitiveParameters = new Set([
  "access_token",
  "refresh_token",
  "id_token",
  "token",
  "password",
  "passwd",
  "secret",
  "client_secret",
  "api_key",
  "apikey",
  "x-api-key",
  "signature",
  "sig",
  "auth",
  "authorization",
  "session",
  "sessionid",
  "session_id",
  "csrf",
  "csrf_token",
  "credential",
  "credentials",
  "bearer",
  "code",
]);

function carriesCredential(text: string) {
  const lowered = text.toLowerCase();
  return credentialPrefixes.some((prefix) => lowered.includes(prefix));
}

function namesSensitiveParameter(parameters: string) {
  for (const pair of parameters.split(/[&;]/)) {
    const name = pair.split("=", 1)[0] ?? "";
    let decoded = name;
    try {
      decoded = decodeURIComponent(name.replaceAll("+", " "));
    } catch {
      // An undecodable name is compared as written.
    }
    if (sensitiveParameters.has(decoded.trim().toLowerCase())) return true;
  }
  return false;
}

/**
 * An absolute HTTP or HTTPS URL that is safe to hand to the share sheet: no
 * user information, and nothing that carries a credential in its address.
 */
export function isShareableUrl(value: unknown): value is string {
  if (
    !isBoundedString(value, 2048) ||
    !/^https?:\/\/[^/?#@\s\\]+([/?#][^\s\\]*)?$/.test(value) ||
    carriesCredential(value)
  ) {
    return false;
  }
  const query = value.split("#", 1)[0]?.split("?").slice(1).join("?") ?? "";
  const fragment = value.includes("#")
    ? value.slice(value.indexOf("#") + 1)
    : "";
  return !namesSensitiveParameter(query) && !namesSensitiveParameter(fragment);
}

/**
 * The share request Studio may send: bounded, with at least text or a URL,
 * and nothing that carries a credential. Returns null when the request
 * must not be sent.
 */
export function validateSystemMap(value: unknown): SystemMapPayload | null {
  if (!isObject(value)) return null;
  const { mapId, title, points } = value;
  if (
    !isOpaqueId(mapId) ||
    !isBoundedString(title, 200) ||
    !Array.isArray(points) ||
    points.length === 0 ||
    points.length > 500
  ) {
    return null;
  }
  const normalized: SystemMapPoint[] = [];
  const ids = new Set<string>();
  for (const point of points) {
    if (!isObject(point)) return null;
    const { id, title, subtitle, latitude, longitude, tone, actionId } = point;
    if (
      !isOpaqueId(id) ||
      ids.has(id) ||
      !isBoundedString(title, 200) ||
      (subtitle !== undefined && !isBoundedString(subtitle, 200)) ||
      typeof latitude !== "number" ||
      !Number.isFinite(latitude) ||
      latitude < -90 ||
      latitude > 90 ||
      typeof longitude !== "number" ||
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180 ||
      (tone !== undefined &&
        !(systemMapTones as readonly unknown[]).includes(tone)) ||
      (actionId !== undefined && !isOpaqueId(actionId))
    ) {
      return null;
    }
    ids.add(id);
    normalized.push({
      id,
      title,
      ...(typeof subtitle === "string" ? { subtitle } : {}),
      latitude,
      longitude,
      ...(typeof tone === "string" ? { tone: tone as SystemMapTone } : {}),
      ...(typeof actionId === "string" ? { actionId } : {}),
    });
  }
  return { mapId, title, points: normalized };
}

const resourceTypePattern = /^[a-z][a-z0-9-]*$/;
const resourceIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/**
 * The resource context a host accepts with this path, or null. The id must
 * be one whole segment of the path, so a host can tie the resource to the
 * page that shows it without knowing Studio's routes. A host applies the
 * same rules with the shared fixtures.
 */
export function validateResourceContext(
  path: string | undefined,
  value: unknown,
): ResourceContext | null {
  if (path === undefined || !isObject(value)) return null;
  const keys = Object.keys(value);
  if (keys.some((key) => key !== "type" && key !== "id" && key !== "title")) {
    return null;
  }
  const { type, id, title } = value;
  if (
    typeof type !== "string" ||
    type.length > 40 ||
    !resourceTypePattern.test(type) ||
    typeof id !== "string" ||
    id.length > 128 ||
    !resourceIdPattern.test(id) ||
    typeof title !== "string" ||
    title.length === 0 ||
    [...title].length > 200 ||
    carriesCredential(title)
  ) {
    return null;
  }
  const segments = path.split(/[?#]/, 1)[0]!.split("/");
  const named = segments.some((segment) => {
    try {
      return decodeURIComponent(segment) === id;
    } catch {
      return false;
    }
  });
  return named ? { type, id, title } : null;
}

function isCaptureLength(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_CAPTURE_LENGTH
  );
}

function isCaptureOffset(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * The capture/prepared payload as a host accepts it, or null. Studio checks
 * what it sends with the same rules, so a host never receives a visible
 * rect outside the document it describes.
 */
export function validateCapturePrepared(
  value: unknown,
): CapturePreparedPayload | null {
  if (!isObject(value) || !isOpaqueId(value.captureId)) return null;
  const { captureId, outcome } = value;
  if (outcome === "refused") {
    if (!onlyKeys(value, ["captureId", "outcome", "reason"])) return null;
    if (!isToken(value.reason)) return null;
    return { captureId, outcome, reason: value.reason };
  }
  if (outcome !== "ready") return null;
  const { width, height, visibleRect: rect } = value;
  if (
    !onlyKeys(value, [
      "captureId",
      "outcome",
      "width",
      "height",
      "visibleRect",
    ]) ||
    !isCaptureLength(width) ||
    !isCaptureLength(height) ||
    !isObject(rect) ||
    !onlyKeys(rect, ["x", "y", "width", "height"]) ||
    !isCaptureOffset(rect.x) ||
    !isCaptureOffset(rect.y) ||
    !isCaptureLength(rect.width) ||
    !isCaptureLength(rect.height) ||
    rect.x + rect.width > width ||
    rect.y + rect.height > height
  ) {
    return null;
  }
  return {
    captureId,
    outcome,
    width,
    height,
    visibleRect: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    },
  };
}

export function validateSystemShare(value: unknown): SystemSharePayload | null {
  if (!isObject(value)) return null;
  const { title, text, url } = value;
  if (
    (title !== undefined && !isBoundedString(title, 200)) ||
    (text !== undefined && !isBoundedString(text, 2000)) ||
    (url !== undefined && !isShareableUrl(url)) ||
    (text === undefined && url === undefined)
  ) {
    return null;
  }
  for (const part of [title, text]) {
    if (typeof part === "string" && carriesCredential(part)) return null;
  }
  return {
    ...(typeof title === "string" ? { title } : {}),
    ...(typeof text === "string" ? { text } : {}),
    ...(typeof url === "string" ? { url } : {}),
  };
}

const mediaIntakeOutcomes = new Set<string>([
  "completed",
  "partial",
  "failed",
  "cancelled",
]);

const qrScanOutcomes = new Set<string>(["scanned", "cancelled", "unavailable"]);

/**
 * The version is read first: a message from another protocol version may
 * have a different shape, so nothing else is inspected.
 */
function checkVersion(
  value: unknown,
):
  | { outcome: "malformed" }
  | { outcome: "unsupportedVersion"; version: number }
  | null {
  if (!isObject(value)) return { outcome: "malformed" };
  const version = value.version;
  if (
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 1
  ) {
    return { outcome: "malformed" };
  }
  if (version !== NATIVE_BRIDGE_VERSION) {
    return { outcome: "unsupportedVersion", version };
  }
  return null;
}

/** Decodes a message a native host delivered to Studio. */
export function decodeNativeMessage(
  value: unknown,
): Decoded<NativeToFrontendMessage> {
  const refused = checkVersion(value);
  if (refused) return refused;
  const envelope = value as JsonObject;
  if (!onlyKeys(envelope, ["version", "id", "type", "payload"])) {
    return { outcome: "malformed" };
  }
  const { id, type, payload } = envelope;
  if (
    !isBoundedString(type, 64) ||
    type.length < 3 ||
    !messageTypePattern.test(type) ||
    (id !== undefined && !isBoundedString(id, 64)) ||
    !isObject(payload)
  ) {
    return { outcome: "malformed" };
  }
  const withId = id !== undefined ? { id } : {};
  switch (type) {
    case "navigation/request":
      if (!isDestinationId(payload.destinationId)) {
        return { outcome: "malformed" };
      }
      return {
        outcome: "accept",
        message: {
          type,
          ...withId,
          payload: { destinationId: payload.destinationId },
        },
      };
    case "auth/sign-out-request":
      return { outcome: "accept", message: { type, ...withId, payload: {} } };
    case "navigation/open-path":
      if (!isStudioPath(payload.path)) return { outcome: "malformed" };
      return {
        outcome: "accept",
        message: { type, ...withId, payload: { path: payload.path } },
      };
    case "presentation/show":
      if (
        !isOpaqueId(payload.presentationId) ||
        !isPresentationPath(payload.path) ||
        (payload.input !== undefined &&
          !isBoundedObject(payload.input, MAX_PRESENTATION_INPUT_BYTES)) ||
        (payload.result !== undefined && !isResultType(payload.result))
      ) {
        return { outcome: "malformed" };
      }
      return {
        outcome: "accept",
        message: {
          type,
          ...withId,
          payload: {
            presentationId: payload.presentationId,
            path: payload.path,
            ...(payload.input !== undefined ? { input: payload.input } : {}),
            ...(payload.result !== undefined ? { result: payload.result } : {}),
          },
        },
      };
    case "presentation/action":
      if (
        !isOpaqueId(payload.presentationId) ||
        !isOpaqueId(payload.actionId)
      ) {
        return { outcome: "malformed" };
      }
      return {
        outcome: "accept",
        message: {
          type,
          ...withId,
          payload: {
            presentationId: payload.presentationId,
            actionId: payload.actionId,
          },
        },
      };
    case "navigation/back":
      if (Object.keys(payload).length > 0) return { outcome: "malformed" };
      return { outcome: "accept", message: { type, ...withId, payload: {} } };
    case "alert/action":
      if (!isOpaqueId(payload.alertId) || !isOpaqueId(payload.actionId)) {
        return { outcome: "malformed" };
      }
      return {
        outcome: "accept",
        message: {
          type,
          ...withId,
          payload: {
            alertId: payload.alertId,
            actionId: payload.actionId,
          },
        },
      };
    case "system/media-intake-completed":
      if (
        !isOpaqueId(payload.requestId) ||
        typeof payload.outcome !== "string" ||
        !mediaIntakeOutcomes.has(payload.outcome) ||
        typeof payload.uploadedCount !== "number" ||
        !Number.isInteger(payload.uploadedCount) ||
        payload.uploadedCount < 0 ||
        payload.uploadedCount > 1000
      ) {
        return { outcome: "malformed" };
      }
      return {
        outcome: "accept",
        message: {
          type,
          ...withId,
          payload: {
            requestId: payload.requestId,
            outcome: payload.outcome as MediaIntakeOutcome,
            uploadedCount: payload.uploadedCount,
          },
        },
      };
    case "system/map-action":
      if (!isOpaqueId(payload.mapId) || !isOpaqueId(payload.actionId)) {
        return { outcome: "malformed" };
      }
      return {
        outcome: "accept",
        message: {
          type,
          ...withId,
          payload: { mapId: payload.mapId, actionId: payload.actionId },
        },
      };
    case "system/map-dismissed":
      if (!isOpaqueId(payload.mapId)) return { outcome: "malformed" };
      return {
        outcome: "accept",
        message: { type, ...withId, payload: { mapId: payload.mapId } },
      };
    case "system/qr-scan-result": {
      if (
        !isQrScanRequestId(payload.requestId) ||
        typeof payload.outcome !== "string" ||
        !qrScanOutcomes.has(payload.outcome)
      ) {
        return { outcome: "malformed" };
      }
      const scanned = payload.outcome === "scanned";
      if (scanned && !isBoundedString(payload.value, 4096)) {
        return { outcome: "malformed" };
      }
      if (
        !scanned &&
        payload.value !== undefined &&
        !isBoundedString(payload.value, 4096)
      ) {
        return { outcome: "malformed" };
      }
      return {
        outcome: "accept",
        message: {
          type,
          ...withId,
          payload: {
            requestId: payload.requestId,
            outcome: payload.outcome as QrScanOutcome,
            ...(typeof payload.value === "string"
              ? { value: payload.value }
              : {}),
          },
        },
      };
    }
    case "presentation/ended": {
      const { presentationId, outcome, resultType, value } = payload;
      if (
        !isOpaqueId(presentationId) ||
        (outcome !== undefined && !isToken(outcome)) ||
        (resultType !== undefined && !isResultType(resultType)) ||
        (value !== undefined &&
          (resultType === undefined ||
            !isBoundedObject(value, MAX_PRESENTATION_RESULT_BYTES)))
      ) {
        return { outcome: "malformed" };
      }
      // A host before presentation workflows names no outcome, and a newer
      // host may name one this Studio does not know: neither has a result.
      const known: PresentationOutcome =
        outcome === "completed" || outcome === "failed" ? outcome : "cancelled";
      const completed = known === "completed" && value !== undefined;
      return {
        outcome: "accept",
        message: {
          type,
          ...withId,
          payload: {
            presentationId,
            outcome: known,
            ...(completed ? { resultType, value } : {}),
          },
        },
      };
    }
    case "capture/prepare":
    case "capture/end":
      if (!onlyKeys(payload, ["captureId"]) || !isOpaqueId(payload.captureId)) {
        return { outcome: "malformed" };
      }
      return {
        outcome: "accept",
        message: { type, ...withId, payload: { captureId: payload.captureId } },
      };
    case "presentation/dismissed":
      if (!isOpaqueId(payload.presentationId)) return { outcome: "malformed" };
      return {
        outcome: "accept",
        message: {
          type,
          ...withId,
          payload: { presentationId: payload.presentationId },
        },
      };
    default:
      return { outcome: "unknownType", type };
  }
}

/** Decodes a native host's reply to a message Studio sent. */
export function decodeNativeReply(value: unknown): Decoded<NativeReply> {
  const refused = checkVersion(value);
  if (refused) return refused;
  const reply = value as JsonObject;
  if (!onlyKeys(reply, ["version", "id", "ok", "payload", "error"])) {
    return { outcome: "malformed" };
  }
  const { id, ok, payload, error } = reply;
  if (id !== undefined && !isBoundedString(id, 64)) {
    return { outcome: "malformed" };
  }
  const withId = id !== undefined ? { id } : {};
  if (ok === true && isObject(payload) && error === undefined) {
    return { outcome: "accept", message: { ok, ...withId, payload } };
  }
  if (ok !== false || payload !== undefined || !isObject(error)) {
    return { outcome: "malformed" };
  }
  const { code, supportedVersions, reason } = error;
  if (typeof code !== "string" || !errorCodes.has(code)) {
    return { outcome: "malformed" };
  }
  if (reason !== undefined && !isToken(reason)) {
    return { outcome: "malformed" };
  }
  if (
    supportedVersions !== undefined &&
    !(
      Array.isArray(supportedVersions) &&
      supportedVersions.every(
        (version) => Number.isInteger(version) && (version as number) >= 1,
      )
    )
  ) {
    return { outcome: "malformed" };
  }
  return {
    outcome: "accept",
    message: {
      ok,
      ...withId,
      error: {
        code: code as NativeErrorCode,
        ...(supportedVersions
          ? { supportedVersions: supportedVersions as number[] }
          : {}),
        ...(reason !== undefined ? { reason } : {}),
      },
    },
  };
}

/**
 * The bridge context and capabilities in a config/get reply payload. A
 * capability that is absent or not exactly true is unavailable. A host that
 * names no context predates presentations and is the main page; a context
 * Studio does not know refuses the negotiation, so Studio behaves as in a
 * browser rather than guess what kind of page it is.
 */
export function decodeHostConfig(
  payload: Record<string, unknown>,
): { context: BridgeContext; capabilities: NativeCapabilities } | null {
  const { protocolVersion, capabilities, context = "main" } = payload;
  if (
    typeof protocolVersion !== "number" ||
    !Number.isInteger(protocolVersion) ||
    protocolVersion < 1 ||
    !isObject(capabilities) ||
    (context !== "main" && context !== "presentation")
  ) {
    return null;
  }
  return {
    context,
    capabilities: {
      nativeNavigation: capabilities.nativeNavigation === true,
      authLifecycle: capabilities.authLifecycle === true,
      nativePresentations: capabilities.nativePresentations === true,
      systemShare: capabilities.systemShare === true,
      ...(capabilities.systemFileExport === true
        ? { systemFileExport: true }
        : {}),
      systemHaptics: capabilities.systemHaptics === true,
      systemQrScanner: capabilities.systemQrScanner === true,
      systemMap: capabilities.systemMap === true,
      nativeMediaIntake: capabilities.nativeMediaIntake === true,
      deepLinks: capabilities.deepLinks === true,
      ...(capabilities.resourceContext === true
        ? { resourceContext: true }
        : {}),
      nativeAlerts: capabilities.nativeAlerts === true,
      ...(capabilities.presentationWorkflows === true
        ? { presentationWorkflows: true }
        : {}),
      ...(capabilities.fullPageCapture === true
        ? { fullPageCapture: true }
        : {}),
      ...(capabilities.nativeMediaDrop === true
        ? { nativeMediaDrop: true }
        : {}),
    },
  };
}

export function frontendMessage<Type extends FrontendToNativeType>(
  type: Type,
  payload: FrontendToNativePayloads[Type],
  id?: string,
) {
  return {
    version: NATIVE_BRIDGE_VERSION,
    ...(id !== undefined ? { id } : {}),
    type,
    payload,
  };
}
