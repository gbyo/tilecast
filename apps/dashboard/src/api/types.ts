import type { WayBackCorner } from "@tilecast/presentation-model";
import type { components } from "@tilecast/api-schema/generated/openapi";

export type BrowserSlot = components["schemas"]["BrowserSlot"];
export type BrowserPlayerStatus = components["schemas"]["BrowserPlayerStatus"];
export type BrowserLaunch =
  components["schemas"]["BrowserLaunchResponse"]["data"];
export type BrowserScreenInput = components["schemas"]["BrowserScreenRequest"];

/** A built-in role key. Custom role keys start with "custom.". */
export type BuiltinRole =
  "owner" | "administrator" | "editor" | "contributor" | "viewer";

export type User = {
  id: string;
  name: string;
  username: string;
  /**
   * The account's role key: a built-in role or a custom one. Decide what an
   * account may do from AuthStatus.capabilities, never from this value.
   */
  role: string;
  active: boolean;
  createdAt: string;
  lastLoginAt?: string;
};

/** A user row with the MFA enrollment state the user list carries. */
export type ManagedUser = User & {
  mfaEnrolled: boolean;
  mfaRequired: boolean;
};

export type AuthStatus = {
  setupRequired: boolean;
  /** First-run setup needs the one-time code a Managed installer printed. */
  setupCodeRequired?: boolean;
  /** First-run restore from a Managed backup is offered. */
  restoreAvailable?: boolean;
  authenticated: boolean;
  user?: User;
  /** Effective capabilities of the account's live role. */
  capabilities?: string[];
  csrfToken?: string;
  /** A session sign-in factor, or the bearer kind when the caller used a grant. */
  authMethod?: AuthMethod | "pat" | "oauth";
  /** The organization requires a second factor this account has not enrolled. */
  mfaEnrollmentRequired?: boolean;
  /**
   * Passkeys need a secure context and a registrable domain, which a
   * plain-HTTP LAN installation does not have.
   */
  passkeysAvailable?: boolean;
  passkeysUnavailableReason?: string;
  /**
   * The server runs the disposable Demo Mode installation. Every visitor is
   * signed in as the sample Owner.
   */
  demoMode?: boolean;
  /**
   * The sign-in background while signed out: the built-in layered artwork,
   * or an image that an administrator chose.
   */
  loginBackground?: "default" | "custom";
};

export type AuthMethod =
  "password" | "totp" | "passkey" | "recovery_code" | "demo";

export type MFAMethod = "totp" | "passkey" | "recovery_code";

export type MFAPolicy = "none" | "administrators" | "all";

/** A password was accepted but a second factor is still owed. */
export type MFAChallenge = {
  mfaRequired: true;
  challengeToken: string;
  methods: MFAMethod[];
};

export type SessionResult = {
  user: User;
  capabilities?: string[];
  csrfToken: string;
  authMethod?: AuthMethod;
  mfaEnrollmentRequired?: boolean;
};

export type LoginResult = MFAChallenge | SessionResult;

export type Passkey = {
  id: string;
  /** Derived from the authenticator at enrollment; the user never types one. */
  name: string;
  /** Public credential handle, used to signal accepted credentials. */
  credentialId: string;
  createdAt: string;
  lastUsedAt?: string;
};

export type SecurityStatus = {
  relyingPartyId: string;
  /** Empty until the account enrolls its first passkey. */
  userHandle: string;
  totpEnrolled: boolean;
  totpConfirmedAt?: string;
  passkeys: Passkey[];
  recoveryCodesRemaining: number;
  enrolled: boolean;
  passkeysAvailable: boolean;
  passkeysUnavailableReason: string;
  /** This account's role is covered by the organization policy. */
  required: boolean;
  policy: MFAPolicy;
  authMethod: AuthMethod;
};

export type TOTPEnrollment = {
  provisioningUri: string;
  secret: string;
};

export type OAuthScopeRequest = {
  scope: string;
  description: string;
};

export type OAuthApproval = {
  client: { name: string; clientId: string };
  scopes: OAuthScopeRequest[];
  redirectUri: string;
  state: string;
};

export type OAuthDecision = {
  client: string;
  redirectUri: string;
  scope: string;
  state: string;
  challenge: string;
  method: string;
};

export type OAuthGrant = {
  id: string;
  client: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
};

export type PersonalAccessToken = {
  id: string;
  name: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
};

export type PersonalAccessTokenInput = {
  name: string;
  scopes: ("read" | "write" | "admin")[];
  expiresInDays: 7 | 30 | 90 | 365;
};

export type PersonalAccessTokenCreated = {
  token: string;
  pat: PersonalAccessToken;
};

/**
 * The WebAuthn ceremony options exactly as the server produced them. They are
 * decoded from base64url into the ArrayBuffers the browser API requires.
 */
export type PublicKeyOptions = Record<string, unknown>;

export type PasskeyCeremony = {
  challengeToken: string;
  options: PublicKeyOptions;
};

export type SetupInput = {
  organizationName: string;
  ownerName: string;
  username: string;
  password: string;
  timezone?: string;
  setupCode?: string;
};

export type LoginInput = { username: string; password: string };

export const SCREEN_STATUSES = [
  "online",
  "recent",
  "stale",
  "offline",
  "disabled",
  "revoked",
  "awaiting_player",
] as const;

export type ScreenStatus = (typeof SCREEN_STATUSES)[number];

export type Location = {
  id: string;
  name: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  latitude?: number;
  longitude?: number;
  screenCount: number;
  createdAt: string;
  updatedAt: string;
};

export type LocationInput = Omit<
  Location,
  "id" | "screenCount" | "createdAt" | "updatedAt"
>;

export type PresentationNetworkSecurity = "wpa_psk" | "wpa_eap_peap_mschapv2";

export type PresentationNetworkAuth = {
  identity?: string;
  anonymousIdentity?: string;
  caCertificatePem?: string;
  domainSuffixMatch?: string;
};

/** Public Presentation Network data. Credentials are never part of this type. */
export type PresentationNetwork = {
  id: string;
  name: string;
  ssid: string;
  hidden: boolean;
  security: PresentationNetworkSecurity;
  securityLabel: string;
  auth: PresentationNetworkAuth;
  credentialSet: boolean;
  secretUpdatedAt?: string;
  configRevision: number;
  assignedScreens: number;
  createdAt: string;
  updatedAt: string;
};

export type PresentationNetworkAssignment = {
  screenId: string;
  screenName: string;
  platform: string;
  presentationNetworkId?: string;
  presentationNetworkName?: string;
  assignedAt?: string;
};

export type PresentationNetworkSecurityOption = {
  value: PresentationNetworkSecurity;
  label: string;
  enterprise: boolean;
};

export type PresentationNetworkList = {
  items: PresentationNetwork[];
  credentialsAvailable: boolean;
  credentialsUnavailableReason: string;
  supportedSecurity: PresentationNetworkSecurityOption[];
};

export type PresentationNetworkDetail = {
  network: PresentationNetwork;
  assignments: PresentationNetworkAssignment[];
};

export type PresentationNetworkInput = {
  name: string;
  ssid: string;
  hidden: boolean;
  security: PresentationNetworkSecurity;
  /** Write-only. Omit to retain the stored credential while editing. */
  secret?: string;
  identity?: string;
  anonymousIdentity?: string;
  caCertificatePem?: string;
  domainSuffixMatch?: string;
};

export type PresentationNetworkReadinessStatus =
  | "not_applicable"
  | "network_manager_unavailable"
  | "helper_missing"
  | "helper_unhealthy"
  | "unsupported"
  | "wifi_adapter_unavailable"
  | "unassigned"
  | "reporting_pending"
  | "connected"
  | "failed"
  | "configuration_pending"
  | "ready";

export type PresentationNetworkReadiness = {
  screenId: string;
  platform: string;
  presentationNetworkId?: string;
  presentationNetworkName?: string;
  assignedAt?: string;
  applicable: boolean;
  status: PresentationNetworkReadinessStatus;
  detail: string;
  helperState?: string;
  networkManagerAvailable?: boolean;
  wifiAdapterPresent?: boolean;
  radioEnabled?: boolean;
  reportedState?: string;
  installedNetworkId?: string;
  installedRevision?: number;
  activeNetworkId?: string;
  lastConnectedAt?: string;
  lastFailureAt?: string;
  lastFailureCode?: string;
  limitation?: string;
  wiredInterfaceAvailable?: boolean;
  wiredIpv4?: string;
  credentialsAvailable: boolean;
};

export type PresentationNetworkTestResult = {
  commandId: string;
  screenId: string;
  timeoutSeconds: number;
};

export type MapCoordinates = {
  latitude: number;
  longitude: number;
};

export type ScreenMapPosition = MapCoordinates & {
  source: "screen" | "location";
};

export type Screen = {
  id: string;
  name: string;
  description: string;
  /** Derived from locationDetails for compatibility with compact screen references. */
  location: string;
  locationId?: string;
  locationDetails?: Location;
  roomName?: string;
  roomNumber?: string;
  /** Exact placement for this logical screen. Omit to inherit its location. */
  mapPositionOverride?: MapCoordinates;
  /** Effective position after applying the screen override over location coordinates. */
  mapPosition?: ScreenMapPosition;
  syncGroupId?: string;
  syncGroupName?: string;
  nowPlayingName?: string;
  nowPlayingType?: "playlist" | "presentation";
  platform: string;
  deviceManufacturer: string;
  deviceModel: string;
  androidVersion: string;
  playerVersion: string;
  playerVersionCode?: number;
  androidSdk?: number;
  installerSource?: string;
  installPermissionStatus?: string;
  currentUpdateDeploymentId?: string;
  updateState?: string;
  updateDownloadedBytes?: number;
  updateExpectedBytes?: number;
  updateError?: string;
  /** What the running player reported. Future families remain distinct from absent values. */
  playerFamily?: string;
  playerArchitecture?: string;
  screenWidth: number;
  screenHeight: number;
  density: number;
  locale: string;
  timezone: string;
  availableStorageBytes?: number;
  uptimeSeconds?: number;
  enabled: boolean;
  pairedAt: string;
  lastContactAt?: string;
  lastKnownIp?: string;
  status: ScreenStatus;
  hasActiveCredential: boolean;
};

export type PlaylistItem = {
  id: string;
  assetId: string;
  layoutId?: string;
  position: number;
  durationMs?: number;
  fitMode: "contain" | "cover" | "stretch";
  transition: "none" | "fade" | "crossfade";
  audioEnabled: boolean;
  volume: number;
  videoStartOffsetMs?: number;
  videoEndOffsetMs?: number;
  deliveryPolicy: "download" | "stream" | "automatic";
  usePlayerDefaults?: boolean;
  assetName: string;
  assetType: "image" | "video" | "widget" | "layout";
  widgetProvider?: WidgetProvider;
  assetStatus: AssetStatus;
  assetDurationSeconds?: number;
  thumbnailUrl: string;
  variantId?: string;
  availableFrom?: string;
  expiresAt?: string;
  dynamic?: boolean;
};

export type PlaylistPreviewItem = {
  id: string;
  name: string;
  type: "image" | "video" | "widget" | "layout";
  thumbnailUrl?: string;
};

export type Playlist = {
  id: string;
  name: string;
  description: string;
  revision: number;
  draftRevision?: number;
  publishedRevision?: number;
  hasUnpublishedChanges?: boolean;
  createdAt: string;
  updatedAt: string;
  items: PlaylistItem[];
  itemCount: number;
  warnings: string[];
  layoutUsage: { id: string; name: string; published: boolean }[];
  // Screens and schedules that play this playlist. Populated on the detail read only, and
  // shaped like Layout.usage so one panel renders both.
  usage?: {
    screens: { id: string; name: string }[];
    schedules: { id: string; name: string }[];
    campaigns: { id: string; name: string }[];
    /** Layouts with a tap action that opens this playlist. */
    linkedFrom?: { id: string; name: string }[];
  };
  /** Compact visual metadata returned by playlist list requests. */
  previewItems?: PlaylistPreviewItem[];
  // Data Sources reached through this playlist's items — those its Widgets read plus those any
  // embedded Layout depends on. Only IDs; names and refresh status come from the Data Source list.
  dataSourceIds?: string[];
  sourceType?: "static" | "tag";
  tagRule?: {
    match: "any" | "all";
    imageDurationMs: number;
    tags: ContentTag[];
  };
  /** The Layout that the first touch opens. An empty name is a deleted one. */
  /** Visitors can open a page while it fills the screen. List rows only. */
  interactive?: boolean;
  interaction?: {
    startLayoutId: string;
    startLayoutName: string;
    published: boolean;
  };
};

export type PlaylistList = {
  items: Playlist[];
  total: number;
  page: number;
  pageSize: number;
};

export type LayoutOrientation = "landscape" | "portrait" | "custom";
export type LayoutPlacementType =
  "widget" | "asset" | "playlistZone" | "primitive";
