const marker = "# @TILECAST_COMPOSE_YAML@";

/** Embed the canonical production Compose file without interpreting its dollars.
 * @param {string} template
 * @param {string} compose
 */
export function renderServerInstaller(template, compose) {
  if (template.split(marker).length !== 2) {
    throw new Error(
      "Expected exactly one Compose marker in the server installer.",
    );
  }
  if (
    !compose.startsWith("name: tilecast\n") ||
    /(^|\n)TILECAST_COMPOSE_YAML(\n|$)/.test(compose)
  ) {
    throw new Error(
      "The server installer requires the production Tilecast Compose file.",
    );
  }
  return template.replace(marker, () => compose.trimEnd());
}
