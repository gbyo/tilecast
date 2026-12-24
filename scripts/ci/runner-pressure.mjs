import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const active = ["in_progress", "queued", "requested", "waiting", "pending"];
const modes = ["parallel", "reduced", "compact"];

export function runnerLimit(value) {
  if (!value) return 40;
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)
    throw new Error(
      "TILECAST_CI_RUNNER_LIMIT must be an integer from 1 to 500",
    );
  return limit;
}

export function modeForDemand(demand, limit = 40) {
  if (demand >= Math.ceil(limit * 0.8)) return "compact";
  if (demand >= Math.ceil(limit * 0.5)) return "reduced";
  return "parallel";
}

// A repository-scoped estimate, not an account-wide runner reservation.
// Count queued work as well as running work. A run that has not materialized
// any jobs yet still represents demand. Stop as soon as compact is justified.
export async function estimateDemand(get, limit = 40) {
  const runs = new Map();
  const compactAt = Math.ceil(limit * 0.8);
  const pages = await Promise.all(
    active.map((status) => get("runs?per_page=100&status=" + status)),
  );
  for (const page of pages) {
    if (!Array.isArray(page.workflow_runs))
      throw new Error("Invalid runs response");
    if (page.total_count > page.workflow_runs.length) return compactAt;
    for (const run of page.workflow_runs) runs.set(run.id, run);
  }
  if (runs.size >= compactAt) return runs.size;
  const ids = [...runs.keys()];
  let demand = 0;
  for (let index = 0; index < ids.length; index += 8) {
    const jobs = await Promise.all(
      ids
        .slice(index, index + 8)
        .map((id) => get("runs/" + id + "/jobs?per_page=100&filter=latest")),
    );
    for (const page of jobs) {
      if (!Array.isArray(page.jobs)) throw new Error("Invalid jobs response");
      if (page.total_count > page.jobs.length) return compactAt;
      demand += Math.max(
        1,
        page.jobs.filter((job) => active.includes(job.status)).length,
      );
    }
    if (demand >= compactAt) break;
  }
  return demand;
}

export async function chooseMode({ event, override, limit, get }) {
  if (event !== "pull_request")
    return { mode: "parallel", reason: "non-PR validation" };
  if (modes.includes(override))
    return { mode: override, reason: "repository override" };
  if (override && override !== "auto")
    throw new Error("Invalid TILECAST_CI_MODE");
  try {
    const demand = await estimateDemand(get, limit);
    return {
      mode: modeForDemand(demand, limit),
      reason: "repository demand",
      demand,
    };
  } catch (error) {
    // API outages must not skip validation or make a PR fail.
    return {
      mode: "compact",
      reason: "load estimate unavailable: " + error.message,
    };
  }
}

async function main() {
  const limit = runnerLimit(process.env.TILECAST_CI_RUNNER_LIMIT);
  const api = `${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}/actions/`;
  const signal = AbortSignal.timeout(20000);
  const get = async (path) => {
    const response = await fetch(api + path, {
      signal,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + process.env.GH_TOKEN,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!response.ok)
      throw new Error("Actions API returned " + response.status);
    return response.json();
  };
  const { mode, reason, demand } = await chooseMode({
    event: process.env.GITHUB_EVENT_NAME,
    override: process.env.TILECAST_CI_MODE,
    limit,
    get,
  });
  const summary = `CI scheduling: ${mode} (${reason}${demand === undefined ? "" : `; estimated demand ${demand}/${limit}`})`;
  console.log(summary);
  appendFileSync(process.env.GITHUB_OUTPUT, "mode=" + mode + "\n");
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
