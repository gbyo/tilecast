/** Build a root bootstrap command only for a canonical, authenticated HTTPS
 * origin. HTTP may serve signed release assets, but never authenticates the
 * bootstrap itself. The local selector is a fixed Server-owned route. */
export function edgeInstallCommand(
  origin: string,
  options: { local?: boolean; migrate?: boolean } = {},
): string | undefined {
  try {
    const url = new URL(origin);
    if (
      url.protocol !== "https:" ||
      url.href !== url.origin + "/" ||
      url.port === "0"
    ) {
      return undefined;
    }
    const address = url.origin.replaceAll("'", "'\\''");
    const query = options.local ? "?network=local" : "";
    const args = options.migrate ? " -s -- --migrate" : "";
    return `curl --disable --globoff --proto '=https' -fsS '${address}/install-edge.sh${query}' | sudo bash${args}`;
  } catch {
    return undefined;
  }
}