export type LayoutBinding = {
  dataSourceId: string;
  field: string;
  prefix?: string;
  suffix?: string;
  fallbackText?: string;
  hideWhenEmpty?: boolean;
  /** Shows the item that a visitor selected. Only on a details page. */
  record?: "selected";
  format?:
    | "text"
    | "auto"
    | "date-short"
    | "date-long"
    | "number"
    | "integer"
    | "currency";
};
/** Blends the color beside it into a second color. */
export type LayoutGradient = {
  type: "linear" | "radial";
  color: string;
  /** Degrees clockwise from upward. Linear only. */
  angle?: number;
};
/** Lengths are in canvas units. */
export type LayoutShadow = {
  color: string;
  x: number;
  y: number;
  blur: number;
};
export type LayoutEntranceEffect =
  | "fade"
  | "slide-up"
  | "slide-down"
  | "slide-left"
  | "slide-right"
  | "zoom"
  | "wipe"
  | "words";
/** Plays when the Layout comes on screen. */
export type LayoutEntrance = {
  effect: LayoutEntranceEffect;
  durationMs: number;
  delayMs?: number;
};
export type LayoutPrimitive = {
  kind: "text" | "rectangle" | "circle" | "line" | "group";
  text?: string;
  fontFamily?: "Inter" | "Roboto" | "Source Sans 3" | "Noto Sans";
  /** Organization font library family; fontFamily stays the bundled fallback. */
  fontId?: string;
  fontSize?: number;
  fontWeight?: 400 | 500 | 600 | 700 | 800;
  italic?: boolean;
  textAlign?: "left" | "center" | "right";
  verticalAlign?: "top" | "center" | "bottom";
  color?: string;
  backgroundColor?: string;
  backgroundGradient?: LayoutGradient;
  lineHeight?: number;
  letterSpacing?: number;
  padding?: number;
  borderWidth?: number;
  borderColor?: string;
  cornerRadius?: number;
  maximumLines?: number;
  overflow?: "clip" | "ellipsis";
  autoFit?: boolean;
  minimumFontSize?: number;
  fillColor?: string;
  fillGradient?: LayoutGradient;
  strokeColor?: string;
  strokeWidth?: number;
  binding?: LayoutBinding;
};
export type LayoutPlayback = {
  fit?: "contain" | "cover" | "stretch";
  /** Media only, with the fit "cover". */
  crop?: { x: number; y: number; zoom: number };
  muted?: boolean;
  loop?: boolean;
  fallback?: "hide" | "background" | "previous";
  cornerRadius?: number;
};
/** What a visitor's tap does (docs/adr/interactive-presentations.md). */
export type LayoutTapAction = {
  action: "open_layout" | "open_playlist" | "back" | "home";
  /** The target of `open_layout`. */
  layoutId?: string;
  /** The target of `open_playlist`. */
  playlistId?: string;
};
/** What an event of an interactive Widget does. */
export type LayoutWidgetAction = {
  /** `open_record` opens a details page for the item that sent the event. */
  action: LayoutTapAction["action"] | "open_record";
  layoutId?: string;
  playlistId?: string;
};
/**
 * Limits of a visitor session, and the corner of the drawn way back. An absent
 * member uses the shared default.
 */
export type LayoutInteractionLimits = {
  idleSeconds?: number;
  warningSeconds?: number;
  maxSessionSeconds?: number;
  wayBack?: WayBackCorner;
  /** Makes the Layout a details page: it shows one item of this source. */
  record?: { dataSourceId: string };
};
export type LayoutPlacement = {
  id: string;
  type: LayoutPlacementType;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
  opacity: number;
  visible: boolean;
  locked: boolean;
  /** Degrees clockwise around the center. Text, shapes and media only. */
  rotation?: number;
  shadow?: LayoutShadow;
  entrance?: LayoutEntrance;
  groupId?: string;
  widgetId?: string;
  assetId?: string;
  variantId?: string;
  playlistId?: string;
  /** Legacy placement overrides are read for compatibility but ignored. */
  overrides?: Record<string, unknown>;
  primitive?: LayoutPrimitive;
  playback?: LayoutPlayback;
  /** The label is the accessible name of the control on the screen. */
  interaction?: { label: string; on: { activate: LayoutTapAction } };
  /** Visitors use the Widget itself. It replaces `interaction`. */
  widgetInput?: { label: string; on?: Record<string, LayoutWidgetAction> };
  /** The Widget shows the item that a visitor selected. */
  record?: "selected";
};
export type LayoutDocument = {
  schemaVersion: 2;
  canvas: {
    width: number;
    height: number;
    orientation: LayoutOrientation;
    backgroundColor: string;
    backgroundGradient?: LayoutGradient;
    backgroundAssetId?: string;
    backgroundVariantId?: string;
    safeAreaPercent: number;
  };
  placements: LayoutPlacement[];
  interaction?: LayoutInteractionLimits;
};
export type LayoutDependency = {
  type: "widget" | "asset" | "playlist" | "data_source";
  id: string;
};
export type Layout = {
  id: string;
  name: string;
  description: string;
  orientation: LayoutOrientation;
  canvasWidth: number;
  canvasHeight: number;
  draft: LayoutDocument;
  draftRevision: number;
  publishedRevisionId?: string;
  publishedRevision?: number;
  publishedAt?: string;
  hasUnpublishedChanges: boolean;
  createdAt: string;
  updatedAt: string;
  previewImageUrl?: string;
  /** Visitors can open a page from it. List rows only. */
  interactive?: boolean;
  /** The draft is a details page for items of this source. List rows only. */
  recordDataSourceId?: string;
  /** The published revision is a details page. List rows only. */
  publishedDetailsPage?: boolean;
  previewCaptureVersion?: number;
  /** Saved to start other Layouts from. It is never published. */
  isTemplate?: boolean;
  dependencies: LayoutDependency[];
  usage: {
    screens: { id: string; name: string }[];
    schedules: { id: string; name: string }[];
    campaigns: { id: string; name: string }[];
    /** Other Layouts with a tap action that opens this Layout. */
    linkedFrom: { id: string; name: string }[];
    /** Playlists whose first touch opens this Layout. */
    startPageOf: { id: string; name: string }[];
  };
};
export type LayoutSummary = Omit<
  Layout,
  "draft" | "dependencies" | "usage" | "publishedRevisionId"
>;
/** A page that visitors can reach from a Layout. */
export type LayoutMapPage = {
  type: "layout" | "playlist";
  id: string;
  /** Empty when the page was deleted. */
  name: string;
  state: "published" | "changed" | "unpublished" | "deleted";
  openedFrom: {
    layoutId: string;
    label: string;
    action: LayoutWidgetAction["action"];
  }[];
  /** The page shows an item of this source. */
  recordDataSourceId?: string;
};
export type LayoutPageMap = { pages: LayoutMapPage[]; exceeded: boolean };
export type LayoutList = {
  items: LayoutSummary[];
  total: number;
  page: number;
  pageSize: number;
};
export type LayoutRevision = {
  id: string;
  layoutId: string;
  revision: number;
  document: LayoutDocument;
  documentSha256: string;
  publishedBy?: string;
  /** Absent when the account no longer exists. */
  publishedByName?: string;
  publishedAt: string;
};
export type LayoutRevisionList = {
  items: LayoutRevision[];
  total: number;
  page: number;
  pageSize: number;
};
export type PlaylistItemInput = {
  assetId?: string;
  layoutId?: string;
  durationMs?: number;
  fitMode: PlaylistItem["fitMode"];
  transition: PlaylistItem["transition"];
  audioEnabled: boolean;
  volume: number;
  videoStartOffsetMs?: number;
  videoEndOffsetMs?: number;
  deliveryPolicy: PlaylistItem["deliveryPolicy"];
  usePlayerDefaults: boolean;
};
export type PlaylistBulkItemUpdateInput =
  | {
      /** Empty or omitted means every item in a static playlist. */
      itemIds?: string[];
      transition: PlaylistItem["transition"];
      durationMs?: never;
    }
  | {
      /** Empty or omitted means every item in a static playlist. */
      itemIds?: string[];
      transition?: never;
      durationMs: number;
    };
export type PlaylistAssignment = {
  screenId: string;
  playlistId?: string;
  playlistName?: string;
  playlistRevision?: number;
  layoutId?: string;
  layoutName?: string;
  layoutRevision?: number;
  presentationType?: "playlist" | "layout";
  manifestVersion: number;
  playerActiveManifestVersion?: number;
  playerPendingManifestVersion?: number;
  synchronizationStatus:
    "not_reported" | "current" | "preparing" | "out_of_date";
  downloadQueueCount?: number;
  downloadedBytes?: number;
  requiredBytes?: number;
  cacheUsedBytes?: number;
  cacheLimitBytes?: number;
  currentItemId?: string;
  currentAssetId?: string;
  playbackState?: string;
  lastSynchronizationError?: string;
  lastPlaybackError?: string;
  currentScheduleId?: string;
  currentPlaylistId?: string;
  selectionSource?:
    "takeover" | "quick_present" | "schedule" | "direct_fallback" | "none";
  nextTransitionAt?: string;
  deviceClockOffsetSeconds?: number;
  scheduleEvaluationError?: string;
  scheduleManifestVersion?: number;
  groups: { id: string; name: string }[];
  relevantSchedules: {
    id: string;
    name: string;
    playlistName: string;
    presentationType: "playlist" | "layout" | "display_control";
    priority: number;
    enabled: boolean;
  }[];
  clockSkewWarningSeconds: number;
  currentWebsiteAssetId?: string;
  websiteState?: string;
  websiteLoadStartedAt?: string;
  websiteLoadCompletedAt?: string;
  websiteFailureCategory?: string;
  websiteBlockedNavigationCount?: number;
  websiteCurrentHost?: string;
  websiteFallbackShown?: boolean;
  websiteRendererRecoveryCount?: number;
  activeTakeoverId?: string;
  takeoverState?: string;
  takeoverPreparationProgress?: number;
  playbackDisabled: boolean;
  lastCommandId?: string;
  lastCommandState?: string;
  lastCommandResult?: string;
  lastCommandCompletedAt?: string;
  activeConfigRevision?: number;
  configurationError?: string;
  /** Present when visitors can open a page from the assigned content. */
  interaction?: {
    limitation?: "display_group" | "turned_off" | "player_unsupported";
    lastSessionAt?: string;
  };
};

export type PlayerCommand = {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  state: string;
  createdAt: string;
  expiresAt: string;
  deliveredAt?: string;
  acknowledgedAt?: string;
  completedAt?: string;
  resultCode?: string;
  resultMessage?: string;
};

