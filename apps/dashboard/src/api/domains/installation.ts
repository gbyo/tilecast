/**
 * Installation management: the installation method and health, storage,
 * resource use, configuration ownership, and the Tilecast Managed
 * operations that the Server forwards to the Supervisor. Every type comes
 * from the generated contract. Studio never talks to the Supervisor; it
 * calls these Server routes, which check the Owner role and CSRF.
 */
import type { components } from "@tilecast/api-schema/generated/openapi";
import { apiGet, apiPost, apiPut } from "../transport";

type Schemas = components["schemas"];
export type InstallationStatus = Schemas["InstallationStatus"];
export type ManagedIssue = Schemas["ManagedIssue"];
export type ManagedJob = Schemas["ManagedJob"];
export type ManagedService = Schemas["ManagedService"];
export type ManagedDiagnostics = Schemas["ManagedDiagnostics"];
export type ManagedLogs = Schemas["ManagedLogs"];
export type ManagedEmailView = Schemas["ManagedEmailView"];
export type ManagedEmailSettings = Schemas["ManagedEmailSettings"];
export type ManagedEmailUpdate = Schemas["ManagedEmailUpdate"];
export type ManagedTuningView = Schemas["ManagedTuningView"];
export type ManagedTuningSettings = Schemas["ManagedTuningSettings"];
export type StorageReport = Schemas["StorageReport"];
export type ResourceReport = Schemas["ResourceReport"];
export type ConfigurationReport = Schemas["ConfigurationReport"];
export type ConfigurationSetting = ConfigurationReport["settings"][number];
export type ManagedRestartTarget = Schemas["ManagedRestartRequest"]["service"];
export type ManagedNetwork = Schemas["ManagedNetwork"];
export type ManagedNetworkView = Schemas["ManagedNetworkView"];
export type ManagedNetworkPlan = Schemas["ManagedNetworkPlan"];
export type ManagedNetworkCheck = Schemas["ManagedNetworkCheck"];
export type ManagedNetworkTransaction = Schemas["ManagedNetworkTransaction"];
export type ManagedNetworkRequest = Schemas["ManagedNetworkRequest"];
export type ManagedPasskeyImpact = Schemas["ManagedPasskeyImpact"];
export type ManagedInterfaceReport = Schemas["ManagedInterfaceReport"];
export type RemoteMode = ManagedNetwork["remote"]["mode"];
export type ManagedUpdates = Schemas["ManagedUpdates"];
export type ManagedUpdateCheck = Schemas["ManagedUpdateCheck"];
export type ManagedUpdatePlan = Schemas["ManagedUpdatePlan"];
export type ManagedUpdatePolicy = Schemas["ManagedUpdatePolicy"];
export type ManagedUpdateResult = Schemas["ManagedUpdateResult"];
export type ManagedAvailableRelease = Schemas["ManagedAvailableRelease"];
export type ManagedOffsite = Schemas["ManagedOffsite"];
export type ManagedOffsiteChange = Schemas["ManagedOffsiteChangeRequest"];
export type ManagedBackupDestination = Schemas["ManagedBackupDestination"];
export type ManagedHostKey = Schemas["ManagedHostKey"];
export type ManagedOffsiteSnapshot = Schemas["ManagedOffsiteSnapshot"];

export function getInstallation(options?: {
  signal?: AbortSignal;
}): Promise<InstallationStatus> {
  return apiGet("/api/v1/system/installation", options);
}

export function getStorage(options?: {
  signal?: AbortSignal;
}): Promise<StorageReport> {
  return apiGet("/api/v1/system/storage", options);
}

export function getResources(options?: {
  signal?: AbortSignal;
}): Promise<ResourceReport> {
  return apiGet("/api/v1/system/resources", options);
}

export function getConfiguration(options?: {
  signal?: AbortSignal;
}): Promise<ConfigurationReport> {
  return apiGet("/api/v1/system/configuration", options);
}

export function getManagedDiagnostics(options?: {
  signal?: AbortSignal;
}): Promise<ManagedDiagnostics> {
  return apiGet("/api/v1/system/managed/diagnostics", options);
}

