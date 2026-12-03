import { describe, expect, it } from "vitest";
import type { ManagedJob } from "../api/domains/installation";
import { ApiError } from "../api/errors";
import { jobBusy } from "./installation";

describe("watched maintenance job", () => {
  const job: ManagedJob = {
    id: "job",
    kind: "restart",
    status: "running",
    requester: "studio",
    progress: 20,
    createdAt: "2026-12-01T12:00:00Z",
  };

  it("stays busy before the first result and through reconnecting", () => {
    expect(jobBusy(job.id, undefined, null)).toBe(true);
    expect(
      jobBusy(job.id, undefined, new ApiError("restart", 502, "bad_gateway")),
    ).toBe(true);
    expect(jobBusy(job.id, job, null)).toBe(true);
  });

  it("releases the operation on final results or permanent errors", () => {
    expect(jobBusy(job.id, { ...job, status: "succeeded" }, null)).toBe(false);
    expect(
      jobBusy(job.id, job, new ApiError("missing", 404, "job_not_found")),
    ).toBe(false);
    expect(jobBusy(undefined, undefined, null)).toBe(false);
  });
});