export type ReliabilityStatus = {
  /** Facts only a Browser Player reports. Null for every other player. */
  browser?: BrowserPlayerStatus | null;
  configuredMode?: string;
  effectiveMode?: string;
  foregroundState?: string;
  lastForegroundExitAt?: string;
  lastForegroundPackage?: string;
  bootRecoveryResult?: string;
  lastSuccessfulColdBootAt?: string;
  immersiveModeActive?: boolean;
  keepScreenOn?: boolean;
  managedKioskCapability?: string;
  deviceOwnerState?: string;
  lockTaskState?: string;
  accessibilityServiceState?: string;
  accessibilityReturnState?: string;
  accessibilityReturnAttempts?: number;
  activeHoursState?: string;
  sleepCapability?: string;
  lastSleepRequestResult?: string;
  lastWakeResult?: string;
  recoveryLevel?: number;
  recoveryCount?: number;
  safeMode?: boolean;
  lastWatchdogFailure?: string;
  lastWatchdogRecoveryAt?: string;
  /** Edge renderer diagnostics; absent on players that do not report them. */
  lastRendererFailure?: string;
  rendererRestartCount?: number;
  lastRendererRestartAt?: string;
  lastRendererRestartReason?: string;
  safeModeReason?: string;
  playerHealth?: PlayerHealth;
  maintenanceSessionExpiresAt?: string;
  commissioningState?: string;
  commissioningStep?: string;
  commissioningCompletedAt?: string;
  cachedFallbackAvailable?: boolean;
  lastHealthyPlaybackAt?: string;
  lastPlaylistTransitionAt?: string;
  lastSuccessfulSyncAt?: string;
  lastServerConnectionAt?: string;
  bootAttemptCount?: number;
  bootLastAttemptAt?: string;
  bootLaunchVerified?: boolean;
  updateReadiness?: string;
  selfTestResult?: string;
  selfTestCompletedAt?: string;
  /** Linux systemd autostart; absent on Android players. */
  autostartState?: string;
  autostartTarget?: string;
  autostartSupervised?: boolean;
  autostartLingerEnabled?: boolean;
  autostartError?: string;
  airplaySupported?: boolean;
  airplayUxPlayInstalled?: boolean;
  airplayUxPlayVersion?: string;
  airplayGstreamerInstalled?: boolean;
  airplayH264DecoderAvailable?: boolean;
  airplayHardwareDecode?: boolean;
  airplayDecoder?: string;
  airplayMaxProfile?: AirplayString<"1080p30" | "720p30" | "unsupported">;
  airplayGroupSupported?: boolean;
  airplayAudioAvailable?: boolean;
  airplayAvahiAvailable?: boolean;
  airplayMdnsAdvertisementAvailable?: boolean;
  airplayMulticastSupported?: boolean;
  airplayMulticastTestStatus?: string;
  airplayLimitation?: string;
  presentationNetworkSupported?: boolean;
  presentationNetworkHelperState?: string;
  presentationNetworkManagerAvailable?: boolean;
  presentationNetworkWifiAdapter?: boolean;
  presentationNetworkRadioEnabled?: boolean;
  presentationNetworkState?: string;
  presentationNetworkInstalledId?: string;
  presentationNetworkInstalledRevision?: number;
  presentationNetworkActiveId?: string;
  presentationNetworkLastConnectedAt?: string;
  presentationNetworkLastFailureAt?: string;
  presentationNetworkLastFailureCode?: string;
  presentationNetworkLimitation?: string;
  wiredInterfaceAvailable?: boolean;
  wiredIpv4?: string;
  externalPresentationState?: string;
  externalPresentationSessionId?: string;
  externalPresentationRole?: string;
  airplayReceiverState?: string;
  airplayTransport?: AirplayString<"unicast" | "multicast">;
  airplayConnected?: boolean;
  externalPresentationExpiresAt?: string;
  displayControlProvider?: string;
  displayControlProviders?: string[];
  displayControlCapabilities?: Record<string, string>;
  displayPowerState?: AirplayString<
    "unknown" | "on" | "off" | "transitioning" | "unsupported"
  >;
  displayPowerStateConfirmed?: boolean;
  displayPowerStateObservedAt?: string;
  displayControlPolicyState?: AirplayString<
    "normal" | "powered_off_by_policy" | "unknown"
  >;
  displayControlLastCommandId?: string;
  displayControlLastCommandState?: string;
  displayControlLastCommandResult?: string;
  displayControlLastCommandSentAt?: string;
  displayControlLastStateConfirmedAt?: string;
  displayControlError?: string;
  playerCapabilities?: Record<string, { version: number; provider: string }>;
  powerAssist: PowerAssistResults;
};

type AirplayString<T extends string> = T | (string & {});

/**
 * One derived presentation of a screen's condition, computed server-side
 * from connection state, player status, and the telemetry snapshot
 * (see internal/httpapi/player_health.go). Unknown states stay unknown:
 * a missing field means unreported, never zero.
 */
export type PlayerHealth = {
  state: PlayerHealthState;
  observedAt?: string;
  cause?: string;
  rendererState?: string;
  lastProgressAt?: string;
  lastRecoveryReason?: string;
  lastRecoveryAt?: string;
  recoveryLevel?: number;
  updateState?: string;
  updateError?: string;
};

export type PlayerHealthState =
  | "disconnected"
  | "healthy"
  | "renderer_unavailable"
  | "waiting_for_evidence"
  | "recovering"
  | "safe_mode"
  | "sleeping_or_disabled"
  | "presentation_failed"
  | "needs_intervention"
  | "unknown";

export type AirplaySessionScreenState = {
  screenId: string;
  screenName: string;
  role: AirplayString<"single" | "gateway" | "receiver">;
  state: AirplayString<
    | "preparing"
    | "ready"
    | "waiting"
    | "connected"
    | "degraded"
    | "failed"
    | "stopped"
  >;
  lastUpdatedAt: string;
  failureCode?: string;
  failureMessage?: string;
  presentationNetworkState?: string;
};

export type AirplaySession = {
  id: string;
  provider: "airplay";
  status: AirplayString<
    | "preparing"
    | "waiting"
    | "active"
    | "stopping"
    | "ended"
    | "expired"
    | "failed"
  >;
  targetType: "screen" | "group";
  targetId: string;
  gatewayScreenId: string;
  audioScreenId?: string;
  receiverName: string;
  pin?: string;
  expiresAt: string;
  transport: AirplayString<"unicast" | "multicast">;
  videoProfile: AirplayString<"1080p30" | "720p30">;
  audioMode: AirplayString<"gateway_only" | "none">;
  presentationNetworkId?: string;
  presentationNetworkName?: string;
  screenCount: number;
  readyCount: number;
  connectedCount: number;
  failedCount: number;
  createdAt?: string;
  endedAt?: string;
  endReason?: string;
  screens: AirplaySessionScreenState[];
};
export type UptimeWindow = "24h" | "7d" | "30d";
/** A screen spends every measured second in exactly one of these states. */
export type UptimeState = "up" | "impaired" | "down" | "unknown";
export type UptimeBucket = {
  start: string;
  upPercent: number;
  impairedPercent: number;
  downPercent: number;
  unknownPercent: number;
  uptimePercent: number | null;
  screensDown: number;
};
export type UptimeScreen = {
  screenId: string;
  screenName: string;
  uptimePercent: number | null;
  trackedSeconds: number;
  upSeconds: number;
  impairedSeconds: number;
  downSeconds: number;
  buckets: UptimeState[];
};
export type UptimeReport = {
  range: { from: string; to: string };
  window: UptimeWindow;
  windowLabel: string;
  /** Organization time zone that the bucket boundaries follow. */
  timezone: string;
  bucketSeconds: number;
  screensTracked: number;
  screensWithDowntime: number;
  /** Screens with no recorded state in the window, excluded from the percent. */
  screensUnmeasured: number;
  trackedSeconds: number;
  upSeconds: number;
  impairedSeconds: number;
  downSeconds: number;
  /** Null until at least one screen has recorded state in the window. */
  uptimePercent: number | null;
  previousUptimePercent: number | null;
  buckets: UptimeBucket[];
  screens: UptimeScreen[];
};

/**
 * A Data Source as create and update return it: the stored record without
 * refresh status, diagnostics, or usage.
 */
export type SavedDataSource = components["schemas"]["DataSource"];

/** Command types the Server queues; the contract owns the vocabulary. */
export type PlayerCommandType = components["schemas"]["PlayerCommandType"];

/** The contract owns the confirmation vocabulary. */
export type PowerAssistState = components["schemas"]["PowerAssistResult"];

export type PowerAssistResults = {
  deviceSleep: PowerAssistState;
  tvStandby: PowerAssistState;
  deviceWake: PowerAssistState;
  tvWake: PowerAssistState;
  inputSelection: PowerAssistState;
  tilecastStartup: PowerAssistState;
  lastTestedAt?: string;
};

/** Orders Takeovers that share a screen, strongest first. */
export type TakeoverClass =
  "life_safety" | "emergency" | "operator" | "automation";

export type Takeover = {
  id: string;
  name: string;
  description: string;
  playlistId: string;
  playlistName: string;
  status: string;
  class: TakeoverClass;
  activatedAt?: string;
  expiresAt: string;
  cancelledAt?: string;
  cancellationReason?: string;
  affectedCount: number;
  activeCount: number;
  preparingCount: number;
  failedCount: number;
  /** Screens where a stronger, or a newer equal, Takeover is shown. */
  suspendedCount: number;
};

export type PresentationOverride = {
  id: string;
  targetType: "screen" | "group";
  targetId: string;
  targetName: string;
  contentType: "playlist" | "layout" | "asset";
  contentId: string;
  contentName: string;
  durationSeconds: number;
  startedAt: string;
  expiresAt?: string;
  afterAction: "resume";
  wakeDisplay: boolean;
  stoppedAt?: string;
  stopReason?: string;
};

export type SettingDefinition = {
  key: string;
  category: string;
  type: string;
  title: string;
  description?: string;
  default: unknown;
  min?: number;
  max?: number;
  allowed?: string[];
  scope: "organization" | "policy" | "preference";
  sensitive: boolean;
  restartRequired: boolean;
  immediate: boolean;
  futureOnly: boolean;
};
export type SettingsDocument = {
  schemaVersion: number;
  revision: number;
  values: Record<string, unknown>;
  definitions: SettingDefinition[];
  updatedAt: string;
};
/** Versioned settings export file: organization document plus group and screen policies. */
export type SettingsExportDocument = {
  /** Only version 1 is accepted; isSettingsExportDocument checks it. */
  schemaVersion: 1;
  exportedAt: string;
  tilecastVersion: string;
  organization: SettingsDocument;
  groupPolicies: Record<string, unknown>[];
  screenPolicies?: Record<string, unknown>[];
};
export type PolicyDocument = {
  schemaVersion: number;
  revision: number;
  priority?: number;
  values: Record<string, unknown>;
  updatedAt?: string;
};
export type EffectivePolicy = {
  values: Record<string, { value: unknown; source: string; sourceId?: string }>;
  organizationRevision: number;
  groupRevisions: Record<string, number>;
  screenRevision: number;
  configRevision: number;
  hash: string;
};
/** Actions the system-maintenance endpoint accepts. The server rejects anything else. */
export type MaintenanceAction =
  | "expired-upload-cleanup"
  | "completed-command-cleanup"
  | "retention-cleanup"
  | "reconcile-config"
  | "validate-media";

export type SystemStatus = {
  tilecastVersion: string;
  channel: "stable" | "beta" | "development";
  buildCommit: string;
  buildDate: string;
  uptimeSeconds: number;
  goVersion: string;
  database: {
    status: string;
    migrationVersion: string;
    postgresVersion: string;
  };
  media: Record<string, unknown>;
  activeProcessingJobs: number;
  pendingCommands: number;
  connectedScreens: number;
  serverTimezone: string;
  deployment: Record<string, unknown>;
};
export type SystemIdentity = {
  product: string;
  installationId: string;
  organizationName: string;
  apiVersion: string;
  pairingEnabled: boolean;
};
export type BackupComponent = {
  name: string;
  fileCount: number;
  totalBytes: number;
};
export type BackupArchive = {
  id: string;
  fileName: string;
  kind: string;
  status: string;
  sizeBytes: number;
  archiveSha256: string;
  tilecastVersion: string;
  schemaVersion: number;
  installationId: string;
  organizationName: string;
  components: BackupComponent[];
  verification: string;
  verifiedAt?: string;
  createdAt: string;
};
export type BackupJob = {
  id: string;
  kind: "backup" | "verify" | "restore";
  trigger: string;
  archiveId?: string;
  status: string;
  phase: string;
  progressPercent: number;
  errorCode?: string;
  errorMessage?: string;
  createdAt: string;
  completedAt?: string;
};
export type BackupScheduleState = {
  lastRunAt?: string;
  nextRunAt?: string;
};
export type BackupList = {
  backups: BackupArchive[];
  currentJob?: BackupJob | null;
  recentJobs: BackupJob[];
  lastSuccessful?: BackupArchive | null;
  schedule: BackupScheduleState;
};
export type BackupRestorePlan = {
  archive: BackupArchive;
  organizationName: string;
  installationId: string;
  tilecastVersion: string;
  /** Build that wrote the archive; empty on archives predating build identity. */
  serverChannel?: string;
  buildCommit?: string;
  buildDate?: string;
  schemaVersion: number;
  createdAt: string;
  sizeBytes: number;
  components: BackupComponent[];
  identityMismatch: boolean;
  currentInstallationId: string;
  /** Plugin secrets the archive holds and whether this server can read them. */
  pluginSecrets?: {
    requiredKekIds: string[];
    missingKekIds: string[];
    unreadable: {
      pluginId: string;
      ownerType: "organization" | "instance" | "screen";
      settingKey: string;
      kekId: string;
      count: number;
    }[];
  };
};
/** The plugin secret key status: key IDs and counts, never key material. */
export type PluginSecretStatus = {
  currentKekId: string;
  kekIds: string[];
  exportAcknowledged: boolean;
  secrets: number;
  pendingMigration: number;
  unreadable: number;
};
export type ScreenGroup = {
  id: string;
  name: string;
  description: string;
  /** Added by the Display Groups migration; old servers are normalized to Mirror. */
  displayMode: "mirror" | "span";
  playlistId?: string;
  playlistName?: string;
  layoutId?: string;
  layoutName?: string;
  presentationType?: "playlist" | "layout";
  presentationGatewayScreenId?: string;
  playbackEpoch: string;
  membershipCount: number;
  screens: { id: string; name: string; location: string }[];
  createdAt: string;
  updatedAt: string;
};
export type SpanPanel = {
  screenId: string;
  screenName?: string;
  order: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
  bezelLeft: number;
  bezelTop: number;
  bezelRight: number;
  bezelBottom: number;
};
export type SpanStatus = {
  groupId: string;
  displayMode: "mirror" | "span";
  geometry: {
    canvas: { width: number; height: number };
    panels: SpanPanel[];
  };
  preparations: {
    id: string;
    screenId: string;
    sourceAssetId: string;
    sourceVariantId: string;
    status: "queued" | "processing" | "ready" | "failed";
    progress?: number;
    width?: number;
    height?: number;
    durationSeconds?: number;
    frameRate?: number;
    errorCode?: string;
    errorMessage?: string;
    updatedAt: string;
  }[];
};
export type DisplayControlGroupScreen = {
  screenId: string;
  name: string;
  provider: string;
  capabilities: Record<string, string>;
  supported: boolean;
  eligible: boolean;
  reason?: string;
};
export type DisplayControlGroupPreview = {
  groupId: string;
  groupName: string;
  commandType:
    | "display_power_on"
    | "display_power_off"
    | "display_mute"
    | "display_unmute";
  selectedCount: number;
  supportedCount: number;
  unsupportedCount: number;
  eligibleCount: number;
  fingerprint: string;
  screens: DisplayControlGroupScreen[];
};
export type DisplayControlGroupApplyResult = {
  groupId: string;
  commandType: DisplayControlGroupPreview["commandType"];
  selectedCount: number;
  supportedCount: number;
  queuedCount: number;
  failedCount: number;
  unsupportedCount: number;
  results: {
    screenId: string;
    name: string;
    state: "queued" | "skipped" | "failed";
    reason?: string;
    id?: string;
  }[];
};
export type ScreenGroupList = {
  items: ScreenGroup[];
  total: number;
  page: number;
  pageSize: number;
};

