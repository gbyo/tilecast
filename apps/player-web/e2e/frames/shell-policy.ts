import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The production Browser Player shell policy for one request host, read from
 * the Server source so the e2e pages run under exactly what player.go
 * serves (playerPolicy).
 */
export function playerShellPolicy(root: string): (host: string) => string {
  const source = readFileSync(
    join(root, "apps", "server", "internal", "web", "player.go"),
    "utf8",
  );
  const base = /const playerPolicyBase = "([^"]*)"/.exec(source)?.[1];
  const paths = /playerFramePaths = \[\]string\{([^}]*)\}/
    .exec(source)?.[1]
    ?.split(",")
    .map((path) => path.trim().replace(/^"|"$/g, ""));
  if (!base || !paths?.length)
    throw new Error("playerPolicy moved in player.go");
  if (base.includes("frame-src"))
    throw new Error(`playerPolicyBase must not carry frame-src: ${base}`);
  return (host) =>
    `${base}; frame-src ${paths.map((path) => `${host}${path}`).join(" ")}`;
}

/** A Go string constant, joined across `+` continuation lines. */
function goConstant(file: string, name: string): string {
  const source = readFileSync(file, "utf8");
  const start = source.indexOf(`const ${name} =`);
  if (start < 0) throw new Error(`${name} moved in ${file}`);
  let value = "";
  for (const line of source.slice(start).split("\n")) {
    for (const match of line.matchAll(/"((?:[^"\\]|\\.)*)"/g))
      value += match[1];
    if (!line.trimEnd().endsWith("+")) break;
  }
  return value;
}

/**
 * The production Studio document policy and the Server preview frame policy
 * (apps/server/internal/httpapi), so the Studio preview adapter runs under
 * exactly what the Server serves.
 */
export function studioPolicies(root: string): {
  studio: string;
  previewFrame: string;
} {
  const dir = join(root, "apps", "server", "internal", "httpapi");
  return {
    studio: goConstant(
      join(dir, "middleware.go"),
      "dashboardContentSecurityPolicy",
    ),
    previewFrame: goConstant(
      join(dir, "preview_frame.go"),
      "previewFramePolicy",
    ),
  };
}

/** Evidence of a branded browser channel gets its own file. */
export function evidenceSuffix(testInfo: {
  project: { use: { channel?: string } };
}): string {
  const channel = testInfo.project.use.channel;
  return channel ? `-${channel}` : "";
}
