import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CircleCheck, Info } from "lucide-react";
import {
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@tilecast/ui/item";
import { Skeleton } from "@tilecast/ui/skeleton";
import { CapabilityItem, ContributionItem, ItemRow } from "./capability-items";
import {
  aboutParagraphs,
  capabilityRowKey,
  type CapabilityRow,
  type ContributionRow,
  type PluginDetail,
  type PluginRequirement,
} from "./plugin-model";

/** A readable page section: an h2 and its content, no surrounding card. */
export function DetailSection({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="grid gap-3">
      <div className="grid gap-0.5">
        <h2 id={id} className="text-lg font-semibold tracking-tight">
          {title}
        </h2>
        {description && (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {children}
    </section>
  );
}

function Pending({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-sm text-muted-foreground">
      <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      {children}
    </p>
  );
}

/**
 * What the plugin is, in its own words: the listing's long description,
 * shown only when it says more than the short description in the hero. Where
 * it comes from is the sidebar card's job. Plain text only, so a description
 * can never carry markup into the page. Notes stay visible even without a
 * long description.
 */
export function AboutSection({
  view,
  notes,
}: {
  view: Pick<PluginDetail, "description" | "longDescription">;
  /** What the host has to say about this plugin. */
  notes?: ReactNode;
}) {
  const { t } = useTranslation("plugins");
  const paragraphs = aboutParagraphs(view);
  if (paragraphs.length === 0) {
    return notes ? <div className="grid gap-3">{notes}</div> : null;
  }
  return (
    <DetailSection id="detail-about" title={t("storeDetail.about.title")}>
      <div className="grid max-w-prose gap-3">
        {paragraphs.map((paragraph) => (
          <p
            key={paragraph}
            className="text-sm/relaxed whitespace-pre-line text-muted-foreground"
          >
            {paragraph}
          </p>
        ))}
      </div>
      {notes}
    </DetailSection>
  );
}

/**
 * What the package adds to Studio. A host that has not read the package says
 * so instead of guessing.
 */
export function ContributionsSection({
  contributions,
  loading = false,
}: {
  /** Null when the host has not seen the package manifest yet. */
  contributions: ContributionRow[] | null;
  loading?: boolean;
}) {
  const { t } = useTranslation("plugins");
  return (
    <DetailSection id="detail-adds" title={t("storeDetail.adds.title")}>
      {loading ? (
        <Skeleton className="h-16 rounded-lg" />
      ) : contributions === null ? (
        <Pending>{t("storeDetail.adds.pending")}</Pending>
      ) : contributions.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("storeDetail.adds.none")}
        </p>
      ) : (
        <ItemGroup render={<ul />} className="gap-0">
          {contributions.map((row, index) => (
            <ContributionItem key={row.key} row={row} separated={index > 0} />
          ))}
        </ItemGroup>
      )}
    </DetailSection>
  );
}

/** The capabilities a plugin requests, as sentences. */
export function CapabilitiesSection({
  rows,
  loading = false,
}: {
  /** Null when the host has not seen the package manifest yet. */
  rows: CapabilityRow[] | null;
  loading?: boolean;
}) {
  const { t } = useTranslation("plugins");
  return (
    <DetailSection
      id="detail-permissions"
      title={t("storeDetail.permissions.title")}
    >
      {loading ? (
        <Skeleton className="h-16 rounded-lg" />
      ) : rows === null ? (
        <Pending>{t("storeDetail.permissions.pending")}</Pending>
      ) : rows.length === 0 ? (
        <NoSpecialPermissions />
      ) : (
        <ItemGroup render={<ul />} className="gap-0">
          {rows.map((row, index) => (
            <CapabilityItem
              key={capabilityRowKey(row)}
              row={row}
              separated={index > 0}
            />
          ))}
        </ItemGroup>
      )}
    </DetailSection>
  );
}

function NoSpecialPermissions() {
  const { t } = useTranslation("plugins");
  return (
    <div className="grid gap-0.5 text-sm">
      <p className="flex items-center gap-2 font-medium">
        <CircleCheck className="size-4" aria-hidden="true" />
        {t("storeDetail.permissions.noneTitle")}
      </p>
      <p className="text-muted-foreground">
        {t("storeDetail.permissions.noneBody")}
      </p>
    </div>
  );
}

/**
 * What an included plugin needs from the installation. External packages
 * have one requirement, the Tilecast release, and the sidebar already
 * carries it, so the section appears only when there is something to say
 * beyond that.
 */
export function RequirementsSection({
  requirements,
}: {
  requirements: readonly PluginRequirement[];
}) {
  const { t } = useTranslation("plugins");
  if (requirements.length === 0) return null;
  return (
    <DetailSection
      id="detail-requirements"
      title={t("storeDetail.requirements.title")}
    >
      <ItemGroup render={<ul />} className="gap-0">
        {requirements.map((requirement, index) => (
          <ItemRow
            key={requirement.kind + requirement.label}
            separated={index > 0}
          >
            <ItemMedia variant="icon">
              <CircleCheck aria-hidden="true" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{requirement.label}</ItemTitle>
              {requirement.description && (
                <ItemDescription className="line-clamp-none">
                  {requirement.description}
                </ItemDescription>
              )}
            </ItemContent>
          </ItemRow>
        ))}
      </ItemGroup>
    </DetailSection>
  );
}