export type PluginRequirement = {
  kind: string;
  label: string;
  description?: string;
};

export type PluginAttention = {
  code: string;
  message: string;
};

/**
 * One release-owned plugin joined with this installation's state. Installed,
 * configured, and active are separate questions; a plugin is never "enabled"
 * merely by being installed.
 */
export type PluginSummary = {
  id: string;
  version: number;
  name: string;
  description: string;
  category: string;
  icon: string;
  managementPath: string;
  instanceNounSingular: string;
  instanceNounPlural: string;
  requirements: PluginRequirement[];
  capabilities: string[];
  documentation?: string;
  installed: boolean;
  installable: boolean;
  configured: boolean;
  active: boolean;
  instanceCount: number;
  attention: PluginAttention[];
  /** Outbound connections a Plugin Manifest API 3 plugin declares. */
  connections?: PluginConnectionReview[];
  /** Feeds a Plugin Manifest API 3 plugin publishes as Data Sources. */
  feeds?: PluginFeedReview[];
  /** Server events a Plugin Manifest API 3 plugin publishes and receives. */
  events?: PluginEventReview;
  webhooks?: PluginWebhookReview[];
  /** Notification channels and Content Health checks the plugin provides. */
  providers?: PluginProviderReview;
  /** Server services a Plugin Manifest API 3 plugin declares. */
  services?: PackageServiceGrant[];
  /** Plugin capabilities a Plugin Manifest API 3 plugin declares. */
  accessCapabilities?: PluginCapabilityReview[];
  /** Custom roles that still hold a capability of a plugin not installed. */
  capabilityHolders?: PluginCapabilityHolder[];
};

export type PluginCapabilityReview =
  import("@tilecast/api-schema/generated/openapi").components["schemas"]["PluginCapabilityReview"];
export type PluginCapabilityHolder =
  import("@tilecast/api-schema/generated/openapi").components["schemas"]["PluginCapabilityHolder"];

export type PluginEventReview =
  import("@tilecast/api-schema/generated/openapi").components["schemas"]["PluginEventReview"];
export type PluginProviderReview =
  import("@tilecast/api-schema/generated/openapi").components["schemas"]["PluginProviderReview"];
export type PluginWebhookReview =
  import("@tilecast/api-schema/generated/openapi").components["schemas"]["PluginWebhookReview"];

export type PluginFeedReview =
  import("@tilecast/api-schema/generated/openapi").components["schemas"]["PluginFeedReview"];

export type PluginConnectionReview =
  import("@tilecast/api-schema/generated/openapi").components["schemas"]["PluginConnectionReview"];

export type UnsupportedPluginInstallation = {
  pluginId: string;
  installedAt: string;
  /** An earlier release shipped this plugin and this release removed it. */
  retired?: boolean;
};

export type PluginCatalog = {
  items: PluginSummary[];
  unsupportedInstallations: UnsupportedPluginInstallation[];
};

/**
 * Where a store entry comes from. "included" entries are compiled into the
 * release; "marketplace" entries come from the official catalog and carry
 * its catalog ID. Custom sources join later with a repository. Clients
 * must tolerate kinds they do not know.
 */
export type PluginStoreSource = {
  kind: string;
  catalogId?: string;
  repository?: string;
};

/** One published version in a marketplace plugin's history. */
export type PluginStoreRelease = {
  version: string;
  publishedAt?: string;
  tilecastRange: string;
  compatible: boolean;
  url: string;
};

/**
 * One marketplace listing joined with this installation's state: the newest
 * version this server supports, whether it supports any, and whether an
 * update is available.
 */
export type PluginStoreMarketplace = {
  version: string;
  name: string;
  description?: string;
  /** Optional plain text for the listing page; never markup. */
  longDescription?: string;
  publisherId: string;
  publisherName: string;
  license?: string;
  tilecastRange: string;
  digest: string;
  repository: string;
  documentation?: string;
  issues?: string;
  categories?: string[];
  featured?: boolean;
  artwork?: PluginStoreArtwork;
  compatible: boolean;
  installed: boolean;
  installedVersion?: string;
  updateAvailable: boolean;
  /** Every published version, newest first. Absent until the server has read them. */
  releases?: PluginStoreRelease[];
};

/**
 * Presentation artwork a marketplace listing or an included plugin
 * declares, as Tilecast Server paths. Studio loads images only from these paths, never from the
 * addresses the catalog names. Artwork never affects identity, trust, or
 * install, and any image may fail to load.
 */
export type PluginStoreArtwork = {
  iconUrl?: string;
  screenshots?: PluginStoreScreenshot[];
};

export type PluginStoreScreenshot = {
  url: string;
  /** Text that describes the screenshot. */
  alt: string;
};

/**
 * The cached catalog behind marketplace entries: when it last refreshed,
 * whether it serves last-known-good data after a failed refresh, and the
 * last refresh error, if any.
 */
export type PluginMarketplaceStatus = {
  lastFetchedAt?: string;
  stale: boolean;
  error?: string;
};

/**
 * One custom-repository package joined with this installation's state.
 * Carries no update flag: freshness needs a live re-resolution through
 * an update check.
 */
export type PluginStoreCustom = {
  version: string;
  name: string;
  description?: string;
  publisherId: string;
  publisherName: string;
  license?: string;
  tilecastRange: string;
  digest: string;
  compatible: boolean;
  installed: boolean;
  installedVersion?: string;
};

/**
 * Presentation of an included plugin, from the release's own Store
 * metadata: who builds it, an optional longer description, and artwork as
 * Tilecast Server paths. It never affects identity, installation,
 * capabilities, requirements, or trust.
 */
export type PluginStoreIncluded = {
  publisherName: string;
  /** An https address for the publisher, when the release names one. */
  publisherUrl?: string;
  /** Optional plain text for the detail page; never markup. */
  longDescription?: string;
  artwork?: PluginStoreArtwork;
};

/**
 * One normalized plugin-store row: the package identity and provenance
 * every source shares, plus the source-owned detail. Exactly one of
 * plugin, marketplace, and custom is present; an included plugin also
 * carries its presentation in `included`.
 */
export type PluginStoreEntry = {
  packageId: string;
  source: PluginStoreSource;
  plugin?: PluginSummary;
  included?: PluginStoreIncluded;
  marketplace?: PluginStoreMarketplace;
  custom?: PluginStoreCustom;
};

export type PluginStore = {
  items: PluginStoreEntry[];
  marketplace: PluginMarketplaceStatus;
  unsupportedInstallations: UnsupportedPluginInstallation[];
};

/** The human-readable face of an installed or resolved package manifest. */
export type PackageManifestSummary = {
  name: string;
  description: string;
  publisherId: string;
  publisherName: string;
  license: string;
  tilecastRange: string;
};

/** One activated contribution: kind, package-qualified ID, package path. */
export type PackageContribution = {
  kind: string;
  id: string;
  path: string;
};

/** The external server behavior module of a manifest version 2 package. */
export type PackageRuntime = {
  module: string;
};

/**
 * Bounded capability requests from a manifest version 2 package. Every
 * entry is a request the host reviews before installation; nothing here
 * grants itself.
 */
/**
 * Where a service operation may run: `studio` acts for the signed-in person;
 * `background` and `system` run without one, under the installation-wide
 * access the grant approves. The vocabulary may grow, so Studio treats an
 * unknown value as a string it does not describe.
 */
export type ServiceInvocationContext = string;

export type PackageServiceOperation = {
  name: string;
  title: string;
  description: string;
  mutating: boolean;
  contexts?: ServiceInvocationContext[];
};

/**
 * One Server service grant with registry-resolved display metadata. Packages
 * and Plugin Manifest API 3 plugins share this shape.
 */
export type PackageServiceGrant = {
  id: string;
  version: number;
  name: string;
  description: string;
  category: string;
  contexts?: ServiceInvocationContext[];
  operations: PackageServiceOperation[];
};

export type PackageCapabilities = {
  network?: { hosts: string[] };
  background?: { jobs: { id: string; intervalMinutes: number }[] };
  realtime?: { jobs: { id: string; intervalSeconds: number }[] };
  storage?: boolean;
  studioUI?: { entry: string };
  services?: PackageServiceGrant[];
  connections?: PackageConnectionReview[];
};

/**
 * One connection a manifest version 5 package declares: fixed HTTPS hosts,
 * the methods it may send, and its bounds. Tilecast adds the credentials
 * from the package's settings; package code never reads them.
 */
export type PackageConnectionReview = {
  id: string;
  title: string;
  description?: string;
  hosts: string[];
  methods: ("GET" | "HEAD")[];
  maxResponseBytes: number;
  timeoutSeconds: number;
};

/**
 * The organization settings fields of a manifest version 5 package, in the
 * package profile of `@tilecast/config-schema`. The Server validated them
 * when the package was installed.
 */
export type PackageSettings = {
  organization: Record<string, unknown>[];
};

/** One Data Source that a manifest version 6 package publishes. */
export type PackageFeed = {
  id: string;
  title: string;
  description?: string;
  /** The Data Source provider ID, `<package id>.<feed id>`. */
  provider: string;
  expectedRefreshSeconds: number;
  fields: { key: string; label: string; type: string }[];
};

/** One declared package background job with the scheduler cursor. */
export type PackageJob = {
  jobId: string;
  intervalMinutes: number;
  intervalSeconds?: number;
  kind?: "ordinary" | "realtime";
  nextRunAt: string;
  lastRunAt?: string;
  lastStatus: string;
  lastError: string;
  consecutiveFailures: number;
};

/** The guest answer to one Studio UI bridge call. */
export type StudioBridgeAnswer = {
  status: number;
  output: string;
};

/** The custom repository binding behind an installed custom package. */
export type PackageSourceBinding = {
  owner: string;
  name: string;
  repositoryUrl: string;
  resolvedDigest: string;
  resolvedAt: string;
  addedAt: string;
};

/**
 * One installed extension package with its contributions and, for custom
 * packages, the repository binding.
 */
export type InstalledPackage = {
  packageId: string;
  version: string;
  manifest: PackageManifestSummary;
  digest: string;
  sourceKind: string;
  sourceReference: string;
  registryReference: string;
  signerIdentity?: string;
  trust: string;
  installedAt: string;
  installedBy: string | null;
  activatedAt: string;
  hasRollback: boolean;
  contributions: PackageContribution[];
  runtime?: PackageRuntime;
  capabilities?: PackageCapabilities;
  settings?: PackageSettings;
  feeds?: PackageFeed[];
  source?: PackageSourceBinding;
};

/**
 * The install review for a resolved repository: identity, version,
 * provenance, and installed state. Resolving persists nothing.
 */
export type GitHubInstallReview = {
  packageId: string;
  version: string;
  manifest: PackageManifestSummary;
  compatible: boolean;
  /** id is the package-qualified identity, present on update checks. */
  contributions: {
    type: string;
    path: string;
    id?: string;
    playerRuntime?: {
      surfaces: (
        | "strip.top"
        | "strip.bottom"
        | "corner.top-left"
        | "corner.top-right"
        | "corner.bottom-left"
        | "corner.bottom-right"
        | "overlay"
      )[];
      tier: "emergency" | "live" | "scheduled" | "ambient";
    };
  }[];
  runtime?: PackageRuntime;
  capabilities?: PackageCapabilities;
  settings?: PackageSettings;
  feeds?: PackageFeed[];
  digest: string;
  registry: string;
  releaseTag: string;
  releaseName?: string;
  publishedAt?: string;
  owner: string;
  repo: string;
  repositoryUrl: string;
  signer?: string;
  trust: string;
  installed: boolean;
  installedVersion?: string;
};

