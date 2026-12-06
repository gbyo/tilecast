import { useTranslation } from "react-i18next";
import { Globe, Network, ShieldAlert } from "lucide-react";
import {
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../../components/ui/item";
import { useFormatLocale } from "../../i18n";
import { connectionReviewLines } from "./connectionReview";
import { DetailSection } from "./DetailSections";
import { ItemRow } from "./CapabilityItems";
import type { PluginDetailViewModel } from "./detailView";

/**
 * What an included plugin's connections make possible, before install. The
 * security facts (where data can go, private network, plain HTTP, secrets
 * over plain HTTP) are separate from the title and description the plugin
 * writes about itself.
 */
export function ConnectionReviewSection({
  view,
}: {
  view: PluginDetailViewModel;
}) {
  const { t } = useTranslation("plugins");
  const locale = useFormatLocale();
  const connections = view.plugin?.connections ?? [];
  if (connections.length === 0) return null;
  return (
    <DetailSection
      id="detail-connections"
      title={t("hosted.connections.review.title")}
    >
      <ItemGroup render={<ul />} className="gap-0">
        {connections.map((connection, index) => {
          const { security, limits } = connectionReviewLines(
            connection,
            t,
            locale,
          );
          const sensitive = connection.privateNetwork || connection.plainHttp;
          return (
            <ItemRow key={connection.id} separated={index > 0}>
              <ItemMedia variant="icon">
                {connection.plaintextSecret || connection.plainHttp ? (
                  <ShieldAlert aria-hidden="true" />
                ) : sensitive ? (
                  <Network aria-hidden="true" />
                ) : (
                  <Globe aria-hidden="true" />
                )}
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{connection.title}</ItemTitle>
                {connection.description && (
                  <ItemDescription className="line-clamp-none">
                    {connection.description}
                  </ItemDescription>
                )}
                <p className="text-sm font-medium">
                  {t("hosted.connections.review.security")}
                </p>
                <ul className="list-disc pl-5 text-sm text-muted-foreground">
                  {[...security, ...limits].map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </ItemContent>
            </ItemRow>
          );
        })}
      </ItemGroup>
    </DetailSection>
  );
}
