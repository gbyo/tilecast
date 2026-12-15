import type { ReactNode } from "react";
import { Link } from "react-router";
import { CatalogHostProvider, type CatalogHost } from "@tilecast/catalog/host";
import { PluginIcon } from "./PluginIcon";

const host: CatalogHost = { Link, PluginGlyph: PluginIcon };

/** Studio's routing and plugin icons, for the shared catalog components. */
export function StudioCatalogHost({ children }: { children: ReactNode }) {
  return <CatalogHostProvider host={host}>{children}</CatalogHostProvider>;
}
