/** @param {string} pathname */
export function isNewsPath(pathname) {
  return pathname === "/news" || pathname.startsWith("/news/");
}

/** @param {string} pathname */
export function isToolsPath(pathname) {
  return pathname === "/tools" || pathname.startsWith("/tools/");
}

/** @param {string} pathname */
export function isProductPath(pathname) {
  return (
    ["/", "/features/", "/setup/", "/download/"].includes(pathname) ||
    isToolsPath(pathname) ||
    isNewsPath(pathname) ||
    pathname === "/changelog" ||
    pathname.startsWith("/changelog/")
  );
}
