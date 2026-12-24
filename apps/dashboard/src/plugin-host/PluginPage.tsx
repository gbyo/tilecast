import { cn } from "cn";
import { useContext, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft } from "lucide-react";
import { Link } from "react-router";
import { Alert, AlertDescription } from "../components/ui/alert";
import { PluginActionsMenu } from "../plugins/PluginActionsMenu";
import { usePluginCatalog } from "../plugins/pluginCatalog";
import { PluginPageChromeContext } from "./pageChrome";
import { useStudioSession } from "./session";

/**
 * The page chrome every plugin shares: the way back to Plugins, the title
 * and description, the plugin's own actions, the Remove menu, and the note a
 * read-only user sees. Title and description default to the catalog's, so a
 * plugin that needs nothing custom writes none of this.
 */
export function PluginPage({
  pluginId,
  title,
  description,
  actions,
  children,
}: {
  pluginId: string;
  title?: ReactNode;
  description?: ReactNode;
  /** Primary actions, shown before the overflow menu (for example "New"). */
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation("plugins");
  const session = useStudioSession();
  const catalog = usePluginCatalog();
  const chrome = useContext(PluginPageChromeContext);
  const plugin = catalog.data?.items.find((item) => item.id === pluginId);
  return (
    <main className="grid gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <Link
            className={cn(
              "inline-flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground",
              // The narrow page header has its own Back to Plugins.
              !chrome && "max-md:hidden",
            )}
            to={chrome?.backTo ?? "/plugins"}
          >
            <ArrowLeft size={15} aria-hidden="true" />{" "}
            {chrome?.backLabel ?? t("shared.backToPlugins")}
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">
            {title ?? chrome?.name ?? plugin?.name}
          </h1>
          <p className="text-sm text-muted-foreground">
            {description ?? chrome?.description ?? plugin?.description}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          {!chrome && <PluginActionsMenu pluginId={pluginId} />}
        </div>
      </header>
      {!session.canManage && (
        <Alert>
          <AlertDescription>{t("shared.manageNote")}</AlertDescription>
        </Alert>
      )}
      {children}
    </main>
  );
}
