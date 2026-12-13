import { useFirstRunGuide } from "../components/overview/firstRunPreference";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, MonitorCheck } from "lucide-react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import {
  getActivityOverview,
  getPlaybackCompliance,
  listIncidents,
} from "../api/domains/activity";
import { useAuth } from "../auth/AuthProvider";
import { FleetUptimePanel } from "../components/FleetUptimePanel";
import {
  deriveAttention,
  summarizeFleet,
} from "../components/overview/attention";
import { FirstRunGuide } from "../components/overview/FirstRunGuide";
import { ResumeOnboarding, useSetupInvitation } from "./ResumeOnboarding";
import { useNativePairScreen } from "../pairing/useNativePairScreen";
import { ContentHealthSection } from "../components/overview/ContentHealthSection";
import {
  FleetStatus,
  FleetStatusSkeleton,
  type ConfirmedPlaying,
} from "../components/overview/FleetStatus";
import {
  LastDayCard,
  type QueryStatus,
} from "../components/overview/LastDayCard";
import { LoadReveal } from "../components/overview/LoadReveal";
import {
  NeedsAttention,
  NeedsAttentionSkeleton,
} from "../components/overview/NeedsAttention";
import { OnAirSection } from "../components/overview/OnAirSection";
import {
  OverviewRecap,
  OverviewRecapSkeleton,
} from "../components/overview/OverviewRecap";
import { PlayerUpdatesSection } from "../components/overview/PlayerUpdatesSection";
import {
  deriveRecap,
  type RecapIncidents,
  type RecapPlayback,
} from "../components/overview/recap";
import { UpcomingSection } from "../components/overview/UpcomingSection";
import { upcomingChanges } from "../components/overview/upcoming";
import { summarizeUpdates } from "../components/overview/updates";
import { useNow } from "../components/overview/format";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Card } from "../components/ui/card";
import { Button, buttonVariants } from "../components/ui/button";
import { Separator } from "../components/ui/separator";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { Recommendations } from "../guidance/Recommendations";
import { WhatsNew } from "../guidance/WhatsNew";
import { hasCapability } from "../auth/capabilities";

function status(query: { isLoading: boolean; isError: boolean }): QueryStatus {
  return query.isLoading ? "loading" : query.isError ? "error" : "ready";
}

function lastDay() {
  const to = new Date();
  return {
    from: new Date(to.getTime() - 24 * 3_600_000).toISOString(),
    to: to.toISOString(),
  };
}