/**
 * The latest artifact for an installed package, resolved without
 * activating anything. latest is present when available.
 */
export type PackageUpdateCheck = {
  installed: InstalledPackage;
  available: boolean;
  upToDate: boolean;
  lastChecked: string;
  latest?: GitHubInstallReview;
  /** What the update hands from the legacy managed presentation to a feed. */
  adoption?: PackageAdoptionPlan;
};

/**
 * The legacy managed presentation that an update hands to a feed. Applying
 * the update needs the operator's confirmation; blocked names the screens
 * whose Player cannot remove the feed's data when it expires.
 */
export type PackageAdoptionPlan = {
  feed: string;
  feedTitle: string;
  dataSource: { id: string; name: string };
  widget: { id: string; name: string };
  playlist: { id: string; name: string };
  uses: number;
  blocked: string[];
};

export type PackageUpdateResult = {
  package: InstalledPackage;
  updated: boolean;
};

export type PluginInUseResource = {
  kind: string;
  count: number;
  label: string;
  /** How the operator resolves it: delete it, switch it off, or wait. */
  resolution: "delete" | "disable" | "wait";
};

export type DependencyNodeType =
  | "data_source"
  | "asset"
  | "widget"
  | "layout"
  | "playlist"
  | "campaign"
  | "schedule"
  | "screen_group"
  | "screen";

export type DependencyNode = {
  id: string;
  type: DependencyNodeType;
  name: string;
};

export type DependencyEdge = {
  fromType: DependencyNodeType;
  fromId: string;
  toType: DependencyNodeType;
  toId: string;
  relationship: string;
};

export type DependencyGraph = {
  nodes: DependencyNode[];
  edges: DependencyEdge[];
};

export type PluginTargetScope = "all" | "screens" | "sync_groups" | "locations";

export type PluginTargeting = {
  targetScope: PluginTargetScope;
  targetIds: string[];
};

/** A target kind that Studio can choose and a schedule request accepts. */
export type ScheduleTargetType = "screen" | "group" | "location";
export type ScheduleTarget = {
  type: ScheduleTargetType;
  id: string;
  name?: string;
};
/**
 * A target of a saved schedule. The contract keeps `type` an open string so a
 * new target kind stays additive for API clients.
 */
export type SavedScheduleTarget = components["schemas"]["ScheduleTarget"];
export type DisplayControlAction = {
  type:
    | "display_power_on"
    | "display_power_off"
    | "display_set_input"
    | "display_set_volume"
    | "display_mute"
    | "display_unmute"
    | "display_set_brightness";
  input?: string;
  volume?: number;
  brightness?: number;
};
export type Schedule = {
  id: string;
  name: string;
  description: string;
  playlistId?: string;
  playlistName: string;
  layoutId?: string;
  layoutName?: string;
  presentationType: "playlist" | "layout" | "display_control";
  type: "one_time" | "weekly";
  timezone: string;
  priority: number;
  specificity: number;
  enabled: boolean;
  startDate?: string;
  endDate?: string;
  oneTimeStart?: string;
  oneTimeEnd?: string;
  dailyStart?: string;
  dailyEnd?: string;
  daysOfWeek: number[];
  displayAction?: DisplayControlAction;
  targets: SavedScheduleTarget[];
  createdAt: string;
  updatedAt: string;
};
export type ScheduleInput = Omit<
  Schedule,
  | "id"
  | "playlistName"
  | "layoutName"
  | "presentationType"
  | "specificity"
  | "createdAt"
  | "updatedAt"
  | "targets"
> & { targets: ScheduleTarget[] };
export type ScheduleList = {
  items: Schedule[];
  total: number;
  page: number;
  pageSize: number;
  defaultTimezone: string;
};
/** The server's next-occurrence check of a draft schedule, from the contract. */
export type SchedulePreflight = components["schemas"]["SchedulePreflight"];
export type SchedulePreflightIssue =
  components["schemas"]["SchedulePreflightIssue"];
export type SchedulePreflightCompetitor =
  components["schemas"]["SchedulePreflightCompetitor"];
export type SchedulePreflightScreen =
  components["schemas"]["SchedulePreflightScreen"];
export type ScheduleSort = "updated" | "name" | "priority";
/**
 * What the Schedules library asks the server for. Empty strings mean "any" and
 * are never sent, so every facet and the sort stay optional on the wire.
 */
export type ScheduleListParams = {
  search: string;
  enabled: "" | "true" | "false";
  type: "" | "weekly" | "one_time";
  presentationType: "" | "playlist" | "layout" | "display_control";
  sort: ScheduleSort;
};
export type SchedulePreview = {
  screenId: string;
  at: string;
  winningSchedule?: Schedule;
  winningPlaylistId?: string;
  directFallbackPlaylistId?: string;
  applicableSchedules: Schedule[];
  nextTransition?: string;
  conflicts: string[];
};

export type PlayerPlatform = "android" | "linux" | "windows";
/**
 * Which player installs a release. `linux` is the operating system of both
 * the Electron Linux Player (`electron-linux`) and Tilecast Edge (`edge`);
 * a deployment reaches only screens of its release's family.
 */
export type PlayerFamily =
  "android" | "electron-linux" | "edge" | "windows" | "browser";
export type PlayerRelease = {
  id: string;
  tag: string;
  platform: PlayerPlatform;
  playerFamily: PlayerFamily;
  /** The CPU architecture of an Edge or Windows release; empty for the other families. */
  architecture: string;
  source: "github" | "upload";
  channel: "stable" | "beta";
  versionCode: number;
  versionName: string;
  minimumSdk: number | null;
  releaseNotes: string;
  publishedAt: string;
  apkSizeBytes: number;
  downloadedBytes: number;
  apkSha256: string;
  signingCertificateSha256: string;
  manifestSignature: string;
  cacheStatus: "missing" | "downloading" | "cached" | "failed";
  verificationStatus: "verified_manifest" | "verified" | "failed";
  verificationError?: string;
  // Deployment history holds a reference to the release, so a release that has
  // ever been deployed can only give up its cached artifact, never its record.
  deploymentCount: number;
  activeDeploymentCount: number;
};
export type PlayerReleaseImport = Pick<
  PlayerRelease,
  | "id"
  | "platform"
  | "playerFamily"
  | "architecture"
  | "source"
  | "versionCode"
  | "versionName"
  | "channel"
  | "apkSizeBytes"
  | "releaseNotes"
  | "cacheStatus"
  | "verificationStatus"
> & { duplicate: boolean };
export type PlayerReleaseList = {
  repository: string;
  lastCheckedAt?: string;
  providerError?: string;
  manifestKeyConfigured: boolean;
  githubAuth: GitHubAuthStatus;
  items: PlayerRelease[];
};
export type GitHubAuthStatus = {
  available: boolean;
  connected: boolean;
  source: "anonymous" | "device" | "environment";
  login?: string;
  canDisconnect: boolean;
};
export type GitHubDeviceStart = {
  flowId: string;
  userCode: string;
  verificationUri: string;
  expiresAt: string;
  pollIntervalSeconds: number;
};
export type GitHubDevicePoll = {
  status: "pending" | "connected" | "denied" | "expired";
  login?: string;
  retryAfterSeconds?: number;
};
/** Deployment modes the update-deployments endpoint accepts. */
export type UpdateDeploymentMode =
  "download_only" | "install_now" | "maintenance_window";

export type UpdateDeploymentSelection = {
  releaseId: string;
  screenIds: string[];
  groupIds: string[];
  allowUncached?: boolean;
};
export type UpdateRecommendation =
  import("@tilecast/api-schema/generated/openapi").components["schemas"]["UpdateRecommendation"];
export type UpdateDeploymentPreview =
  import("@tilecast/api-schema/generated/openapi").components["schemas"]["UpdateDeploymentPreview"];

export type UpdateDeployment = {
  id: string;
  name: string;
  mode: string;
  status: string;
  createdAt: string;
  completedAt?: string | null;
  platform: PlayerPlatform;
  playerFamily?: PlayerFamily;
  architecture?: string;
  versionCode: number;
  versionName: string;
  targetCount: number;
  succeededCount: number;
  failedCount: number;
  waitingForUserCount: number;
  rolloutMode?: string;
  incompatibleCount?: number;
  rolloutPhase?: string;
  canarySize?: number;
  pauseReason?: string;
  lastFailure?: string;
};
export type UpdateDeploymentScreenState =
  | "held"
  | "pending"
  | "offline"
  | "downloading"
  | "downloaded"
  | "verifying"
  | "ready"
  | "waiting_for_permission"
  | "waiting_for_user"
  | "installing"
  | "reconnecting"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "incompatible"
  | "already_current";
export type UpdateDeploymentScreen = {
  screenId: string;
  screenName: string;
  previousVersionCode: number | null;
  expectedVersionCode: number;
  downloadedBytes: number;
  permissionStatus?: string;
  installerStatus?: string;
  state: UpdateDeploymentScreenState;
  safeError?: string;
  updatedAt: string;
  isCanary: boolean;
  downloadStartedAt?: string;
  downloadedAt?: string;
  installStartedAt?: string;
  completedAt?: string;
};
// The detail read repeats the deployment header so a drawer can render without
// the list row, and adds the artifact size that turns reported bytes into a
// download percentage.
export type UpdateDeploymentDetail = {
  id: string;
  name: string;
  mode: string;
  status: string;
  createdAt: string;
  completedAt?: string | null;
  platform: PlayerPlatform;
  playerFamily?: PlayerFamily;
  architecture?: string;
  versionCode: number;
  versionName: string;
  artifactSizeBytes: number;
  rolloutMode: string;
  rolloutPhase: string;
  canarySize: number;
  pauseReason?: string;
  screens: UpdateDeploymentScreen[];
};

export type PairingRequest = {
  id: string;
  status: string;
  createdAt: string;
  expiresAt: string;
  previouslyPaired: boolean;
  existingScreenId?: string;
  existingScreenName?: string;
  hasActiveCredential: boolean;
  credentialReplacementAuthorized: boolean;
  pairingMode?: "new_screen" | "credential_repair" | "hardware_replacement";
  metadata: {
    playerInstallationId: string;
    platform: string;
    manufacturer: string;
    model: string;
    androidVersion: string;
    playerVersion: string;
    screenWidth: number;
    screenHeight: number;
    density: number;
    locale: string;
    timezone: string;
    approximateAddress?: string;
  };
};

export type PlayerHistory = {
  id: string;
  screenId: string;
  credentialId?: string;
  installationId: string;
  platform: string;
  manufacturer: string;
  model: string;
  androidVersion: string;
  playerVersion: string;
  screenWidth: number;
  screenHeight: number;
  density: number;
  locale: string;
  timezone: string;
  pairedAt: string;
  retiredAt?: string;
  retirementReason?: string;
};

export type AssetStatus =
  | "uploading"
  | "uploaded"
  | "queued"
  | "inspecting"
  | "processing"
  | "ready"
  | "failed"
  | "deleting"
  | "deleted";

export type AssetVariant = {
  id: string;
  kind: "original" | "playback" | "thumbnail" | "poster";
  mimeType: string;
  fileSize: number;
  sha256: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
  frameRate?: number;
  videoCodec?: string;
  audioCodec?: string;
  playerCompatible: boolean;
  createdAt: string;
};

export type Asset = {
  id: string;
  name: string;
  description: string;
  type: "image" | "video" | "widget";
  originalFilename: string;
  declaredMimeType: string;
  detectedMimeType: string;
  sha256: string;
  originalSize: number;
  width?: number;
  height?: number;
  durationSeconds?: number;
  frameRate?: number;
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: number;
  metadata: Record<string, unknown>;
  processingStatus: AssetStatus;
  processingProgress?: number;
  errorCode?: string;
  errorMessage?: string;
  creator?: { id: string; name: string };
  createdAt: string;
  updatedAt: string;
  availableFrom?: string;
  expiresAt?: string;
  archivedAt?: string;
  variants: AssetVariant[];
  thumbnailUrl?: string;
  website?: WebsiteConfig;
  widget?: Widget;
  playlistUsage: number;
  // Identified playlists containing this asset. The list endpoint reports only the
  // playlistUsage count; the detail endpoint populates this so Studio can link through.
  /** `plays`: playback uses the item; a tag playlist keeps it but does not. */
  playlistsUsing?: { id: string; name: string; plays: boolean }[];
  /** `plays`: the published revision contains the asset. */
  layoutUsage: {
    id: string;
    name: string;
    published: boolean;
    plays: boolean;
  }[];
  folderId?: string;
  tags: ContentTag[];
  collectionIds: string[];
};
export type ContentFolder = {
  id: string;
  parentId?: string;
  name: string;
  description: string;
  assetCount: number;
  createdAt: string;
  updatedAt: string;
};
export type ContentCollection = {
  id: string;
  name: string;
  description: string;
  assetCount: number;
  createdAt: string;
  updatedAt: string;
};
export type ContentTag = {
  id: string;
  name: string;
  color: string;
  assetCount?: number;
  /** On the tag list: whether the signed-in account may apply the tag. */
  assignable?: boolean;
};
export type BulkOrganizeInput = {
  assetIds: string[];
  setFolder?: boolean;
  folderId?: string;
  addTagIds?: string[];
  removeTagIds?: string[];
  addCollectionIds?: string[];
  removeCollectionIds?: string[];
};
// Legacy provider IDs are the Widgets whose Studio editors and Player renderers predate
// the release-defined content catalog. New release-defined Widgets arrive through the
// catalog at runtime and must NOT be added here; the open `string` member keeps their IDs
// assignable without editing this file.
export type LegacyWidgetProvider =
  | "website"
  | "youtube"
  | "clock"
  | "date"
  | "qrcode"
  | "countdown"
  | "ticker"
  | "menu"
  | "list"
  | "table"
  | "agenda"
  | "metric"
  | "cards"
  | "weather"
  | "spotlight"
  | "stat_grid"
  | "chart"
  | "progress"
  | "timeline"
  | "world_clock";
