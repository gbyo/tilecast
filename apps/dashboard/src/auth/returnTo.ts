// A plugin OAuth callback carries the provider's one-time code and state in
// the URL fragment. They belong to the signed-in operator's session, so they
// must never be copied into the login page address.
const PLUGIN_OAUTH_FRAGMENT = "#oauth=";

export const isPhoneSetupPath = (pathname: string) =>
  pathname.replace(/\/+$/, "").toLowerCase() === "/screens/setup";

export function authReturnTo(location: {
  pathname: string;
  search: string;
  hash: string;
}): string {
  if (isPhoneSetupPath(location.pathname)) return "/screens/setup";
  const hash = location.hash.startsWith(PLUGIN_OAUTH_FRAGMENT)
    ? ""
    : location.hash;
  return `${location.pathname}${location.search}${hash}`;
}
