/**
 * First-run restore of an existing installation on a fresh Tilecast
 * Managed installation. There is no account yet: the setup code opens a
 * recovery session, and every other call sends the session token in the
 * X-Tilecast-Recovery header. The token is held in memory by the caller
 * and never stored. The header also protects these calls from cross-site
 * requests, which cannot set it.
 */
import type { components } from "@tilecast/api-schema/generated/openapi";
import { apiDelete, apiGet, apiPost, apiPut } from "../transport";

type Schemas = components["schemas"];
export type RecoverySession = Schemas["RecoverySession"];
export type RecoveryArchive = Schemas["RecoveryArchive"];
export type RecoverableInstallation = Schemas["RecoverableInstallation"];
export type RecoveryRepositoryRequest = Schemas["RecoveryRepositoryRequest"];
export type RecoveryRestoreRequest = Schemas["RecoveryRestoreRequest"];

const RECOVERY_HEADER = "X-Tilecast-Recovery";

function session(token: string, signal?: AbortSignal) {
  return { signal, headers: { [RECOVERY_HEADER]: token } };
}

export function openRecoverySession(
  setupCode: string,
): Promise<RecoverySession> {
  return apiPost("/api/v1/setup/recovery/session", { body: { setupCode } });
}

export function endRecoverySession(token: string): Promise<unknown> {
  return apiDelete("/api/v1/setup/recovery/session", session(token));
}

export function listRecoveryArchives(
  token: string,
  options?: { signal?: AbortSignal },
): Promise<RecoveryArchive[]> {
  return apiGet(
    "/api/v1/setup/recovery/archives",
    session(token, options?.signal),
  );
}

export function getRecoveryOffsite(
  token: string,
  options?: { signal?: AbortSignal },
) {
  return apiGet(
    "/api/v1/setup/recovery/offsite",
    session(token, options?.signal),
  );
}

export function connectRecoveryRepository(
  token: string,
  body: RecoveryRepositoryRequest,
) {
  return apiPut("/api/v1/setup/recovery/offsite", {
    ...session(token),
    body,
  });
}

export function scanRecoveryHostKey(
  token: string,
  body: { host: string; port: number },
) {
  return apiPost("/api/v1/setup/recovery/offsite/host-key", {
    ...session(token),
    body,
  });
}

export function listRecoverableInstallations(
  token: string,
  options?: { signal?: AbortSignal },
): Promise<RecoverableInstallation[]> {
  return apiGet(
    "/api/v1/setup/recovery/installations",
    session(token, options?.signal),
  );
}

export function restoreInstallation(
  token: string,
  body: RecoveryRestoreRequest,
) {
  return apiPost("/api/v1/setup/recovery/restore", {
    ...session(token),
    body,
  });
}

export function getRecoveryJob(
  token: string,
  id: string,
  options?: { signal?: AbortSignal },
) {
  return apiGet("/api/v1/setup/recovery/jobs/{id}", {
    ...session(token, options?.signal),
    params: { path: { id } },
  });
}