// WidgetProvider accepts any catalog-provided ID while preserving autocomplete for the
// known legacy IDs. `(string & {})` keeps the legacy literals in editor suggestions.
export type WidgetProvider = LegacyWidgetProvider | (string & {});
export type LegacyDataSourceProvider =
  | "calendar"
  | "rss"
  | "atom"
  | "feed"
  | "json"
  | "csv"
  | "manual"
  | "weather"
  | "transit"
  | "cap_alerts"
  | "air_quality";
export type DataSourceProvider = LegacyDataSourceProvider | (string & {});

export type ContentDefinitionField = {
  key: string;
  label: string;
  /** A Studio translation key for `label`; the literal text is the fallback. */
  labelKey?: string;
  description?: string;
  /** A Studio translation key for `description`. */
  descriptionKey?: string;
  control:
    | "text"
    | "multiline_text"
    | "number"
    | "integer"
    | "boolean"
    | "select"
    | "color"
    | "date"
    | "datetime"
    | "local_datetime"
    | "timezone"
    | "currency_code"
    | "url"
    | "data_source"
    | "data_source_field"
    | "media_asset"
    | "repeating_group"
    | "string_list"
    | "font"
    | "time"
    | "weekdays"
    // Plugin Manifest API 3 only; a Widget schema never carries them.
    | "secret"
    | "connection"
    | "playlist";
  /** Plugin Manifest API 3 only: the field holds personal data. */
  personal?: { retentionDays: number };
  required?: boolean;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  /** On a `text` control: the Server keeps the spaces around the value. */
  preserveWhitespace?: boolean;
  options?: { value: string; label: string; labelKey?: string }[];
  acceptedDataSourceKinds?: string[];
  requiredFields?: Record<string, string>;
  dataSourceFieldTypes?: string[];
  // For a `data_source_field` control: the key of the `data_source` control whose selected
  // source supplies this field list. A definition with exactly one `data_source` field may omit
  // it. Required to disambiguate when a definition references more than one Data Source.
  dataSourceKey?: string;
  /**
   * Authoring hints driving the Widget inspector (docs/widget-authoring.md):
   * section, ordering, conditional visibility, visible-choice and slider
   * presentation, Advanced grouping, and semantic-field suggestion.
   */
  ui?: {
    section?: "data" | "content" | "appearance" | "behavior";
    order?: number;
    visibleWhen?:
      | { key: string; equals?: unknown; notEquals?: unknown }
      | { key: string; equals?: unknown; notEquals?: unknown }[];
    hidden?: boolean;
    styleCard?: boolean;
    slider?: boolean;
    advanced?: boolean;
    semanticRole?: string;
    legacyKeys?: string[];
    typeFallback?: boolean;
    /**
     * On a `data_source` control: what a source must offer before Studio
     * suggests this Widget for it. Each entry is the key of a mapping control
     * that needs a field, or a field key or semantic role of the source.
     * `|` separates names that serve equally well.
     */
    needs?: string[];
    /** An integer stored in seconds that a person enters in whole minutes. */
    inputUnit?: "minutes";
    /**
     * On a `text` control that names a dataset: the key of the `data_source`
     * control whose datasets Studio offers.
     */
    datasetOf?: string;
  };
  mediaTypes?: string[];
  maximumItems?: number;
  itemFields?: ContentDefinitionField[];
};
export type ExtensionSource =
  | { kind: "core" }
  | { kind: "plugin"; pluginId: string }
  | {
      kind: "package";
      packageId: string;
      packageVersion: string;
      digest: string;
    };
export type WidgetDefinition = {
  id: WidgetProvider;
  /** Catalog definition version; distinct from stored configVersion. */
  version: number;
  configVersion?: number;
  /** Manifest API version for component modules; absent for legacy definitions. */
  apiVersion?: number;
  /** Where the definition came from; absent means release-owned core. */
  source?: ExtensionSource;
  /** First-class V2 component for migrated Widgets; absent otherwise. */
  component?: {
    type: string;
    version: number;
    tagName: string;
    entrypoint: string;
    configTemplate: Record<string, unknown>;
    dataSourceFields?: string[];
    empty: "render" | "skip-eligible";
    /** What a visitor can do in the Widget. Absent when it only shows. */
    interaction?: {
      input: ("select" | "scroll" | "text")[];
      events?: {
        name: string;
        label: string;
        /** The configuration field of the source that the item is from. */
        recordSource?: string;
      }[];
    };
  };
  compatibility?: { fallback: "legacy" | "template" | "none" };
  /**
   * Superseded providers stay resolvable for saved content but disappear
   * from new creation once their replacement proves parity.
   */
  deprecation?: {
    deprecated?: boolean;
    replacement?: string;
    message?: string;
  };
  name: string;
  description: string;
  category: string;
  icon: string;
  /** A package Widget's gallery image, served from the verified package. */
  galleryPreview?: { url: string; width: number; height: number };
  kind?: "widget" | "app";
  featured?: boolean;
  keywords?: string[];
  availability?: { enabled?: boolean; reason?: string };
  runtime: "native" | "web";
  configurationSchema: { fields: ContentDefinitionField[] };
  defaultConfiguration: Record<string, unknown>;
  presentationSchemaVersion: number;
  requiredCapabilities: Record<string, number>;
  emptyStateBehavior: string;
  legacyEditor?: boolean;
  requiresManifestV13?: boolean;
  setup?: ContentDefinitionSetup;
  /** A release-owned remote web App: where its address lives. */
  webIntegration?: { urlField: string };
  /** An App that provisions one managed Data Source when it is saved. */
  recipe?: { dataSource: { provider: string; name: string } };
  /** Studio authoring capabilities; they never change playback. */
  authoring?: {
    preview?: {
      time?: boolean;
      /** The pixel geometry the Widget is designed for (authoring only). */
      recommendedFrame?: { width: number; height: number };
    };
  };
};
export type ContentDefinitionSetup = {
  eyebrow?: string;
  tip?: string;
  steps?: string[];
  emptyState?: string;
};
export type DataSourceDefinition = {
  id: DataSourceProvider;
  version: number;
  /** Where the definition came from; absent means release-owned core. */
  source?: ExtensionSource;
  name: string;
  description: string;
  category: string;
  icon: string;
  configurationSchema: { fields: ContentDefinitionField[] };
  defaultConfiguration: Record<string, unknown>;
  outputSchema: {
    kind: "scalar" | "records" | "time_series" | "list" | "object";
    fields: {
      key: string;
      label: string;
      type: string;
      currency?: string;
      currencyConfigKey?: string;
      required?: boolean;
    }[];
  };
  adapterId: string;
  refreshBehavior: string;
  attribution?: string;
  legacyEditor?: boolean;
  requiresManifestV13?: boolean;
  setup?: ContentDefinitionSetup;
  /**
   * Superseded providers stay resolvable for saved content but disappear
   * from new creation once their replacement proves parity.
   */
  deprecation?: {
    deprecated?: boolean;
    replacement?: string;
    message?: string;
  };
};
export type ContentDefinitionCatalog = {
  revision: string;
  compilerVersion: string;
  fingerprint: string;
  widgets: WidgetDefinition[];
  dataSources: DataSourceDefinition[];
};
export type ProviderCatalogEntry = {
  id: WidgetProvider | DataSourceProvider;
  role: "widget" | "data_source";
  label: string;
  group: string;
  description: string;
  presentationKind?: "native" | "web";
  capabilities: Record<string, boolean>;
  requiredCapabilities?: Record<string, number>;
  uiHints: Record<string, string>;
};
export type ProviderCatalog = {
  revision: number;
  providers: ProviderCatalogEntry[];
};
/** A presentation binding; the contract owns the wire shape. */
export type PresentationBinding =
  components["schemas"]["CompiledPresentationBinding"];
/** A compiled presentation node; the contract owns the wire shape. */
export type PresentationNode =
  components["schemas"]["CompiledPresentationNode"];
/** A compiled Widget presentation; the contract owns the wire shape. */
export type WidgetPresentation =
  components["schemas"]["CompiledWidgetPresentation"];
export type Widget = {
  provider: WidgetProvider;
  presetId?: WidgetPreset | null;
  configVersion: number;
  authorConfiguration?: Record<string, unknown>;
  managedDataSourceId?: string;
  configuration:
    | WebsiteConfig
    | YouTubeConfig
    | ClockWidgetConfig
    | DateWidgetConfig
    | QRCodeWidgetConfig
    | CountdownWidgetConfig
    | TickerWidgetConfig
    | DisplayWidgetConfig
    | CardsWidgetConfig
    | WeatherWidgetConfig
    | WorldClockWidgetConfig
    | Record<string, unknown>;
};
export type WidgetPreset =
  | "leaderboard"
  | "status_board"
  | "queue_board"
  | "schedule_departures"
  | "opening_hours"
  | "directory";
export type WidgetInput = {
  provider: WidgetProvider;
  presetId?: WidgetPreset;
  /** Destination for a new Widget. Existing Widgets are moved separately. */
  folderId?: string;
  name: string;
  description: string;
  configuration:
    | WebsiteConfigInput
    | YouTubeConfig
    | ClockWidgetConfig
    | DateWidgetConfig
    | QRCodeWidgetConfig
    | CountdownWidgetConfig
    | TickerWidgetConfig
    | DisplayWidgetConfig
    | CardsWidgetConfig
    | WeatherWidgetConfig
    | WorldClockWidgetConfig
    | Record<string, unknown>;
};
export type DataSourceField = {
  key: string;
  label: string;
  type: string;
  currency?: string;
  /**
   * Optional semantic role from the shared vocabulary
   * (docs/widget-authoring.md, Semantic field roles).
   */
  role?: string;
};
export type DataSource = {
  id: string;
  provider: DataSourceProvider;
  name: string;
  description: string;
  configVersion: number;
  configuration:
    | CalendarConfig
    | StructuredSourceConfig
    | ManualSourceConfig
    | WeatherSourceConfig
    | TransitSourceConfig
    | CAPAlertsSourceConfig
    | AirQualitySourceConfig
    | Record<string, unknown>;
  status: string;
  cachedRecordCount: number;
  createdAt: string;
  updatedAt: string;
  creator?: { id: string; name: string };
};
export type DataSourceDataset = components["schemas"]["DataSourceDataset"];
export type DataSourceDetail = {
  id: string;
  provider: DataSourceProvider;
  name: string;
  description: string;
  configVersion: number;
  configuration:
    | CalendarConfig
    | StructuredSourceConfig
    | ManualSourceConfig
    | WeatherSourceConfig
    | TransitSourceConfig
    | CAPAlertsSourceConfig
    | AirQualitySourceConfig
    | Record<string, unknown>;
  creator?: { id: string; name: string };
  createdAt: string;
  updatedAt: string;
  status: string;
  diagnostics: SourceRefreshDiagnostics;
  fields: DataSourceField[];
  /** The named datasets of the stored data, in the order a Widget sees them. */
  datasets?: DataSourceDataset[];
  dateSelection?: DateSelection;
  cachedRecordCount: number;
  widgetUsage: { id: string; name: string; provider: WidgetProvider }[];
  bindingUsage: { layoutId: string; layoutName: string; field: string }[];
};
export type DataSourceInput = {
  provider: DataSourceProvider;
  name: string;
  description: string;
  configuration:
    | CalendarConfig
    | StructuredSourceConfig
    | ManualSourceConfig
    | WeatherSourceConfig
    | TransitSourceConfig
    | CAPAlertsSourceConfig
    | AirQualitySourceConfig
    | Record<string, unknown>;
};
export type DataSourceListResult = {
  items: DataSource[];
  total: number;
  page: number;
  pageSize: number;
};
export type StructuredSourceConfig = {
  url?: string;
  uploadedContent?: string;
  uploaded?: boolean;
  presentation: "list" | "agenda" | "cards" | "ticker";
  maxItems: number;
  /** Stores the pictures of an RSS or Atom feed on the Server for Players. */
  downloadImages?: boolean;
  fields: {
    title: boolean;
    subtitle: boolean;
    date: boolean;
    author: boolean;
    description: boolean;
    image: boolean;
    link: boolean;
  };
  filterKeyword?: string;
  sort: "newest" | "oldest" | "title" | "source";
  mapping?: {
    rootList: string;
    title: string;
    subtitle: string;
    date: string;
    imageUrl: string;
    link: string;
    valueFields?: Record<string, string>;
    // The type of each mapped value, keyed by its label. A Widget field picker offers a
    // field only where its type fits the slot, so a mapped timestamp left as text is a
    // field no time-based Widget can select.
    valueFieldTypes?: Record<string, StructuredValueType>;
  };
  delimiter?: "" | "," | ";" | "\t" | "|";
  filters?: { field: string; operator: "equals" | "contains"; value: string }[];
  refreshIntervalSeconds: number;
  stalenessLimitHours: number;
  emptyState: string;
  dateSelection: DateSelection;
};
export type StructuredValueType =
  "text" | "number" | "date" | "datetime" | "url";
