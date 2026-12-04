import { useQuery } from "@tanstack/react-query";
import type { PluginManifestV3 } from "@tilecast/plugin-sdk/manifest";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { PluginPage } from "../../PluginPage";
import { HostedPluginLinks } from "../HostedPluginLinks";
import { linksClient, linksKey } from "./api";
import { LinkKindCard } from "./LinkKindCard";

/**
 * The generated Links page: one card for each public link kind the plugin
 * declares, with the address each QR code contains, its scans, and the
 * origins an operator approved.
 */
export function HostedLinksPage({
  pluginId,
  manifest,
}: {
  pluginId: string;
  manifest: PluginManifestV3;
}) {
  const { t } = useTranslation("plugins");
  const links = useQuery({
    queryKey: linksKey(pluginId),
    queryFn: () => linksClient(pluginId).list(),
  });
  return (
    <PluginPage
      pluginId={pluginId}
      title={t("hosted.links.title")}
      description={t("hosted.links.description")}
      actions={<HostedPluginLinks manifest={manifest} current="links" />}
    >
      {links.isPending && <Skeleton className="h-40 w-full" />}
      {links.isError && (
        <Alert variant="destructive">
          <AlertDescription>{t("hosted.links.loadError")}</AlertDescription>
        </Alert>
      )}
      {links.data && (
        <div className="flex flex-col gap-4">
          {!links.data.publicAddress && (
            <Alert role="status">
              <AlertDescription>
                {t("hosted.links.noPublicUrl")}
              </AlertDescription>
            </Alert>
          )}
          <p className="text-sm text-muted-foreground">
            {t("hosted.links.scanMeaning")}
          </p>
          {links.data.kinds.map((kind) => (
            <LinkKindCard key={kind.id} pluginId={pluginId} kind={kind} />
          ))}
        </div>
      )}
    </PluginPage>
  );
}