export async function listManagedJobs(
  limit = 20,
  options?: { signal?: AbortSignal },
): Promise<ManagedJob[]> {
  const result = await apiGet("/api/v1/system/managed/jobs", {
    ...options,
    params: { query: { limit } },
  });
  return result.items;
}

export function getManagedJob(
  id: string,
  options?: { signal?: AbortSignal },
): Promise<ManagedJob> {
  return apiGet("/api/v1/system/managed/jobs/{id}", {
    ...options,
    params: { path: { id } },
  });
}

export function getManagedLogs(
  service: "server" | "postgres",
  tail: number,
  options?: { signal?: AbortSignal },
): Promise<ManagedLogs> {
  return apiGet("/api/v1/system/managed/logs", {
    ...options,
    params: { query: { service, tail } },
  });
}

export function repairInstallation(csrfToken: string): Promise<ManagedJob> {
  return apiPost("/api/v1/system/managed/repair", {
    body: { confirm: true },
    csrfToken,
  });
}

export function restartServices(
  service: ManagedRestartTarget,
  csrfToken: string,
): Promise<ManagedJob> {
  return apiPost("/api/v1/system/managed/restart", {
    body: { service, confirm: true },
    csrfToken,
  });
}

export function getManagedEmail(options?: {
  signal?: AbortSignal;
}): Promise<ManagedEmailView> {
  return apiGet("/api/v1/system/managed/email", options);
}

export function updateManagedEmail(
  input: ManagedEmailUpdate,
  csrfToken: string,
): Promise<ManagedJob> {
  return apiPut("/api/v1/system/managed/email", { body: input, csrfToken });
}

export function getManagedTuning(options?: {
  signal?: AbortSignal;
}): Promise<ManagedTuningView> {
  return apiGet("/api/v1/system/managed/tuning", options);
}

export function updateManagedTuning(
  input: ManagedTuningView,
  csrfToken: string,
): Promise<ManagedJob> {
  return apiPut("/api/v1/system/managed/tuning", { body: input, csrfToken });
}

export function getManagedNetwork(options?: {
  signal?: AbortSignal;
}): Promise<ManagedNetworkView> {
  return apiGet("/api/v1/system/managed/network", options);
}

export function getManagedInterfaces(options?: {
  signal?: AbortSignal;
}): Promise<ManagedInterfaceReport> {
  return apiGet("/api/v1/system/managed/network/interfaces", options);
}

/** Validates proposed settings and runs the host checks. Changes nothing. */
export function planManagedNetwork(
  input: ManagedNetworkRequest,
  csrfToken: string,
): Promise<{ plan: ManagedNetworkPlan; passkeys: ManagedPasskeyImpact }> {
  return apiPost("/api/v1/system/managed/network/plan", {
    body: input,
    csrfToken,
  });
}

/** Starts a network change. The token is sent once and never returned. */
export function changeManagedNetwork(
  input: ManagedNetworkRequest,
  csrfToken: string,
): Promise<ManagedJob> {
  return apiPost("/api/v1/system/managed/network/changes", {
    body: { ...input, confirm: true },
    csrfToken,
  });
}

/**
 * Confirms a pending change. The browser sends the Origin of this page,
 * which must be the new Studio address.
 */
export async function confirmManagedNetwork(
  id: string,
  csrfToken: string,
): Promise<void> {
  await apiPost("/api/v1/system/managed/network/transaction/confirm", {
    body: { id },
    csrfToken,
  });
}

export async function cancelManagedNetwork(
  id: string,
  csrfToken: string,
): Promise<void> {
  await apiPost("/api/v1/system/managed/network/transaction/cancel", {
    body: { id },
    csrfToken,
  });
}

export function getManagedUpdates(options?: {
  signal?: AbortSignal;
}): Promise<ManagedUpdates> {
  return apiGet("/api/v1/system/managed/updates", options);
}

/** Refreshes the signed release metadata. Installs nothing. */
export function checkManagedUpdates(
  csrfToken: string,
): Promise<ManagedUpdateCheck> {
  return apiPost("/api/v1/system/managed/updates/check", {
    body: {},
    csrfToken,
  });
}

