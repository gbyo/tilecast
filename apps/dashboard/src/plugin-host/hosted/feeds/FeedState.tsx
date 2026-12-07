import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { feedState } from "./model";

const variants = {
  pending: "outline",
  healthy: "secondary",
  empty: "outline",
  stale: "destructive",
  expired: "destructive",
  failed: "destructive",
} as const;

/** The state of a feed dataset, in words. */
export function FeedStateBadge({ state }: { state: string }) {
  const { t } = useTranslation("plugins");
  const known = feedState(state);
  return (
    <Badge variant={variants[known]}>{t(`hosted.feeds.state.${known}`)}</Badge>
  );
}

/** What a state that needs attention means for the screens. */
export function FeedStateNotice({ state }: { state: string }) {
  const { t } = useTranslation("plugins");
  const known = feedState(state);
  if (known !== "pending" && known !== "expired" && known !== "failed")
    return null;
  return (
    <Alert variant={known === "pending" ? "default" : "destructive"}>
      <AlertDescription>
        {t(`hosted.feeds.stateHelp.${known}`)}
      </AlertDescription>
    </Alert>
  );
}
