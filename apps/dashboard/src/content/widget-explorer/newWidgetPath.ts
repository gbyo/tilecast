/** The editor route for a Widget type, keeping the trip's return path. */
export function newWidgetPath(
  provider: string,
  {
    returnTo,
    dataSource,
  }: { returnTo?: string | null; dataSource?: string } = {},
) {
  const query = new URLSearchParams();
  if (dataSource) query.set("dataSource", dataSource);
  if (returnTo) query.set("returnTo", returnTo);
  const path = `/widgets/new/${encodeURIComponent(provider)}`;
  return query.size ? `${path}?${query.toString()}` : path;
}
