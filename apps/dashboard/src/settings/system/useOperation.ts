import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ManagedJob } from "../../api/domains/installation";
import { useAuth } from "../../auth/AuthProvider";
import {
  installationKeys,
  installationQueries,
  jobFinished,
  rememberWatchedJob,
  watchedJob,
} from "../../data/installation";

/**
 * Starts a Supervisor job and follows it. The job ID is remembered for
 * this browser tab, so a reload or a Server restart still shows how the
 * job ended. A failed start is never retried automatically: the error says
 * whether maintenance was already running or the operation ran recently.
 */
export function useMaintenanceOperation<Input>(
  start: (input: Input, csrfToken: string) => Promise<ManagedJob>,
  scope?: string,
) {
  const auth = useAuth();
  const client = useQueryClient();
  const [jobId, setJobId] = useState<string | undefined>(() =>
    watchedJob(scope),
  );
  const watched = useQuery({
    ...installationQueries.job(jobId ?? ""),
    enabled: Boolean(jobId),
  });
  const finished = jobFinished(watched.data);
  useEffect(() => {
    if (!finished) return;
    void client.invalidateQueries({ queryKey: installationKeys.status });
    void client.invalidateQueries({ queryKey: installationKeys.updates });
    void client.invalidateQueries({ queryKey: installationKeys.offsite });
    void client.invalidateQueries({
      queryKey: installationKeys.recoveryPoints,
    });
  }, [client, finished, jobId]);
  const mutation = useMutation({
    mutationFn: (input: Input) => start(input, auth.status?.csrfToken ?? ""),
    retry: false,
    onSuccess: (job) => {
      rememberWatchedJob(job.id, scope);
      setJobId(job.id);
      client.setQueryData(installationKeys.job(job.id), job);
      void client.invalidateQueries({ queryKey: installationKeys.status });
      void client.invalidateQueries({ queryKey: installationKeys.jobs });
      void client.invalidateQueries({ queryKey: installationKeys.updates });
      void client.invalidateQueries({ queryKey: installationKeys.offsite });
      void client.invalidateQueries({
        queryKey: installationKeys.recoveryPoints,
      });
    },
  });
  return {
    run: mutation.mutate,
    pending: mutation.isPending,
    error: mutation.error,
    jobId,
    dismiss: () => {
      rememberWatchedJob(undefined, scope);
      setJobId(undefined);
      mutation.reset();
    },
  };
}
