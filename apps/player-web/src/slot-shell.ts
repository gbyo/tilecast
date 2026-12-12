/**
 * The cached shell with the install manifest of one managed slot. Only the
 * content type carries over: the cached response's Content-Length and
 * Content-Encoding describe the original bytes, not the rewritten text.
 */
export async function slotShell(
  shell: Response,
  slot: string,
): Promise<Response> {
  const text = (await shell.text()).replace(
    'href="/player/manifest.webmanifest"',
    `href="/player/${slot}/manifest.webmanifest"`,
  );
  const headers = new Headers();
  const type = shell.headers.get("Content-Type");
  if (type !== null) headers.set("Content-Type", type);
  return new Response(text, { status: 200, headers });
}