// The fields a connected RSS, Atom, JSON, or CSV Source was found to contain, and what
// each holds. Studio maps display slots to these instead of asking an author to recall
// column names or pointers, and stores the type so a Widget picker can filter on it.
export type StructuredField = {
  key: string;
  label: string;
  samples: string[];
  type: StructuredValueType;
};
export type StructuredInspection = {
  provider: DataSourceProvider;
  fields: StructuredField[];
  rowCount: number;
  delimiter?: string;
  suggested: NonNullable<StructuredSourceConfig["mapping"]>;
  available: StructuredSourceConfig["fields"];
};
export type DateSelection = {
  enabled: boolean;
  dateFormat:
    | "auto"
    | "iso_date"
    | "us_date"
    | "us_short"
    | "day_first_date"
    | "day_first_short"
    | "day_month_name"
    | "rfc3339";
  timezone: string;
  mode:
    "today" | "tomorrow" | "next_available" | "current_week" | "custom_range";
  customStartDate?: string;
  customEndDate?: string;
  excludePast: boolean;
  noMatchBehavior:
    "fallback_text" | "next_available" | "empty" | "hide" | "last_known_good";
  fallbackText?: string;
};
export type ManualColumn = {
  key: string;
  label: string;
  type:
    | "text"
    | "number"
    | "integer"
    | "percent"
    | "currency"
    | "boolean"
    | "date"
    | "datetime"
    | "url";
  currency?: string;
};
export type ManualSourceConfig = {
  columns: ManualColumn[];
  rows: { id: string; values: Record<string, string> }[];
  dateField?: string;
  dateSelection: DateSelection;
};
export type WeatherSourceConfig = {
  locationLabel: string;
  latitude: number;
  longitude: number;
  timezone: string;
  units: "metric" | "imperial";
  forecastDays: number;
  contact: string;
  refreshIntervalSeconds: number;
  stalenessLimitHours: number;
};
export type TransitSourceConfig = {
  staticUrl: string;
  tripUpdatesUrl: string;
  serviceAlertsUrl?: string;
  stopIds: string[];
  routeIds?: string[];
  timezone: string;
  maximumDepartures: number;
  realtimeRefreshSeconds: number;
  staticRefreshHours: number;
  stalenessLimitMinutes: number;
};
export type CAPAlertsSourceConfig = {
  url: string;
  feedMode: "auto" | "cap" | "index";
  preferredLanguage?: string;
  minimumSeverity: "unknown" | "minor" | "moderate" | "severe" | "extreme";
  includeAreaKeywords?: string[];
  excludeAreaKeywords?: string[];
  maximumAlerts: number;
  refreshIntervalSeconds: number;
  stalenessLimitHours: number;
};
export type AirQualitySourceConfig = {
  locationLabel: string;
  latitude: number;
  longitude: number;
  timezone: string;
  aqiStandard?: "us" | "european";
  pollutants: string[];
  forecastHours: number;
  nonCommercialAccepted: boolean;
  refreshIntervalSeconds: number;
  stalenessLimitHours: number;
};
/** Preview of a manual or weather Data Source; the contract owns the shape. */
export type TypedRecordData = components["schemas"]["TypedRecordData"];
/** Preview of a live or definition-backed Data Source: named datasets. */
export type TypedDatasetPayload = components["schemas"]["TypedDatasetPayload"];
export type ClockWidgetConfig = {
  timezone: string;
  format: "locale" | "12" | "24";
  showSeconds: boolean;
  foregroundColor: string;
  backgroundColor: string;
  textScale?: number;
  contentPadding?: number;
  /** Clock V2 appearance (docs/widgets-v2.md). Older Players ignore it. */
  style?: "standard" | "minimal" | "analog";
  showDate?: boolean;
};
export type DateWidgetConfig = {
  timezone: string;
  format: "locale" | "full" | "long" | "medium" | "short";
  foregroundColor: string;
  backgroundColor: string;
  textScale?: number;
  contentPadding?: number;
};
export type QRCodeWidgetConfig = {
  value: string;
  label?: string;
  errorCorrection: "low" | "medium" | "quartile" | "high";
  foregroundColor: string;
  backgroundColor: string;
  textScale?: number;
  contentPadding?: number;
};
export type CountdownWidgetConfig = {
  target: string;
  timezone: string;
  mode: "countdown" | "count_up";
  recurrence: "none" | "daily" | "weekly" | "monthly" | "yearly";
  layout: "stacked" | "horizontal" | "countdown_only";
  label?: string;
  completionText?: string;
  completionAction: "completed_text" | "hide" | "count_up";
  showDays: boolean;
  showHours: boolean;
  showMinutes: boolean;
  showSeconds: boolean;
  foregroundColor: string;
  backgroundColor: string;
  textScale?: number;
  contentPadding?: number;
};
export type TickerWidgetConfig = {
  dataSourceId: string;
  field: string;
  fields?: string[];
  separator: string;
  fieldSeparator?: string;
  direction: "left" | "right";
  emptyState?: string;
  speed: "slow" | "normal" | "fast";
  foregroundColor: string;
  backgroundColor: string;
  textScale?: number;
  contentPadding?: number;
};
export type DisplayWidgetConfig = {
  dataSourceId: string;
  fields: string[];
  maximumItems: number;
  foregroundColor: string;
  backgroundColor: string;
  textScale?: number;
  contentPadding?: number;
  emptyState?: string;
  primaryField?: string;
  secondaryField?: string;
  leadingField?: string;
  trailingField?: string;
  showDividers?: boolean;
  rowSpacing?: "compact" | "comfortable";
  mode?: "single_record" | "records";
  labelField?: string;
  valueField?: string;
  columns?: FieldFormat[];
  showHeader?: boolean;
  alternatingRows?: boolean;
  dateField?: string;
  timeField?: string;
  titleField?: string;
  locationField?: string;
  descriptionField?: string;
  groupByDay?: boolean;
};
export type FieldFormat = {
  field: string;
  label?: string;
  format?:
    | "text"
    | "number"
    | "integer"
    | "percent"
    | "currency"
    | "date-short"
    | "date-long";
  precision?: number;
  prefix?: string;
  suffix?: string;
  alignment?: "left" | "center" | "right";
  width?: number;
};
export type CardsWidgetConfig = {
  dataSourceId: string;
  titleField: string;
  subtitleField?: string;
  bodyField?: string;
  badgeField?: string;
  columns: number;
  maximumItems: number;
  density: "compact" | "comfortable";
  emptyState: string;
  foregroundColor: string;
  backgroundColor: string;
  textScale?: number;
  contentPadding?: number;
};
export type WeatherWidgetConfig = {
  dataSourceId: string;
  showLocation: boolean;
  showCurrent: boolean;
  showHumidity: boolean;
  showWind: boolean;
  showPrecipitation: boolean;
  forecastDays: number;
  foregroundColor: string;
  backgroundColor: string;
  textScale?: number;
  contentPadding?: number;
};
export type WidgetVisualConfig = {
  foregroundColor: string;
  backgroundColor: string;
  textScale?: number;
  contentPadding?: number;
  emptyState?: string;
};
export type WorldClockWidgetConfig = WidgetVisualConfig & {
  zones: { label: string; timezone: string }[];
  format: "locale" | "12" | "24";
  showSeconds: boolean;
  showDate: boolean;
  columns: number;
};
export type StructuredRecord = {
  id: string;
  title: string;
  subtitle?: string;
  date?: string;
  author?: string;
  description?: string;
  imageUrl?: string;
  link?: string;
  values?: Record<string, string>;
};
/** Preview of a feed or document Data Source. */
export type StructuredPreview = components["schemas"]["StructuredPreview"];
export type WebsiteConfig = {
  url: string;
  displayUrl: string;
  allowedHosts: string[];
  javascriptEnabled: boolean;
  domStorageEnabled: boolean;
  cookiePolicy: "disabled" | "first_party" | "first_and_third_party";
  reloadPolicy: "load_once" | "on_each_activation" | "interval";
  refreshIntervalSeconds?: number;
  loadTimeoutSeconds: number;
  zoomPercent: number;
  scrollX: number;
  scrollY: number;
  customUserAgent: string;
  backgroundColor: string;
  failureBehavior: "last_success" | "placeholder" | "fallback_image" | "skip";
  fallbackImageAssetId?: string;
  createdAt: string;
  updatedAt: string;
};
export type WebsiteInput = {
  name: string;
  description: string;
  url: string;
  allowedHosts: string[];
  /** Omitted values use the organization website defaults when authored. */
  javascriptEnabled?: boolean;
  domStorageEnabled?: boolean;
  cookiePolicy?: WebsiteConfig["cookiePolicy"];
  reloadPolicy?: WebsiteConfig["reloadPolicy"];
  refreshIntervalSeconds?: number;
  loadTimeoutSeconds?: number;
  zoomPercent?: number;
  scrollX: number;
  scrollY: number;
  customUserAgent: string;
  backgroundColor: string;
  failureBehavior?: WebsiteConfig["failureBehavior"];
  fallbackImageAssetId?: string;
};
export type WebsiteConfigInput = Omit<
  WebsiteConfig,
  "displayUrl" | "createdAt" | "updatedAt"
>;
export type YouTubeConfig = {
  url: string;
  kind?: "video" | "playlist";
  videoId?: string;
  playlistId?: string;
  startSeconds: number;
  endSeconds?: number;
  loop: boolean;
  muted: boolean;
  volume: number;
  captions: boolean;
  captionLanguage: string;
  controls: boolean;
  failureBehavior: "placeholder" | "fallback_image" | "skip";
  fallbackImageAssetId?: string;
  playlistPlaybackMode: "until_end" | "fixed_duration";
  fixedDurationSeconds?: number;
};
export type CalendarConfig = {
  calendars: { name: string; url: string }[];
  displayMode: "today" | "upcoming" | "this_week" | "agenda";
  maxEvents: number;
  fields: {
    title: boolean;
    startTime: boolean;
    endTime: boolean;
    date: boolean;
    location: boolean;
    descriptionExcerpt: boolean;
  };
  filterKeyword?: string;
  filterCalendars?: string[];
  timezone: string;
  refreshIntervalSeconds: number;
  stalenessLimitHours: number;
  emptyState: string;
};
export type CalendarEvent = {
  id: string;
  calendar: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  descriptionExcerpt?: string;
};
export type SourceRefreshDiagnostics = {
  assetId: string;
  lastSuccessfulRefresh?: string;
  lastAttemptedRefresh?: string;
  httpResultCategory?: string;
  parseStatus: string;
  availableEventCount: number;
  availableItemCount: number;
  usingCachedData: boolean;
  cacheUpdatedAt?: string;
  cacheExpiresAt?: string;
  errorCode?: string;
};
/** Preview of a calendar Data Source: the Player configuration and events. */
export type CalendarPreview = components["schemas"]["CalendarPreview"];
export type WebsiteDiagnostics = {
  assetId: string;
  configuredUrl: string;
  allowedHosts: string[];
  lastSuccessfulLoad?: string;
  lastFailure?: string;
  lastFailureCategory?: string;
  reportingScreens: {
    id: string;
    name: string;
    state: string;
    host?: string;
  }[];
  fallbackImageAssetId?: string;
};

export type AssetList = {
  items: Asset[];
  total: number;
  page: number;
  pageSize: number;
};