function EmptyFleet({ canPair }: { canPair: boolean }) {
  const { t } = useTranslation(["activity", "screens"]);
  const openPairScreen = useNativePairScreen();
  return (
    <Empty className="min-h-0 rounded-xl border border-dashed bg-card px-6 py-8">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MonitorCheck aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{t("operations.emptyTitle")}</EmptyTitle>
        <EmptyDescription>{t("operations.emptyDescription")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {canPair ? (
          <Link
            className={buttonVariants({ variant: "default" })}
            to="/screens/add"
            onClick={(event) =>
              void openPairScreen(event, ["add-screen"], "/screens/add")
            }
          >
            {t("screens:setup.title")}
          </Link>
        ) : (
          <p className="text-muted-foreground">{t("operations.pairHint")}</p>
        )}
      </EmptyContent>
    </Empty>
  );
}

function useOperationsDashboardData() {
  const now = useNow();
  const screens = useQuery({
    queryKey: ["screens"],
    queryFn: api.screens,
    refetchInterval: 10_000,
  });
  const schedules = useQuery({
    queryKey: ["schedules"],
    queryFn: () => api.schedules(),
  });
  const deployments = useQuery({
    queryKey: ["update-deployments"],
    queryFn: api.updateDeployments,
    refetchInterval: 15_000,
  });
  const incidents = useQuery({
    queryKey: ["activity", "incidents", "active"],
    queryFn: () => listIncidents({ status: "active" }),
    refetchInterval: 30_000,
  });
  const overview = useQuery({
    queryKey: ["activity", "overview", "home", "24h"],
    queryFn: () => getActivityOverview(lastDay()),
    refetchInterval: 60_000,
  });
  const compliance = useQuery({
    queryKey: ["activity", "compliance", "home", "24h"],
    queryFn: () => getPlaybackCompliance({ ...lastDay(), dimension: "reason" }),
    refetchInterval: 300_000,
  });
  // The same query Fleet health issues for its default window, so the
  // summary sparklines share its cache instead of adding a request.
  const uptime = useQuery({
    queryKey: ["fleet-uptime", "24h"],
    queryFn: () => api.fleetUptime("24h"),
    refetchInterval: 60_000,
  });
  const contentHealth = useQuery({
    queryKey: ["content-health"],
    queryFn: api.contentHealth,
    refetchInterval: 60_000,
  });

  const allScreens = useMemo(() => screens.data?.items ?? [], [screens.data]);
  const attention = useMemo(
    () => deriveAttention(allScreens, incidents.data?.items ?? []),
    [allScreens, incidents.data],
  );
  const summary = useMemo(() => summarizeFleet(allScreens), [allScreens]);
  const upcoming = useMemo(
    () =>
      upcomingChanges(
        (schedules.data?.items ?? []).filter((schedule) => schedule.enabled),
        now,
        schedules.data?.defaultTimezone,
      ),
    [schedules.data, now],
  );
  const updates = useMemo(
    () => summarizeUpdates(deployments.data?.items ?? []),
    [deployments.data],
  );

  const fleet = overview.data?.fleet;
  const confirmed: ConfirmedPlaying = overview.isLoading
    ? { state: "loading" }
    : overview.isError || !fleet
      ? { state: "unavailable" }
      : { state: "ready", playing: fleet.healthy, measured: fleet.measured };
  const recapPlayback: RecapPlayback =
    fleet && !overview.isError
      ? {
          state: "ready",
          healthy: fleet.healthy,
          impaired: fleet.impaired,
          measured: fleet.measured,
        }
      : { state: "unavailable" };
  const recapIncidents: RecapIncidents = incidents.isLoading
    ? "loading"
    : incidents.isError
      ? "failed"
      : "ready";
  const recap = deriveRecap({
    summary,
    attentionCount: attention.length,
    incidents: recapIncidents,
    playback: recapPlayback,
  });

  return {
    screens,
    schedules,
    deployments,
    incidents,
    overview,
    compliance,
    uptime,
    contentHealth,
    allScreens,
    attention,
    summary,
    upcoming,
    updates,
    confirmed,
    recap,
  };
}

/**
 * The operational home. Live state comes first (is the fleet up, what is
 * wrong, what is on air, what is next), then a short measured summary of the
 * last day, then maintenance, then the uptime chart. Every query stands on
 * its own: a failed or slow one degrades its own card and leaves the rest
 * working.
 */
export function OperationsDashboard() {
  const { t } = useTranslation(["activity", "screens", "common"]);
  const auth = useAuth();
  const {
    screens,
    schedules,
    deployments,
    incidents,
    overview,
    compliance,
    uptime,
    contentHealth,
    allScreens,
    attention,
    summary,
    upcoming,
    updates,
    confirmed,
    recap,
  } = useOperationsDashboardData();

  const canPair = hasCapability(auth.status, "screen.pair");
  const emptyInstallation =
    !screens.isLoading && !screens.isError && allScreens.length === 0;

  // Only the account created at installation has an organization-wide first
  // run. Restricted operators still get the scoped, guided Add screen action.
  const owner = canPair && auth.status?.user?.role === "owner";
  const invitation = useSetupInvitation(owner);
  const setup = invitation.onboarding;
  // A finished setup with a recorded first playback no longer needs the
  // guide; the Owner can reopen setup from Settings.
  const firstRun = useFirstRunGuide(
    owner ? auth.status?.user?.id : undefined,
    emptyInstallation,
    screens.isSuccess,
    setup.state === "completed" && setup.firstPlayback !== "none",
  );

  return (
    <div className="mx-auto w-full max-w-[1500px] space-y-4">
      <h1 className="sr-only">{t("operations.title")}</h1>
      {/* Each slot reveals when its own query resolves, so the page settles
          in whatever order the data arrives. A failed load is resolved
          content too: the alert takes the recap's place. */}
      <LoadReveal
        loading={screens.isLoading}
        skeleton={<OverviewRecapSkeleton />}
        variant="deliberate"
      >
        {screens.isError ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" />
            <AlertTitle>{t("operations.loadFailed")}</AlertTitle>
            <AlertDescription>{t("shared.refreshHint")}</AlertDescription>
            <Button variant="outline" onClick={() => void screens.refetch()}>
              {t("common:actions.retry")}
            </Button>
          </Alert>
        ) : (
          recap && <OverviewRecap recap={recap} />
        )}
      </LoadReveal>

      <LoadReveal
        loading={screens.isLoading}
        skeleton={<FleetStatusSkeleton />}
      >
        <div className="space-y-4">
          {firstRun.visible ? (
            <FirstRunGuide onDismiss={firstRun.dismiss} />
          ) : (
            invitation.invited && <ResumeOnboarding />
          )}
          {emptyInstallation
            ? !firstRun.visible && <EmptyFleet canPair={canPair} />
            : !screens.isError && (
                <FleetStatus
                  summary={summary}
                  attentionCount={attention.length}
                  attentionPending={incidents.isLoading}
                  confirmed={confirmed}
                  trend={uptime.data?.buckets}
                />
              )}
        </div>
      </LoadReveal>

      {!firstRun.visible && <WhatsNew />}
      {emptyInstallation && !firstRun.visible && (
        <Recommendations screens={allScreens} attention={[]} />
      )}
      {!emptyInstallation && (
        <>
          {/* One DOM order at every width. Once the content area (not the
              window) is wide enough, the page is a primary column (attention,
              then uptime beside the last-day figures) and a supporting rail
              that spans both rows. The second row takes any extra height, so
              a tall rail never opens a gap under the attention list, and with
              nothing to attend to the uptime row moves up to the top. */}
          <div className="@container/overview">
            <div className="grid items-start gap-4 @min-[40rem]/overview:grid-cols-[minmax(0,1.55fr)_minmax(19rem,0.75fr)] @min-[40rem]/overview:grid-rows-[auto_1fr]">
              <div className="min-w-0 space-y-4 empty:hidden @min-[40rem]/overview:col-start-1">
                {/* Held as a placeholder while it loads so what is below does
                    not drop when the list arrives, then gone if there is
                    nothing to report. */}
                <LoadReveal
                  loading={screens.isLoading || incidents.isLoading}
                  skeleton={<NeedsAttentionSkeleton />}
                >
                  {!screens.isError &&
                    (attention.length > 0 || incidents.isError) && (
                      <NeedsAttention
                        items={attention}
                        incidentsFailed={incidents.isError}
                      />
                    )}
                </LoadReveal>
                {screens.isSuccess && (
                  <Recommendations
                    screens={allScreens}
                    contentHealth={
                      contentHealth.isSuccess ? contentHealth.data : undefined
                    }
                    attention={incidents.isSuccess ? attention : []}
                  />
                )}
              </div>
              <Card
                size="sm"
                className="min-w-0 gap-0 py-0 @min-[40rem]/overview:col-start-2 @min-[40rem]/overview:row-span-2 @min-[40rem]/overview:row-start-1"
              >
                {!screens.isError && (
                  <>
                    <OnAirSection
                      screens={allScreens}
                      isLoading={screens.isLoading}
                    />
                    <Separator />
                  </>
                )}
                <UpcomingSection
                  changes={upcoming}
                  defaultTimezone={schedules.data?.defaultTimezone ?? "UTC"}
                  isLoading={schedules.isLoading}
                  isError={schedules.isError}
                  loaded={schedules.data?.items.length ?? 0}
                  total={schedules.data?.total ?? 0}
                />
                <Separator />
                <ContentHealthSection
                  report={contentHealth.data}
                  isLoading={contentHealth.isLoading}
                  isError={contentHealth.isError}
                />
                <Separator />
                <PlayerUpdatesSection
                  summary={updates}
                  isLoading={deployments.isLoading}
                  isError={deployments.isError}
                />
              </Card>
              <div className="@container/lower min-w-0 @min-[40rem]/overview:col-start-1">
                <div className="grid items-start gap-4 @min-[42rem]/lower:grid-cols-[minmax(0,1fr)_15rem]">
                  <div className="min-w-0">
                    <FleetUptimePanel />
                  </div>
                  <LastDayCard
                    overview={overview.data}
                    overviewStatus={status(overview)}
                    compliance={compliance.data}
                    complianceStatus={status(compliance)}
                  />
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
