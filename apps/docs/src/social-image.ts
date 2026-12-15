/** Text for the pictures of shared links. */

export const escapeText = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[character] ?? character,
  );

/** Lines of at most `limit` characters, broken between words. */
export function wrapText(value: string, limit: number) {
  const lines: string[] = [];
  for (const word of value.split(/\s+/)) {
    const last = lines.length - 1;
    if (last >= 0 && lines[last].length + word.length + 1 <= limit)
      lines[last] += " " + word;
    else lines.push(word);
  }
  return lines;
}
