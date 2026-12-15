/** @param {string} pathname */
export function isNewsPath(pathname) {
  return pathname === "/news" || pathname.startsWith("/news/");
}

/**
 * The plugin and Widget directories and their pages.
 * @param {string} pathname
 */
export function isCatalogPath(pathname) {
  return /^\/(?:plugins|widgets)(?:\/|$)/.test(pathname);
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
    isCatalogPath(pathname) ||
    pathname === "/changelog" ||
    pathname.startsWith("/changelog/")
  );
}
