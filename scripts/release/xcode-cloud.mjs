import { createPrivateKey, sign } from "node:crypto";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const origin = "https://api.appstoreconnect.apple.com";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function token(env, now = Math.floor(Date.now() / 1000)) {
  const header = b64({ alg: "ES256", kid: env.ASC_API_KEY_ID, typ: "JWT" });
  const payload = b64({
    iss: env.ASC_API_ISSUER_ID,
    iat: now,
    exp: now + 600,
    aud: "appstoreconnect-v1",
  });
  const input = header + "." + payload;
  const signature = sign("sha256", Buffer.from(input), {
    key: createPrivateKey(env.ASC_API_PRIVATE_KEY),
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return input + "." + signature;
}

export function selectRun(runs, ref, sha) {
  return runs
    .filter(
      (run) =>
        run.relationships?.sourceBranchOrTag?.data?.id === ref &&
        run.attributes?.sourceCommit?.commitSha === sha &&
        !run.attributes?.isPullRequestBuild,
    )
    .sort((a, b) => b.attributes.number - a.attributes.number)[0];
}

export function requestBody(workflow, ref) {
  return {
    data: {
      type: "ciBuildRuns",
      attributes: {},
      relationships: {
        workflow: { data: { type: "ciWorkflows", id: workflow } },
        sourceBranchOrTag: { data: { type: "scmGitReferences", id: ref } },
      },
    },
  };
}

export function verifyCommit(run, sha) {
  if (run.attributes?.sourceCommit?.commitSha !== sha) {
    throw new Error("Xcode Cloud did not select the verified release commit");
  }
}

export async function main(env = process.env) {
  for (const name of [
    "ASC_API_KEY_ID",
    "ASC_API_ISSUER_ID",
    "ASC_API_PRIVATE_KEY",
    "XCODE_CLOUD_WORKFLOW_ID",
    "XCODE_CLOUD_REPOSITORY_ID",
    "RELEASE_TAG",
    "RELEASE_SHA",
  ]) {
    if (!env[name]) throw new Error("Missing configuration: " + name);
  }
  const {
    XCODE_CLOUD_WORKFLOW_ID: workflow,
    XCODE_CLOUD_REPOSITORY_ID: repository,
    RELEASE_TAG: tag,
    RELEASE_SHA: sha,
  } = env;
  if (!uuid.test(workflow) || !uuid.test(repository))
    throw new Error("Invalid Xcode Cloud resource ID");
  if (
    !/^v[0-9]+\.[0-9]+\.[0-9]+(?:-beta\.[0-9]+)?$/.test(tag) ||
    !/^[0-9a-f]{40}$/.test(sha)
  ) {
    throw new Error("Invalid release tag or commit");
  }
  async function api(path, body) {
    const url = new URL(path, origin);
    if (url.origin !== origin || !url.pathname.startsWith("/v1/")) {
      throw new Error("Unexpected App Store Connect API URL");
    }
    const response = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + token(env),
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    // Do not replay POST on ambiguous network errors: a rerun reconciles existing builds.
    if (!response.ok)
      throw new Error(
        "App Store Connect " +
          (body ? "POST" : "GET") +
          " " +
          url.pathname +
          " returned HTTP " +
          response.status,
      );
    return response.json();
  }
  async function* pages(path) {
    const seen = new Set();
    while (path) {
      if (seen.has(path))
        throw new Error("Repeated App Store Connect pagination link");
      seen.add(path);
      const page = await api(path);
      yield page.data;
      path = page.links?.next;
    }
  }
  const repo = (await api("/v1/scmRepositories/" + repository)).data.attributes;
  if (
    (repo.ownerName + "/" + repo.repositoryName).toLowerCase() !==
    env.GITHUB_REPOSITORY?.toLowerCase()
  ) {
    throw new Error(
      "Configured Apple repository does not match this GitHub repository",
    );
  }
  const config = (
    await api("/v1/ciWorkflows/" + workflow + "?include=repository")
  ).data;
  if (
    !config.attributes?.isEnabled ||
    config.relationships?.repository?.data?.id !== repository
  ) {
    throw new Error(
      "Xcode Cloud workflow is disabled or belongs to another repository",
    );
  }
  const canonical = "refs/tags/" + tag;
  let ref;
  // Apple's SCM index can lag behind publication.
  for (let attempt = 0; attempt < 12 && !ref; attempt++) {
    for await (const items of pages(
      "/v1/scmRepositories/" + repository + "/gitReferences?limit=200",
    )) {
      ref = items.find(
        (item) =>
          item.attributes.canonicalName === canonical &&
          !item.attributes.isDeleted,
      );
      if (ref) break;
    }
    if (!ref && attempt < 11) await sleep(15000);
  }
  if (!ref)
    throw new Error(
      "Xcode Cloud has not indexed " + canonical + "; retry the iOS workflow",
    );
  let run;
  for await (const items of pages(
    "/v1/ciWorkflows/" +
      workflow +
      "/buildRuns?include=sourceBranchOrTag&sort=-number&limit=100",
  )) {
    run = selectRun(items, ref.id, sha);
    if (run) break;
  }
  if (
    run &&
    run.attributes.executionProgress === "COMPLETE" &&
    run.attributes.completionStatus !== "SUCCEEDED" &&
    env.RETRY_FAILED === "true"
  ) {
    run = undefined;
  }
  if (!run) {
    run = (await api("/v1/ciBuildRuns", requestBody(workflow, ref.id))).data;
  }
  verifyCommit(run, sha);
  const id = run.id;
  if (!uuid.test(id)) throw new Error("Invalid build run ID");
  const link = "https://appstoreconnect.apple.com/apps/6817553078/ci";
  const summary = (message) => {
    console.log(message);
    if (env.GITHUB_STEP_SUMMARY)
      appendFileSync(env.GITHUB_STEP_SUMMARY, message + "\n");
  };
  summary(
    "Xcode Cloud build #" +
      run.attributes.number +
      " (" +
      id +
      ") for " +
      tag +
      " — [App Store Connect](" +
      link +
      ")",
  );
  const deadline = Date.now() + 70 * 60 * 1000;
  while (true) {
    verifyCommit(run, sha);
    const { executionProgress, completionStatus } = run.attributes;
    console.log(executionProgress + " / " + (completionStatus ?? "pending"));
    if (executionProgress === "COMPLETE") {
      if (completionStatus !== "SUCCEEDED") {
        throw new Error(
          "Xcode Cloud build finished with " +
            completionStatus +
            "; use the standalone iOS workflow with retry_failed enabled",
        );
      }
      summary(
        "Xcode Cloud workflow succeeded. App Store processing and review remain separate.",
      );
      return;
    }
    if (Date.now() >= deadline)
      throw new Error(
        "Timed out monitoring Xcode Cloud; rerun to resume monitoring",
      );
    await sleep(30000);
    run = (await api("/v1/ciBuildRuns/" + id)).data;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
