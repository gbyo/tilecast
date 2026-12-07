import {
  createContext,
  useContext,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import { Puzzle } from "lucide-react";

export type CatalogLinkProps = Omit<ComponentProps<"a">, "href"> & {
  to: string;
};

/** What the catalog needs from the application that shows it. */
export type CatalogHost = {
  /** In-application navigation. */
  Link: ComponentType<CatalogLinkProps>;
  /** The mark of a plugin that has no artwork. */
  PluginGlyph: ComponentType<{ pluginId?: string; className?: string }>;
};

function AnchorLink({ to, ...props }: CatalogLinkProps) {
  return <a href={to} {...props} />;
}

function GenericGlyph({ className }: { className?: string }) {
  return <Puzzle className={className} aria-hidden="true" />;
}

/** A page of plain links, such as the public website. */
const CatalogHostContext = createContext<CatalogHost>({
  Link: AnchorLink,
  PluginGlyph: GenericGlyph,
});

export function CatalogHostProvider({
  host,
  children,
}: {
  host: CatalogHost;
  children: ReactNode;
}) {
  return <CatalogHostContext value={host}>{children}</CatalogHostContext>;
}

export function useCatalogHost() {
  return useContext(CatalogHostContext);
}