/** Verifies the selected release and the host. Changes nothing. */
export function planManagedUpdate(
  version: string,
  csrfToken: string,
): Promise<ManagedUpdatePlan> {
  return apiPost("/api/v1/system/managed/updates/plan", {
    body: { version },
    csrfToken,
  });
}

/** Starts a Server update. Studio names only the version. */
export function installManagedUpdate(
  input: { version: string; password: string },
  csrfToken: string,
): Promise<ManagedJob> {
  return apiPost("/api/v1/system/managed/updates/install", {
    body: input,
    csrfToken,
  });
}

export function setManagedUpdatePolicy(
  input: {
    channel: "stable" | "beta";
    pinnedVersion?: string;
    automaticChecks: boolean;
  },
  csrfToken: string,
): Promise<ManagedUpdatePolicy> {
  return apiPut("/api/v1/system/managed/updates/policy", {
    body: input,
    csrfToken,
  });
}

/** Resumes the recovery of an interrupted update. */
export function recoverManagedUpdate(
  input: { password: string },
  csrfToken: string,
): Promise<ManagedJob> {
  return apiPost("/api/v1/system/managed/updates/recover", {
    body: input,
    csrfToken,
  });
}

export function updateManagedSupervisor(
  input: { version: string; password: string },
  csrfToken: string,
): Promise<ManagedJob> {
  return apiPost("/api/v1/system/managed/supervisor-update", {
    body: input,
    csrfToken,
  });
}

export function getManagedRecoveryPoints(options?: {
  signal?: AbortSignal;
}): Promise<ManagedUpdateResult[]> {
  return apiGet("/api/v1/system/managed/backups/recovery-points", options);
}

export function getManagedOffsite(options?: {
  signal?: AbortSignal;
}): Promise<ManagedOffsite> {
  return apiGet("/api/v1/system/managed/backups/offsite", options);
}

/** Configures the destination. Credentials are sent once, never returned. */
export function configureManagedOffsite(
  input: ManagedOffsiteChange,
  csrfToken: string,
): Promise<ManagedJob> {
  return apiPut("/api/v1/system/managed/backups/offsite", {
    body: input,
    csrfToken,
  });
}

/** Reads the host key an SFTP server presents, for the Owner to compare. */
export function scanManagedHostKey(
  input: { host: string; port: number },
  csrfToken: string,
): Promise<ManagedHostKey> {
  return apiPost("/api/v1/system/managed/backups/offsite/host-key", {
    body: input,
    csrfToken,
  });
}

export function copyManagedBackupOffsite(
  archiveId: string,
  csrfToken: string,
): Promise<ManagedJob> {
  return apiPost("/api/v1/system/managed/backups/offsite/copy", {
    body: { archiveId },
    csrfToken,
  });
}

export function checkManagedOffsite(
  full: boolean,
  csrfToken: string,
): Promise<ManagedJob> {
  return apiPost("/api/v1/system/managed/backups/offsite/check", {
    body: { full },
    csrfToken,
  });
}

export function listManagedOffsiteSnapshots(options?: {
  signal?: AbortSignal;
}): Promise<ManagedOffsiteSnapshot[]> {
  return apiGet("/api/v1/system/managed/backups/offsite/snapshots", options);
}

/** Downloads a snapshot into the backup list. Restores nothing. */
export function stageManagedOffsiteSnapshot(
  id: string,
  csrfToken: string,
): Promise<ManagedJob> {
  return apiPost(
    "/api/v1/system/managed/backups/offsite/snapshots/{id}/stage",
    { params: { path: { id } }, body: {}, csrfToken },
  );
}

export function pruneManagedOffsite(csrfToken: string): Promise<ManagedJob> {
  return apiPost("/api/v1/system/managed/backups/offsite/prune", {
    body: {},
    csrfToken,
  });
}

/** Checks the one-time setup code without using it. */
export async function verifySetupCode(setupCode: string): Promise<void> {
  await apiPost("/api/v1/auth/setup/code", { body: { setupCode } });
}
