import { useTranslation } from "react-i18next";
import { KeyRound } from "lucide-react";
import {
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../../components/ui/item";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { DetailSection } from "./DetailSections";
import { ItemRow } from "./CapabilityItems";
import type { PluginDetailViewModel } from "./detailView";

/**
 * The plugin capabilities a plugin adds to role management, before install.
 * Owner and Administrator hold each one; custom roles hold those an operator
 * grants. When roles still hold a capability from an earlier installation,
 * installing the plugin again returns their grants, so the review names them.
 */
export function CapabilityReviewSection({
  view,
}: {
  view: PluginDetailViewModel;
}) {
  const { t } = useTranslation("plugins");
  const capabilities = view.plugin?.accessCapabilities ?? [];
  const holders = view.plugin?.capabilityHolders ?? [];
  if (capabilities.length === 0) return null;
  const titleOf = new Map(
    capabilities.map((capability) => [capability.key, capability.title]),
  );
  return (
    <DetailSection
      id="detail-access-capabilities"
      title={t("accessCapabilities.review.title")}
      description={t("accessCapabilities.review.description")}
    >
      <ItemGroup render={<ul />} className="gap-0">
        {capabilities.map((capability, index) => (
          <ItemRow key={capability.key} separated={index > 0}>
            <ItemMedia variant="icon">
              <KeyRound aria-hidden="true" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{capability.title}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {capability.description}
              </ItemDescription>
            </ItemContent>
          </ItemRow>
        ))}
      </ItemGroup>
      {holders.length > 0 && (
        <Alert>
          <AlertDescription>
            <p>{t("accessCapabilities.review.holders")}</p>
            <ul className="mt-1 list-disc ps-5">
              {holders.map((holder) => (
                <li key={holder.roleKey}>
                  {t("accessCapabilities.review.holder", {
                    role: holder.roleName,
                    capabilities: holder.capabilities
                      .map((key) => titleOf.get(key) ?? key)
                      .join(", "),
                  })}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
    </DetailSection>
  );
}
