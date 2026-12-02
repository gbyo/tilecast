import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";
import { api } from "@/api/client";
import type { ScreenGroup } from "@/api/types";
import { useAuth } from "@/auth/AuthProvider";
import { hasCapability } from "@/auth/capabilities";
import { AirPlayPresentDialog } from "@/components/AirPlayPresentDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { screenQueries, SCREEN_STATUS_REFRESH_MS } from "@/data/screens";
import { apiErrorMessage } from "@/i18n";
import { AddScreensPicker } from "@/screens/groups/AddScreensPicker";
import { canManageGroups } from "@/screens/groups/displayGroupModel";
import { useDisplayGroupAirPlayCapabilities } from "@/screens/groups/useDisplayGroupAirPlayCapabilities";
import { useNativePresentation } from "./presentationContext";

function Unavailable() {
  const { t } = useTranslation("navigation");
  return (
    <div className="p-4">
      <Alert variant="destructive">
        <AlertDescription>{t("access.deniedDescription")}</AlertDescription>
      </Alert>
    </div>
  );
}

function Loading({ error }: { error?: unknown }) {
  return (
    <div className="p-4">
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
        </Alert>
      ) : (
        <Spinner />
      )}
    </div>
  );
}

export function AddScreensPresentation() {
  const { id = "" } = useParams();
  const auth = useAuth();
  const presentation = useNativePresentation();
  const allowed = canManageGroups(auth.status);
  const group = useQuery({
    queryKey: ["screen-groups", id],
    queryFn: () => api.screenGroup(id),
    enabled: allowed && Boolean(id),
    refetchOnMount: "always",
  });
  if (!allowed || !id) return <Unavailable />;
  if (group.error || !group.data || !group.isFetchedAfterMount)
    return <Loading error={group.error} />;
  return (
    <AddScreensPicker
      embedded
      open
      group={group.data}
      onOpenChange={(open) => {
        if (!open) presentation?.close();
      }}
    />
  );
}

export function AirPlayPresentation() {
  const { id = "", targetType } = useParams();
  const auth = useAuth();
  if (!id) return <Unavailable />;
  if (targetType === "group" && canManageGroups(auth.status))
    return <GroupAirPlayPresentation id={id} />;
  if (targetType === "screen" && hasCapability(auth.status, "screen.assign"))
    return <ScreenAirPlayPresentation id={id} />;
  return <Unavailable />;
}

function GroupAirPlayPresentation({ id }: { id: string }) {
  const group = useQuery({
    queryKey: ["screen-groups", id],
    queryFn: () => api.screenGroup(id),
    refetchOnMount: "always",
  });
  if (group.error || !group.data || !group.isFetchedAfterMount)
    return <Loading error={group.error} />;
  return <GroupAirPlayBody group={group.data} />;
}

function GroupAirPlayBody({ group }: { group: ScreenGroup }) {
  const { t } = useTranslation("screens");
  const auth = useAuth();
  const presentation = useNativePresentation();
  const airplay = useDisplayGroupAirPlayCapabilities(group.screens);
  return (
    <AirPlayPresentDialog
      embedded
      open
      targetType="group"
      targetId={group.id}
      destinationName={group.name}
      displayCount={group.membershipCount}
      csrfToken={auth.status?.csrfToken ?? ""}
      capabilities={airplay.capabilities}
      capabilityLoading={airplay.loading}
      capabilityError={airplay.error}
      audioDisplayName={
        group.presentationGatewayScreenId
          ? group.screens.find(
              (screen) => screen.id === group.presentationGatewayScreenId,
            )?.name
          : t("groups.detail.audioAutomatic")
      }
      onClose={() => presentation?.close()}
    />
  );
}

function ScreenAirPlayPresentation({ id }: { id: string }) {
  const auth = useAuth();
  const presentation = useNativePresentation();
  const screen = useQuery({
    ...screenQueries.detail(id),
    refetchOnMount: "always",
  });
  const reliability = useQuery({
    ...screenQueries.reliability(id),
    refetchInterval: SCREEN_STATUS_REFRESH_MS,
  });
  if (screen.error || !screen.data || !screen.isFetchedAfterMount)
    return <Loading error={screen.error} />;
  if (screen.data.platform.toLowerCase() !== "linux") return <Unavailable />;
  return (
    <AirPlayPresentDialog
      embedded
      open
      targetType="screen"
      targetId={id}
      destinationName={screen.data.name}
      displayCount={1}
      csrfToken={auth.status?.csrfToken ?? ""}
      capability={reliability.data}
      capabilityLoading={reliability.isPending}
      capabilityError={
        reliability.error ? apiErrorMessage(reliability.error) : undefined
      }
      audioDisplayName={screen.data.name}
      onClose={() => presentation?.close()}
    />
  );
}