export type UploadSession = {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  offset: number;
  status:
    | "pending"
    | "uploading"
    | "finalizing"
    | "finalized"
    | "failed"
    | "expired"
    | "cancelled";
  expiresAt: string;
  assetId?: string;
  uploadEndpoint: string;
  maximumSizeBytes: number;
};

export type NotificationStatus = {
  emailConfigured: boolean;
  emailUnavailableReason: string;
  pendingCount: number;
  recentFailureCount: number;
  hasDeliveryHistory: boolean;
};

export type NotificationCategory =
  "incident" | "content_health" | "backup" | "update";

export type NotificationWebhook = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  categories: NotificationCategory[];
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastError?: string;
  createdAt: string;
};

export type NotificationWebhookCreated = {
  webhook: NotificationWebhook;
  signingSecret: string;
  secretNotice: string;
};

export type NotificationDelivery = {
  id: string;
  eventKey: string;
  category: NotificationCategory;
  severity: "info" | "warning" | "error" | "critical";
  /**
   * email, webhook, or plugin. A plugin delivery's target is
   * <plugin id>:<channel id>. The contract may add channels.
   */
  channel: string;
  target: string;
  subject: string;
  status: "pending" | "sent" | "failed" | "cancelled";
  attempts: number;
  lastError?: string;
  createdAt: string;
  sentAt?: string;
};

export type ContentHealthReport = {
  staleSources: {
    id: string;
    name: string;
    provider: string;
    lastSuccessAt?: string;
    errorCode?: string;
    usingCachedData: boolean;
  }[];
  expiringAssets: {
    id: string;
    name: string;
    expiresAt: string;
    inUse: boolean;
  }[];
  emptyPlaylists: { id: string; name: string; screenCount: number }[];
  unassignedScreens: { id: string; name: string }[];
  thresholds: { staleSourceHours: number; expiringMediaDays: number };
  generatedAt: string;
};

export type BulkAction =
  | "assign_playlist"
  | "assign_layout"
  | "clear_assignment"
  | "set_enabled"
  | "send_command";

export type BulkScreenChange = {
  screenId: string;
  name: string;
  location?: string;
  current: string;
  next: string;
  changes: boolean;
  blocked?: string;
  fromGroup?: string;
  selected: boolean;
  applied?: boolean;
  error?: string;
};

export type BulkPreview = {
  action: BulkAction;
  screens: BulkScreenChange[];
  changeCount: number;
  unchangedCount: number;
  blockedCount: number;
  groupAddedCount: number;
  warnings: string[];
  reversible: boolean;
  undoWindowMinutes: number;
};

export type BulkOperation = {
  id: string;
  action: BulkAction;
  screenCount: number;
  appliedCount: number;
  skippedCount: number;
  failedCount: number;
  results: BulkScreenChange[];
  reversible: boolean;
  undoExpiresAt?: string;
  undoneAt?: string;
  createdAt: string;
};

export type BulkOperationRequest = {
  screenIds: string[];
  action: BulkAction;
  playlistId?: string;
  layoutId?: string;
  enabled?: boolean;
  commandType?: string;
};

export type IntegrationScope = "data_source:write" | "activity:read";

export type IntegrationToken = {
  id: string;
  name: string;
  publicId: string;
  scopes: IntegrationScope[];
  dataSourceIds: string[];
  createdAt: string;
  createdBy?: string;
  expiresAt?: string;
  lastUsedAt?: string;
  revokedAt?: string;
};

export type IntegrationTokenCreated = {
  token: IntegrationToken;
  secret: string;
  notice: string;
};

export type ContentReviewState = "pending" | "approved" | "rejected";

export type ContentReviewItem = {
  contentType: "playlist" | "layout";
  contentId: string;
  name: string;
  revision: number;
  state: ContentReviewState;
  assignedScreens: number;
  updatedAt: string;
  authorName?: string;
  lastNote?: string;
  lastReviewedAt?: string;
  /** The installed extension package that manages this playlist. */
  packageId?: string;
  packageName?: string;
};

export type ContentReviewQueue = {
  required: boolean;
  items: ContentReviewItem[];
};

export type EditorialContentType = "playlist" | "layout" | "campaign";
export type SubmissionStatus =
  | "in_review"
  | "changes_requested"
  | "approved"
  | "scheduled"
  | "published"
  | "superseded"
  | "cancelled"
  | "publication_failed";

/**
 * States the list-submissions filter accepts. The server rejects anything
 * else with invalid_state; `cancelled` is a display-only detail state.
 */
export type SubmissionFilter =
  | ""
  | "in_review"
  | "changes_requested"
  | "approved"
  | "scheduled"
  | "published"
  | "superseded"
  | "publication_failed";

/** An editorial submission; the contract owns the wire shape. */
export type ContentSubmission = components["schemas"]["ContentSubmission"];
export type ContentSubmissionList = {
  policy: "off" | "contributors" | "everyone";
  allowSelfApproval: boolean;
  autoPublishOnApproval: boolean;
  items: ContentSubmission[];
};

export type PublicationHistoryItem = {
  id: string;
  revision: number;
  nativeRevisionId?: string;
  submissionId?: string;
  campaignReleaseId?: string;
  publishedBy?: string;
  publisherName?: string;
  publishedAt: string;
  supersedesPublicationId?: string;
  method:
    | "manual"
    | "automatic_after_approval"
    | "scheduled"
    | "rollback"
    | "migration"
    | "backfill";
  affectedScreenCount: number;
  snapshotSha256?: string;
};

export type CampaignDestination = {
  type: "screen" | "group";
  id: string;
};

export type CampaignBlock = {
  id: string;
  name: string;
  contentType: "playlist" | "layout";
  contentId: string;
  contentRevision?: number;
  priority: number;
  type: "one_time" | "weekly";
  timezone: string;
  startDate?: string;
  endDate?: string;
  oneTimeStart?: string;
  oneTimeEnd?: string;
  dailyStart?: string;
  dailyEnd?: string;
  daysOfWeek?: number[];
  enabled: boolean;
};

export type CampaignSnapshot = {
  name: string;
  description: string;
  ownerId?: string;
  timezone: string;
  campaignStart?: string;
  campaignEnd?: string;
  destinations: CampaignDestination[];
  blocks: CampaignBlock[];
};

export type Campaign = {
  id: string;
  name: string;
  description: string;
  ownerId?: string;
  timezone: string;
  campaignStart?: string;
  campaignEnd?: string;
  destinations: CampaignDestination[];
  draft: CampaignSnapshot;
  draftRevision: number;
  status: string;
  createdAt: string;
  updatedAt: string;
};

export type CampaignList = {
  items: Campaign[];
  total: number;
  page: number;
  pageSize: number;
};

export type CampaignRelease = {
  id: string;
  campaignId: string;
  releaseNumber: number;
  submissionId?: string;
  snapshot: CampaignSnapshot;
  snapshotSha256: string;
  status: SubmissionStatus;
  basedReleaseId?: string;
  publishedBy?: string;
  publishedAt?: string;
  requestedPublicationAt?: string;
  failureReason?: string;
  createdAt: string;
};

export type CampaignPreflight = {
  valid: boolean;
  issues: {
    severity: string;
    code: string;
    message: string;
    blockId?: string;
  }[];
  blockCount: number;
  destinationCount: number;
  screenCount: number;
  locationCount: number;
  previewedScreenCount: number;
  previewScreenLimit: number;
};

export type ScreenScope = {
  type: "location" | "group";
  id: string;
  name?: string;
};

/** all reaches every screen; restricted reaches only the granted ones. */
export type ScreenAccessMode = "all" | "restricted";

export type ScreenAccessInput = {
  mode: ScreenAccessMode;
  scopes?: ScreenScope[];
};

export type ScreenScopes = {
  mode: ScreenAccessMode;
  scopes: ScreenScope[];
  /** False when the account has no policy yet and reaches no screen. */
  configured: boolean;
  /** Deprecated: read mode. */
  wholeFleet: boolean;
};

export type CapabilityGroup =
  | "media"
  | "widgets"
  | "dataSources"
  | "playlists"
  | "layouts"
  | "campaigns"
  | "review"
  | "screens"
  | "schedules"
  | "activity"
  | "plugins"
  | "administration"
  | "plugin";

/** One entry of the server's closed capability vocabulary. */
export type CapabilityDefinition = {
  key: string;
  group: CapabilityGroup;
  requires: string[];
  /** Held only by the built-in Owner role. */
  ownerReserved: boolean;
  /** False for capabilities that administer access itself. */
  delegable: boolean;
  /** Whether the signed-in account may put it in a custom role. */
  grantable: boolean;
  /** The plugin that declares a plugin capability (group "plugin"). */
  plugin?: string;
  /** The plugin's name, for grouping in the role editor. */
  pluginName?: string;
  /** The plugin's own text for a plugin capability. */
  title?: string;
  description?: string;
  /** False while the plugin that declares the key is not installed. */
  active?: boolean;
};

export type Role = {
  key: string;
  name: string;
  description: string;
  builtin: boolean;
  capabilities: string[];
  /**
   * Plugin capabilities the role holds whose plugin is not installed. They
   * grant nothing, and saving the role keeps them.
   */
  inactiveCapabilities: string[];
  /**
   * Active plugin capabilities the role holds that grant nothing because a
   * prerequisite is missing. The editor starts with them selected.
   */
  pendingCapabilities: string[];
  /** Active accounts on the role. */
  userCount: number;
  createdAt: string;
  updatedAt: string;
  /** The signed-in account may change or delete the role. */
  editable: boolean;
  /** The signed-in account may place accounts on the role. */
  assignable: boolean;
};

export type RoleInput = {
  name: string;
  description: string;
  capabilities: string[];
};

export type ContentAccessMode = "all" | "restricted";

export type ContentAccessInput = {
  libraryMode: ContentAccessMode;
  tagMode: ContentAccessMode;
  folderIds?: string[];
  tagIds?: string[];
};

export type ContentGrant = { id: string; name: string; path?: string };

export type UserContentAccess = {
  policy: {
    libraryMode: ContentAccessMode;
    tagMode: ContentAccessMode;
    folders: ContentGrant[];
    tags: ContentGrant[];
    /** False when the account has no policy yet and reaches no content. */
    configured: boolean;
  };
  ownerUnrestricted: boolean;
};

/** The signed-in account's own role, capabilities, and content access. */
export type MyAccess = {
  role: { key: string; name: string; builtin: boolean };
  capabilities: string[];
  content: {
    libraryMode: ContentAccessMode;
    tagMode: ContentAccessMode;
    /** Folders the account may upload into; absent for the whole library. */
    writableFolderIds?: string[];
  };
  /** Screen access. A missing policy reads as restricted with no grants. */
  screens: {
    mode: ScreenAccessMode;
    locationIds: string[];
    groupIds: string[];
  };
};

export type ScreenSnapshot = {
  id: string;
  screenId: string;
  capturedAt: string;
  width: number;
  height: number;
  fileSize: number;
  playerVersion?: string;
  trigger: "scheduled" | "manual";
};

export type ScreenSnapshotList = {
  items: ScreenSnapshot[];
  enabled: boolean;
  retentionDays: number;
  maxPerScreen: number;
  proofNote: string;
};

export type PlaylistRevision = {
  revision: number;
  name: string;
  itemCount: number;
  sourceType: string;
  createdAt: string;
  authorName?: string;
  isCurrent: boolean;
  restorable: boolean;
  missingReferences: number;
};

export type PlaylistRevisionList = {
  items: PlaylistRevision[];
  kept: number;
};

export type PlaylistRestoreResult = {
  restoredFrom: number;
  newRevision: number;
  skippedItems: number;
};

export type FontFace = {
  id: string;
  assetId: string;
  variantId: string;
  style: "normal" | "italic";
  weightMin: number;
  weightMax: number;
  subset: string;
  unicodeRange: string;
  mimeType: string;
  fileSize: number;
  fileUrl: string;
};
export type FontFamily = {
  id: string;
  family: string;
  source: "google" | "upload";
  sourceId: string;
  sourceVersion: string;
  category: string;
  license: string;
  subsets: string[];
  faces: FontFace[];
  totalBytes: number;
  createdAt: string;
  updatedAt: string;
};
export type FontCatalogCategory =
  "sans-serif" | "serif" | "display" | "handwriting" | "monospace" | "icons";
export type FontCatalogEntry = {
  id: string;
  family: string;
  category: string;
  license: string;
  subsets: string[];
  weights: number[];
  styles: string[];
  defaultSubset: string;
  variable: boolean;
};
export type FontCatalogFamily = FontCatalogEntry & {
  version: string;
  weightRange: [number, number] | null;
};
export type FontCatalogPage = {
  families: FontCatalogEntry[];
  total: number;
};
export type GoogleFontImport = {
  sourceId: string;
  subsets?: string[];
  styles?: ("normal" | "italic")[];
  weights?: number[];
};
export type FontUploadResult = {
  family: FontFamily;
  embeddingRestricted: boolean;
};
