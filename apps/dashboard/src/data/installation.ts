import { queryOptions } from "@tanstack/react-query";
import { ApiError } from "../api/errors";
import {
  getConfiguration,
  getInstallation,
  getManagedDiagnostics,
  getManagedEmail,
  getManagedTuning,
  getManagedOffsite,
  getManagedRecoveryPoints,
  getManagedUpdates,
  listManagedOffsiteSnapshots,
  getManagedInterfaces,
  getManagedNetwork,
  getManagedJob,
  getManagedLogs,
  getResources,
  getStorage,
  listManagedJobs,
  type InstallationStatus,
  type ManagedJob,
} from "../api/domains/installation";

export const installationKeys = {
  all: ["installation"] as const,
  status: ["installation", "status"] as const,
  storage: ["installation", "storage"] as const,
  resources: ["installation", "resources"] as const,
  configuration: ["installation", "configuration"] as const,
  diagnostics: ["installation", "diagnostics"] as const,
  jobs: ["installation", "jobs"] as const,
  job: (id: string) => ["installation", "jobs", id] as const,
  logs: (service: string, tail: number) =>
    ["installation", "logs", service, tail] as const,
  email: ["installation", "email"] as const,
  tuning: ["installation", "tuning"] as const,
  network: ["installation", "network"] as const,
  interfaces: ["installation", "network", "interfaces"] as const,
  cloudflareAuthorization: [
    "installation",
    "network",
    "cloudflare-authorization",
  ] as const,
  updates: ["installation", "updates"] as const,
  offsite: ["installation", "offsite"] as const,
  snapshots: ["installation", "offsite", "snapshots"] as const,
  recoveryPoints: ["installation", "recovery-points"] as const,
};

/** Job states after which nothing changes. */
export function jobFinished(job: Pick<ManagedJob, "status"> | undefined) {
  return (
    job?.status === "succeeded" ||
    job?.status === "failed" ||
    job?.status === "interrupted"
  );
}

/** A posted job stays busy until a final result or a non-reconnecting error. */
export function jobBusy(
  id: string | undefined,
  job: ManagedJob | undefined,
  error: unknown,
) {
  return (
    id !== undefined && !jobFinished(job) && (!error || isReconnecting(error))
  );
}

/**
 * The Server itself is unreachable, usually because a maintenance job is
 * restarting it. Studio says it is reconnecting instead of failing. A
 * Supervisor that is away is a different state: the Server answers it.
 */
export function isReconnecting(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.code === "network_error") return true;
  if (error.status === 502 || error.status === 504) return true;
  return (
    error.status === 503 &&
    !error.code.startsWith("supervisor_") &&
    error.code !== "container_runtime_unavailable" &&
    error.code !== "database_unavailable"
  );
}

/** Errors that a later request may not repeat. */
function retryable(failureCount: number, error: unknown) {
  return isReconnecting(error) && failureCount < 2;
}

function statusInterval(
  status: InstallationStatus | undefined,
  error: unknown,
) {
  if (isReconnecting(error)) return 3_000;
  if (!status) return 15_000;
  if (status.maintenance) return 2_000;
  if (status.connection && status.connection.state !== "connected")
    return 10_000;
  return 30_000;
}

/** An automatic Cloudflare setup that is still changing. */
export function cloudflareBusy(
  operation: { phase: string } | undefined,
): boolean {
  return (
    operation?.phase === "provisioning" ||
    operation?.phase === "applying" ||
    operation?.phase === "cleaning"
  );
}

