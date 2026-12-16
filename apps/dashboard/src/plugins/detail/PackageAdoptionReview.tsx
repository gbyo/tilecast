import { useId } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert, Database, ListVideo, PanelsTopLeft } from "lucide-react";
import type { PackageAdoptionPlan } from "../../api/types";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Checkbox } from "../../components/ui/checkbox";
import { Field, FieldLabel } from "../../components/ui/field";
import {
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../../components/ui/item";
import { ItemRow } from "@tilecast/catalog/plugins";
import { ReviewSection } from "./ReviewSection";

/**
 * The legacy managed presentation that an update hands to a feed, and the
 * operator's confirmation. The Playlist and Widget stay as they are; only the
 * data changes owner (docs/packages.md#legacy-managed-presentations).
 */
export function PackageAdoptionReview({
  plan,
  confirmed,
  onConfirmedChange,
  disabled,
}: {
  plan: PackageAdoptionPlan;
  confirmed: boolean;
  onConfirmedChange: (confirmed: boolean) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation("plugins");
  const id = useId();
  const rows = [
    {
      key: "playlist",
      icon: ListVideo,
      title: plan.playlist.name,
      description: t("storeDetail.adoption.playlist", { count: plan.uses }),
    },
    {
      key: "widget",
      icon: PanelsTopLeft,
      title: plan.widget.name,
      description: t("storeDetail.adoption.widget"),
    },
    {
      key: "dataSource",
      icon: Database,
      title: plan.dataSource.name,
      description: t("storeDetail.adoption.dataSource", {
        feed: plan.feedTitle,
      }),
    },
  ];
  return (
    <ReviewSection title={t("storeDetail.adoption.title")}>
      <p className="text-sm text-muted-foreground">
        {t("storeDetail.adoption.body", { feed: plan.feedTitle })}
      </p>
      <ItemGroup render={<ul />} className="gap-2">
        {rows.map((row) => (
          <ItemRow key={row.key} variant="muted">
            <ItemMedia variant="icon">
              <row.icon aria-hidden="true" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{row.title}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {row.description}
              </ItemDescription>
            </ItemContent>
          </ItemRow>
        ))}
      </ItemGroup>
      {plan.blocked.length > 0 ? (
        <Alert variant="destructive">
          <CircleAlert aria-hidden="true" />
          <AlertTitle>{t("storeDetail.adoption.blockedTitle")}</AlertTitle>
          <AlertDescription>
            {t("storeDetail.adoption.blocked", {
              count: plan.blocked.length,
              screens: plan.blocked.join(", "),
            })}
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {t("storeDetail.adoption.afterwards")}
          </p>
          <Field orientation="horizontal" className="items-center">
            <Checkbox
              id={id}
              checked={confirmed}
              disabled={disabled}
              onCheckedChange={(checked) => onConfirmedChange(checked === true)}
            />
            <FieldLabel htmlFor={id}>
              {t("storeDetail.adoption.confirm", { feed: plan.feedTitle })}
            </FieldLabel>
          </Field>
        </>
      )}
    </ReviewSection>
  );
}
