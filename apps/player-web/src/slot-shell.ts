/**
 * The cached shell with the install manifest of one managed slot. Preserve the
 * document policy headers, but not metadata describing the original bytes.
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
  for (const name of [
    "Content-Type",
    "Content-Security-Policy",
    "Referrer-Policy",
    "Permissions-Policy",
    "X-Content-Type-Options",
    "X-Frame-Options",
    "Cache-Control",
  ]) {
    const value = shell.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Response(text, { status: 200, headers });
}
