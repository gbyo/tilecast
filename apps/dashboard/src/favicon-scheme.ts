// Shows the favicon variant for the browser's own light or dark interface,
// which can differ from the Studio appearance setting. Safari draws a light
// backing behind a dark favicon on a dark tab bar, and browsers disagree on
// `media` for icon links, so the href changes here instead.
(() => {
  const link = document.querySelector<HTMLLinkElement>("#tc-favicon");
  if (!link || typeof window.matchMedia !== "function") return;
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  const light = new URL("../icons/favicon.png", import.meta.url).href;
  const dark = new URL("../icons/favicon-dark.png", import.meta.url).href;
  const apply = () => {
    link.href = query.matches ? dark : light;
  };
  apply();
  query.addEventListener("change", apply);
})();
