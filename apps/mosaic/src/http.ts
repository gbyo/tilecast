// Response helpers shared by every route. Error bodies follow the Tilecast
// envelope: { "error": { "code", "message" } }.
export function error(
  status: number,
  code: string,
  message: string,
  headers: Record<string, string> = {},
  intervalHours?: number,
): Response {
  const body: Record<string, unknown> = { error: { code, message } };
  if (intervalHours !== undefined) body["data"] = { intervalHours };
  return json(status, body, headers);
}

export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}
