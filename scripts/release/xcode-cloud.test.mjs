import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { token, selectRun, requestBody, verifyCommit } from "./xcode-cloud.mjs";

test("JWT uses a ten-minute ES256 signature in JOSE format", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const env = {
    ASC_API_KEY_ID: "key",
    ASC_API_ISSUER_ID: "issuer",
    ASC_API_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }),
  };
  const parts = token(env, 1000).split(".");
  assert.deepEqual(JSON.parse(Buffer.from(parts[1], "base64url")), {
    iss: "issuer",
    iat: 1000,
    exp: 1600,
    aud: "appstoreconnect-v1",
  });
  assert.equal(Buffer.from(parts[2], "base64url").length, 64);
  assert.ok(
    verify(
      "sha256",
      Buffer.from(parts.slice(0, 2).join(".")),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(parts[2], "base64url"),
    ),
  );
});

test("resume only the latest matching tag and commit", () => {
  const run = (number, ref, commit, pr = false) => ({
    attributes: {
      number,
      sourceCommit: { commitSha: commit },
      isPullRequestBuild: pr,
    },
    relationships: { sourceBranchOrTag: { data: { id: ref } } },
  });
  const runs = [
    run(1, "tag", "sha"),
    run(5, "other", "sha"),
    run(3, "tag", "sha"),
    run(6, "tag", "wrong"),
    run(7, "tag", "sha", true),
  ];
  assert.equal(selectRun(runs, "tag", "sha").attributes.number, 3);
  assert.equal(selectRun(runs, "missing", "sha"), undefined);
  assert.throws(() => verifyCommit(runs[3], "sha"), /verified release commit/);
  verifyCommit(runs[0], "sha");
});

test("dispatch explicitly identifies a workflow and SCM reference", () => {
  assert.deepEqual(requestBody("workflow", "tag").data.relationships, {
    workflow: { data: { type: "ciWorkflows", id: "workflow" } },
    sourceBranchOrTag: { data: { type: "scmGitReferences", id: "tag" } },
  });
});
