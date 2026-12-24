import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  DatabaseBackup,
  Layers,
  Monitor,
  RefreshCw,
  ShieldCheck,
  X,
  PlayCircle,
  Lightbulb,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { api } from "../api/client";
import type { Screen, ContentHealthReport } from "../api/types";
import { useCapabilities } from "../auth/capabilities";
import { playerUpdateQueries } from "../data/playerUpdates";
import type { AttentionItem } from "../components/overview/attention";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "../components/ui/card";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "../components/ui/item";
import { Button, buttonVariants } from "../components/ui/button";
import { useGuidanceDismissals } from "./dismissals";
import { deriveGuidance, type GuidanceItem, type GuidanceId } from "./model";

const icons: Record<GuidanceId, LucideIcon> = {
  legacy: Monitor,
  updates: RefreshCw,
  backups: DatabaseBackup,
  https: ShieldCheck,
  unassigned: Layers,
  groups: Monitor,
  playback: PlayCircle,
};

function RecommendationRow({
  item,
  dismiss,
}: {
  item: GuidanceItem;
  dismiss: () => void;
}) {
  const { t } = useTranslation("common");
  const Icon = icons[item.id];
  const title = t(`guidance.${item.id}.title`);
  return (
    <Item size="sm" className="rounded-none px-0 not-first:border-t">
      <ItemMedia variant="icon">
        <Icon aria-hidden="true" />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none">{title}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {t(`guidance.${item.id}.body`, { count: item.count ?? 0 })}
        </ItemDescription>
      </ItemContent>
      {/* Beside the text where there is room; under it on a phone. */}
      <Link
        aria-label={`${t("guidance.review")}: ${title}`}
        to={item.path}
        className={buttonVariants({
          variant: "link",
          size: "sm",
          className:
            "h-auto w-fit justify-start p-0 whitespace-normal max-sm:order-last max-sm:basis-full max-sm:ps-6.5 any-pointer-coarse:-my-1.5",
        })}
      >
        {t("guidance.review")} <ArrowRight aria-hidden="true" />
      </Link>
      <Button
        variant="ghost"
        size="icon-sm"
        className="-me-2 -mt-1 self-start any-pointer-coarse:-mt-2.5"
        aria-label={t("guidance.dismiss", { title })}
        onClick={dismiss}
      >
        <X aria-hidden="true" />
      </Button>
    </Item>
  );
}

// Hide the entire card if all rows have been dismissed.
function RecommendationList({ items }: { items: GuidanceItem[] }) {
  const { t } = useTranslation("common");
  const { dismissed, dismiss } = useGuidanceDismissals(items);
  const visible = items.filter((item) => !dismissed.has(item.id));
  if (!visible.length) return null;
  return (
    <Card size="sm" className="min-w-0 gap-1 pb-2">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Lightbulb aria-hidden="true" className="size-4" />
          {t("guidance.title")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {visible.map((item) => (
          <RecommendationRow
            key={item.id}
            item={item}
            dismiss={() => dismiss(item)}
          />
        ))}
      </CardContent>
    </Card>
  );
}

export function Recommendations({
  screens,
  contentHealth,
  attention,
}: {
  screens: Screen[];
  contentHealth?: ContentHealthReport;
  attention: AttentionItem[];
}) {
  const { can, isOwner } = useCapabilities();
  const canManage = can("screen.manage");
  const canUpdate = can("player.releases");
  const updates = useQuery({
    ...playerUpdateQueries.recommendations(),
    enabled: canUpdate,
  });
  const backups = useQuery({
    queryKey: ["backups"],
    queryFn: api.backups,
    enabled: isOwner,
    retry: false,
    refetchInterval: 60_000,
  });
  const groups = useQuery({
    queryKey: ["screen-groups", "guidance"],
    queryFn: () => api.screenGroupPage("", 1),
    enabled: canManage && screens.length >= 2,
    retry: false,
  });
  const items = deriveGuidance({
    screens,
    updates: updates.isSuccess ? updates.data.items : undefined,
    backups: isOwner && backups.isSuccess ? backups.data : undefined,
    groupCount: groups.isSuccess ? groups.data.total : undefined,
    contentHealth,
    attention,
    insecure:
      can("system.manage") &&
      window.location.protocol === "http:" &&
      window.isSecureContext === false,
    canManage,
    canAssign: can("screen.assign"),
    canUpdate,
    canActivity: can("activity.read"),
    now: Date.now(),
  });
  return <RecommendationList items={items} />;
}
