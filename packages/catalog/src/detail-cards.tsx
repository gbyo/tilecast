import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tilecast/ui/card";
import type { PluginDetail } from "./plugin-model";

export function DetailRows({ children }: { children: ReactNode }) {
  return <dl className="grid gap-2 text-sm">{children}</dl>;
}

export function DetailRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-end font-medium break-words">{children}</dd>
    </div>
  );
}

export function ExternalLinkItem({
  href,
  label,
  accessibleLabel,
}: {
  href: string;
  label: string;
  /** Names the target where the visible label repeats on the page. */
  accessibleLabel?: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      aria-label={accessibleLabel}
      className="inline-flex items-center gap-1.5 text-sm underline-offset-4 outline-none hover:underline focus-visible:rounded-sm focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <ExternalLink
        className="size-3.5 text-muted-foreground rtl:-scale-x-100"
        aria-hidden="true"
      />
      {label}
    </a>
  );
}

function SourceRows({
  view,
  verified = false,
}: {
  view: PluginDetail;
  /** A custom package whose provenance this installation verified. */
  verified?: boolean;
}) {
  const { t } = useTranslation("plugins");
  return (
    <DetailRows>
      {view.publisher && (
        <DetailRow label={t("store.detail.publisher")}>
          {view.publisher}
        </DetailRow>
      )}
      {view.license && (
        <DetailRow label={t("store.detail.license")}>{view.license}</DetailRow>
      )}
      {view.sourceKind === "marketplace" && (
        <DetailRow label={t("storeDetail.about.source")}>
          {t("storeDetail.about.marketplaceSource")}
        </DetailRow>
      )}
      {view.sourceKind === "custom" && (
        <>
          <DetailRow label={t("storeDetail.about.source")}>
            {t("storeDetail.about.customSource")}
          </DetailRow>
          <DetailRow label={t("storeDetail.about.provenance")}>
            {verified
              ? t("storeDetail.about.verified")
              : t("storeDetail.about.verifiedOnInstall")}
          </DetailRow>
        </>
      )}
    </DetailRows>
  );
}

/**
 * Who publishes the package and where it lives. Each source states what it
 * knows and nothing more: a Marketplace listing is a directory entry, a
 * custom package is not curated, and an included plugin downloads nothing.
 */
export function PackageAboutCard({
  view,
  verified = false,
  listing,
  description,
}: {
  view: PluginDetail;
  /** A custom package whose provenance this installation verified. */
  verified?: boolean;
  /** Another place this plugin is listed. */
  listing?: { href: string; label: string };
  /** Where the package comes from, when the host says it in its own words. */
  description?: string;
}) {
  const { t } = useTranslation("plugins");
  const links = [
    view.repository && {
      key: "repository",
      label: t("store.detail.repository"),
      href: view.repository,
    },
    view.documentation && {
      key: "documentation",
      label: t("store.detail.documentation"),
      href: view.documentation,
    },
    view.issues && {
      key: "issues",
      label: t("storeDetail.about.reportIssue"),
      href: view.issues,
    },
    listing && { key: "listing", ...listing },
  ].filter((link): link is { key: string; label: string; href: string } =>
    Boolean(link),
  );

  return (
    <Card role="region" aria-labelledby="package-about-title">
      <CardHeader>
        <CardTitle id="package-about-title">
          {view.sourceKind === "included"
            ? t("store.sources.included")
            : view.sourceKind === "custom"
              ? t("storeDetail.about.customTitle")
              : t("storeDetail.about.cardTitle")}
        </CardTitle>
        <CardDescription>
          {description ??
            (view.sourceKind === "included"
              ? t("storeDetail.about.noDownload")
              : view.sourceKind === "custom"
                ? t("store.detail.customNote")
                : t("store.detail.officialCatalog"))}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <SourceRows view={view} verified={verified} />
        {view.sourceKind === "custom" && (
          <p className="text-xs text-muted-foreground">
            {t("storeDetail.about.customNotice")}
          </p>
        )}
        {links.length > 0 && (
          <ul aria-label={t("store.detail.links")} className="grid gap-1.5">
            {links.map((link) => (
              <li key={link.key}>
                <ExternalLinkItem href={link.href} label={link.label} />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
