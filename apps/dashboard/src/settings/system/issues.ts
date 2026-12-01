import type { ManagedIssue } from "../../api/domains/installation";

/**
 * Issue families that Studio explains in the reader's language. The
 * Supervisor owns the issue model; Studio adds what each one means for the
 * administrator. An unknown key falls back to the Supervisor's title.
 */
export type IssueFamily =
  | "deploymentMissing"
  | "secretsUnavailable"
  | "runtimeUnavailable"
  | "runtimeUnsupported"
  | "serviceMissing"
  | "serviceStopped"
  | "serviceRestarting"
  | "serviceUnhealthy"
  | "serverNotReady"
  | "projectConflict"
  | "lowDisk"
  | "jobInterrupted"
  | "releaseUnverified"
  | "linkMissing"
  | "stateUnreadable";

/** Whether Tilecast keeps serving screens while the issue lasts. */
export type IssueImpact = "running" | "degraded" | "down";

const families: [RegExp, IssueFamily][] = [
  [/^deployment-missing$/, "deploymentMissing"],
  [/^secrets-unavailable$/, "secretsUnavailable"],
  [/^docker-(unavailable|unit-inactive)$/, "runtimeUnavailable"],
  [/^docker-unsupported$/, "runtimeUnsupported"],
  [/^service-missing-/, "serviceMissing"],
  [/^service-stopped-/, "serviceStopped"],
  [/^service-restarting-/, "serviceRestarting"],
  [/^service-unhealthy-/, "serviceUnhealthy"],
  [/^server-not-ready$/, "serverNotReady"],
  [/^project-conflict$/, "projectConflict"],
  [/^low-disk-/, "lowDisk"],
  [/^job-interrupted$/, "jobInterrupted"],
  [/^release-unverified$/, "releaseUnverified"],
  [/^server-link-missing$/, "linkMissing"],
  [/^state-unreadable$/, "stateUnreadable"],
];

const impacts: Record<IssueFamily, IssueImpact> = {
  deploymentMissing: "down",
  secretsUnavailable: "degraded",
  runtimeUnavailable: "degraded",
  runtimeUnsupported: "running",
  serviceMissing: "degraded",
  serviceStopped: "degraded",
  serviceRestarting: "degraded",
  serviceUnhealthy: "degraded",
  serverNotReady: "degraded",
  projectConflict: "running",
  lowDisk: "running",
  jobInterrupted: "running",
  releaseUnverified: "running",
  linkMissing: "running",
  stateUnreadable: "running",
};

export function issueFamily(issue: Pick<ManagedIssue, "key">) {
  return families.find(([pattern]) => pattern.test(issue.key))?.[1];
}

export function issueImpact(issue: ManagedIssue): IssueImpact {
  const family = issueFamily(issue);
  if (family) return impacts[family];
  return issue.severity === "critical" ? "degraded" : "running";
}

/** Critical issues first, then warnings, then the oldest first. */
export function sortIssues(issues: ManagedIssue[]): ManagedIssue[] {
  const rank = { critical: 0, warning: 1, info: 2 } as const;
  return [...issues].sort(
    (a, b) =>
      rank[a.severity] - rank[b.severity] ||
      Date.parse(a.since) - Date.parse(b.since),
  );
}
