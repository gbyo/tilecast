import { createContext } from "react";

/**
 * The chrome of a page that reuses the plugin page outside a bundled plugin:
 * an installed package's settings and connection pages. It names the page's
 * owner and the way back. A page with this chrome has no plugin menu: a
 * package is managed from its own page.
 */
export type PluginPageChrome = {
  name: string;
  description?: string;
  backTo: string;
  backLabel: string;
};

export const PluginPageChromeContext = createContext<PluginPageChrome | null>(
  null,
);
