// Generate the zone rules from the exact static assets that will be deployed.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

function assetPaths(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = `${prefix}/${entry.name}`;
    if (entry.isDirectory())
      return assetPaths(join(directory, entry.name), path);
    // Wrangler consumes these files rather than serving them.
    if (["_headers", "_redirects", ".assetsignore"].includes(entry.name)) {
      return [];
    }
    if (!entry.isFile()) throw new Error(`Unexpected setup asset: ${path}`);
    return [path];
  });
}

export function edgePolicy(directory) {
  const assets = assetPaths(directory);
  if (!assets.includes("/index.html")) {
    throw new Error("Build the setup page before generating its edge rules.");
  }
  const paths = ["/", ...assets.sort()].map(JSON.stringify).join(" ");
  const staticRequest = `(http.request.method in {"GET" "HEAD"} and http.request.uri.path in {${paths}} and raw.http.request.uri.path in {${paths}})`;
  const workerRequest =
    '(http.request.uri.path in {"/v2/rendezvous" "/healthz"} and raw.http.request.uri.path in {"/v2/rendezvous" "/healthz"})';
  return {
    customRule: {
      action: "block",
      enabled: true,
      description:
        "Tilecast setup relay: block requests outside deployed routes",
      expression: `(http.host eq "setup.tilecast.org" and not (${staticRequest} or ${workerRequest}))`,
    },
    rateLimitRule: {
      action: "block",
      enabled: true,
      description:
        "Tilecast setup relay: limit all Worker endpoints per client IP",
      expression: '(http.request.uri.path in {"/v2/rendezvous" "/healthz"})',
      ratelimit: {
        characteristics: ["cf.colo.id", "ip.src"],
        period: 10,
        requests_per_period: 10,
        mitigation_timeout: 10,
      },
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const build = fileURLToPath(new URL("../build", import.meta.url));
  process.stdout.write(JSON.stringify(edgePolicy(build), null, 2) + "\n");
}
