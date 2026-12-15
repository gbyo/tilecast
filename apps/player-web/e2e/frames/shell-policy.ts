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
  const frames = /frames = "frame-src " \+ host \+ "([^"]*)"/.exec(source)?.[1];
  if (!base || !frames) throw new Error("playerPolicy moved in player.go");
  if (base.includes("frame-src"))
    throw new Error(`playerPolicyBase must not carry frame-src: ${base}`);
  return (host) => `${base}; frame-src ${host}${frames}`;
}
