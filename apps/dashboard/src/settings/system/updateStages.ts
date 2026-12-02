import type { ManagedJob } from "../../api/domains/installation";

export const stages = [
  "checking-compatibility",
  "verifying-release",
  "downloading-update",
  "creating-backup",
  "verifying-backup",
  "installing-update",
  "checking-health",
  "completing-update",
] as const;

type Stage = (typeof stages)[number] | "restoring-previous-version";

/** Maps a job phase to a stage. Reconcile steps belong to installing. */
export function stageOf(job: Pick<ManagedJob, "phase">): Stage | undefined {
  switch (job.phase) {
    case "render":
    case "apply":
    case "verify":
      return "installing-update";
    case "verify-routes":
      return "checking-health";
    case "rollback":
    case "restoring-previous-version":
      return "restoring-previous-version";
  }
  return stages.find((stage) => stage === job.phase);
}

