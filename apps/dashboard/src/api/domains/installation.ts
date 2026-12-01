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

/** Checks the one-time setup code without using it. */
export async function verifySetupCode(setupCode: string): Promise<void> {
  await apiPost("/api/v1/auth/setup/code", { body: { setupCode } });
}