export const installationQueries = {
  status: () =>
    queryOptions({
      queryKey: installationKeys.status,
      queryFn: ({ signal }) => getInstallation({ signal }),
      retry: retryable,
      refetchInterval: (query) =>
        statusInterval(query.state.data, query.state.error),
    }),
  storage: () =>
    queryOptions({
      queryKey: installationKeys.storage,
      queryFn: ({ signal }) => getStorage({ signal }),
      staleTime: 60_000,
      retry: retryable,
    }),
  resources: () =>
    queryOptions({
      queryKey: installationKeys.resources,
      queryFn: ({ signal }) => getResources({ signal }),
      // The container runtime samples for about a second per request.
      refetchInterval: 15_000,
      retry: retryable,
    }),
  configuration: () =>
    queryOptions({
      queryKey: installationKeys.configuration,
      queryFn: ({ signal }) => getConfiguration({ signal }),
      staleTime: 60_000,
      retry: retryable,
    }),
  diagnostics: () =>
    queryOptions({
      queryKey: installationKeys.diagnostics,
      queryFn: ({ signal }) => getManagedDiagnostics({ signal }),
      staleTime: 30_000,
      retry: false,
    }),
  jobs: (active: boolean) =>
    queryOptions({
      queryKey: installationKeys.jobs,
      queryFn: ({ signal }) => listManagedJobs(20, { signal }),
      refetchInterval: active ? 3_000 : 30_000,
      retry: retryable,
    }),
  job: (id: string) =>
    queryOptions({
      queryKey: installationKeys.job(id),
      queryFn: ({ signal }) => getManagedJob(id, { signal }),
      // Poll until the job reaches a final state, then stop. While the
      // Server restarts, keep asking: the job lives in the Supervisor and
      // its result is still there when the Server returns.
      refetchInterval: (query) =>
        jobFinished(query.state.data) ||
        (query.state.error instanceof ApiError &&
          query.state.error.status === 404)
          ? false
          : 1_500,
      retry: retryable,
    }),
  logs: (service: "server" | "postgres", tail: number) =>
    queryOptions({
      queryKey: installationKeys.logs(service, tail),
      queryFn: ({ signal }) => getManagedLogs(service, tail, { signal }),
      staleTime: 10_000,
      retry: false,
    }),
  email: () =>
    queryOptions({
      queryKey: installationKeys.email,
      queryFn: ({ signal }) => getManagedEmail({ signal }),
      retry: retryable,
    }),
  tuning: () =>
    queryOptions({
      queryKey: installationKeys.tuning,
      queryFn: ({ signal }) => getManagedTuning({ signal }),
      retry: retryable,
    }),
  network: () =>
    queryOptions({
      queryKey: installationKeys.network,
      queryFn: ({ signal }) => getManagedNetwork({ signal }),
      retry: retryable,
      // A change in progress moves quickly; the configuration otherwise
      // changes only through Studio or the host.
      refetchInterval: (query) =>
        isReconnecting(query.state.error)
          ? 3_000
          : query.state.data?.transaction ||
              cloudflareBusy(query.state.data?.cloudflare?.operation)
            ? 2_000
            : 60_000,
    }),
  interfaces: () =>
    queryOptions({
      queryKey: installationKeys.interfaces,
      queryFn: ({ signal }) => getManagedInterfaces({ signal }),
      staleTime: 30_000,
      retry: false,
    }),
  updates: () =>
    queryOptions({
      queryKey: installationKeys.updates,
      queryFn: ({ signal }) => getManagedUpdates({ signal }),
      retry: retryable,
      // An update restarts the Server; keep asking until it is back.
      refetchInterval: (query) =>
        isReconnecting(query.state.error)
          ? 3_000
          : query.state.data?.pending || query.state.data?.supervisor.pending
            ? 3_000
            : 60_000,
    }),
  offsite: (enabled = true) =>
    queryOptions({
      queryKey: installationKeys.offsite,
      queryFn: ({ signal }) => getManagedOffsite({ signal }),
      retry: retryable,
      enabled,
      staleTime: 15_000,
    }),
  snapshots: () =>
    queryOptions({
      queryKey: installationKeys.snapshots,
      queryFn: ({ signal }) => listManagedOffsiteSnapshots({ signal }),
      retry: false,
      staleTime: 30_000,
    }),
  recoveryPoints: (enabled = true) =>
    queryOptions({
      queryKey: installationKeys.recoveryPoints,
      queryFn: ({ signal }) => getManagedRecoveryPoints({ signal }),
      retry: retryable,
      enabled,
      staleTime: 30_000,
    }),
};

const watchedJobKey = "tilecast.system.watchedJob";

/**
 * The job this browser started last. It survives a reload, so Studio can
 * show the result of an operation that restarted the Server. It holds a job
 * ID only, never a request body.
 */
export function rememberWatchedJob(id: string | undefined, scope?: string) {
  const key = scope ? `${watchedJobKey}.${scope}` : watchedJobKey;
  try {
    if (id) sessionStorage.setItem(key, id);
    else sessionStorage.removeItem(key);
  } catch {
    // Storage may be unavailable; the job history still shows the result.
  }
}

export function watchedJob(scope?: string): string | undefined {
  const key = scope ? `${watchedJobKey}.${scope}` : watchedJobKey;
  try {
    return sessionStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}
