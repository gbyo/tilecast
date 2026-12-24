import type { CompatibilityProfile } from "../../guidance/PlayerCompatibilityHelp";
import { GuidanceNotice } from "../../guidance/GuidanceNotice";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { CircleAlert, Pointer } from "lucide-react";
import type { PlaylistAssignment } from "../../api/types";
import { PlaylistPicker } from "../../components/content-picker/PlaylistPicker";
import { AssignmentErrorAlert } from "../../components/AssignmentErrorAlert";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";
import { ActionMenuButton } from "../../components/studio/ActionMenu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../../components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "../../components/ui/item";
import { Separator } from "../../components/ui/separator";
import { Skeleton } from "../../components/ui/skeleton";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { useCapabilities } from "../../auth/capabilities";
import { QuickPublishDialog } from "../../setup/QuickPublishDialog";
import {
  AssignmentScopeDialog,
  useDefaultContentChange,
  type DefaultContentChangeState,
} from "./defaultContentChange";
import {
  expectedNow,
  playbackFaults,
  type PlaybackPlan,
} from "./screenPlaybackModel";

const humanize = (value: string) => value.replaceAll("_", " ");

function formatWindow(
  window: { start?: string; end?: string } | undefined,
  locale: string,
): string | null {
  if (!window?.start || !window?.end) return null;
  const options: Intl.DateTimeFormatOptions = {
    hour: "numeric",
    minute: "2-digit",
  };
  const start = new Date(window.start).toLocaleTimeString(locale, options);
  const end = new Date(window.end).toLocaleTimeString(locale, options);
  return `${start}–${end}`;
}

function ExpectedNowSection({
  screenId,
  plan,
  planLoading,
  planError,
  assignment,
  screenStatus,
  lastContactAt,
  onExplain,
}: {
  screenId: string;
  plan?: PlaybackPlan;
  planLoading: boolean;
  planError: unknown;
  assignment?: PlaylistAssignment;
  screenStatus: string;
  lastContactAt?: string;
  onExplain: () => void;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const locale = useFormatLocale();
  const expected = expectedNow(plan);

  if (planLoading && !plan) {
    return (
      <div
        role="status"
        aria-label={t("playback.loadingExpected")}
        className="space-y-2"
      >
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  }
  if (planError && !plan) {
    return (
      <Alert variant="destructive">
        <CircleAlert aria-hidden="true" />
        <AlertTitle>{t("playback.expectedLoadError")}</AlertTitle>
        <AlertDescription>{apiErrorMessage(planError)}</AlertDescription>
      </Alert>
    );
  }

  const syncLabel = assignment?.synchronizationStatus
    ? t(
        `playbackPlan.synchronizationStatus.${assignment.synchronizationStatus}`,
      )
    : null;
  const playbackPart =
    assignment?.playbackState?.trim() ||
    (screenStatus === "online"
      ? t("shared.notReported")
      : t(`status.${screenStatus}`, {
          defaultValue: humanize(screenStatus),
        }));
  // A cached "playing" report must not make a disconnected screen look live.
  const connectionStatus = t(`status.${screenStatus}`, {
    defaultValue: humanize(screenStatus),
  });
  const playerLine =
    screenStatus !== "online"
      ? lastContactAt
        ? t("playback.playerOffline", {
            status: connectionStatus,
            at: new Date(lastContactAt).toLocaleString(locale),
          })
        : t("playback.playerBare", { state: connectionStatus })
      : syncLabel
        ? t("playback.player", { state: playbackPart, sync: syncLabel })
        : t("playback.playerBare", { state: playbackPart });

  const context = (() => {
    if (!expected) return t("playback.noExpectedContent");
    switch (expected.source) {
      case "schedule": {
        const window = formatWindow(expected.window, locale);
        return window
          ? t("playback.expectedScheduledWindow", {
              name: expected.scheduleName,
              window,
            })
          : t("playback.expectedScheduled", {
              name: expected.scheduleName,
            });
      }
      case "takeover":
        return t("playback.takeoverOverrides");
      case "quick_present":
        return t("playback.showNowOverrides");
      default:
        return t("playback.noOverride");
    }
  })();

  return (
    <section aria-labelledby={`${screenId}-expected`} className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`${screenId}-expected`} className="text-sm font-semibold">
          {t("playback.expectedNow")}
        </h3>
        <Button variant="ghost" size="sm" onClick={onExplain}>
          {t("playback.whyThis")}
        </Button>
      </div>
      <ItemGroup className="mt-1">
        <Item size="sm" className="px-0">
          <ItemContent>
            <ItemTitle className="line-clamp-none flex flex-wrap items-center gap-2 text-base">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {expected?.name ?? t("playback.missingContent")}
              </span>
              {expected && (
                <Badge variant="secondary">
                  {t(`playback.sources.${expected.source}`)}
                </Badge>
              )}
            </ItemTitle>
            <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
              {context}
            </ItemDescription>
            <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
              {playerLine}
            </ItemDescription>
          </ItemContent>
        </Item>
      </ItemGroup>
    </section>
  );
}

function DefaultContentSection({
  screenId,
  screenName,
  compatibilityProfile,
  assignment,
  assignmentLoading,
  canManage,
  csrfToken,
}: {
  screenId: string;
  screenName: string;
  compatibilityProfile?: CompatibilityProfile;
  assignment?: PlaylistAssignment;
  assignmentLoading: boolean;
  canManage: boolean;
  csrfToken: string;
}) {
  const { t } = useTranslation(["screens", "common", "setup"]);
  const { can } = useCapabilities();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  // Failures surface on the card itself, so any open picker or scope
  // confirmation closes: the server message must stay visible.
  const change = useDefaultContentChange({
    screenId,
    assignment,
    csrfToken,
    onAssigned: () => setPickerOpen(false),
    onFailed: () => setPickerOpen(false),
  });
  const { content, group, commit } = change;
  const requestChange = change.request;

  if (assignmentLoading && !assignment) {
    return (
      <div
        role="status"
        aria-label={t("playback.loadingDefault")}
        className="space-y-2"
      >
        <Skeleton className="h-5 w-1/2" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  }

  return (
    <section aria-labelledby={`${screenId}-default`} className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`${screenId}-default`} className="text-sm font-semibold">
          {t("playback.defaultTitle")}
        </h3>
        {group && <Badge variant="outline">{t("playback.groupManaged")}</Badge>}
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        {t("playback.defaultBody")}
      </p>

      {canManage && fallsBackToSchedules(assignment, content) && (
        <div className="mt-3">
          <GuidanceNotice id="fallback" warning />
        </div>
      )}
      {content.state === "none" ? (
        <NoDefaultContent
          canManage={canManage}
          canPublish={can("playlist.edit") && can("media.upload")}
          onChoose={() => setPickerOpen(true)}
          onPublish={() => setPublishOpen(true)}
        />
      ) : (
        <AssignedDefaultContent
          content={content}
          group={group}
          canManage={canManage}
          onChange={() => setPickerOpen(true)}
          onRemove={() => requestChange({ kind: "remove" })}
        />
      )}
      {assignment?.interaction && (
        <TouchState interaction={assignment.interaction} group={group?.name} />
      )}

      <PlaylistPicker
        open={pickerOpen}
        title={t("playback.pickerTitle")}
        description={t("playback.pickerDescription")}
        compatibilityProfile={compatibilityProfile}
        confirmLabel={
          commit.isPending
            ? t("common:status.loading")
            : t("playback.pickerConfirm")
        }
        includeLayouts
        selectedId={content.state === "assigned" ? content.id : undefined}
        onConfirm={(choice) => requestChange({ kind: "assign", choice })}
        onConfirmPackagePlaylist={(playlist) =>
          requestChange({ kind: "assignPackage", playlist })
        }
        onClose={() => {
          if (!commit.isPending) setPickerOpen(false);
        }}
      />

      <AssignmentScopeDialog change={change} screenName={screenName} />
      <QuickPublishDialog
        open={publishOpen}
        screenId={screenId}
        onClose={() => setPublishOpen(false)}
      />

      {commit.isError && (
        <AssignmentErrorAlert
          className="mt-3"
          title={t("playback.assignError")}
          error={commit.error}
        />
      )}
    </section>
  );
}

const touchLimitationKeys = {
  display_group: "playback.touchDisplayGroup",
  turned_off: "playback.touchTurnedOff",
  player_unsupported: "playback.touchPlayerUnsupported",
} as const;

/** Whether visitors can use the tap actions of the default content here. */
function TouchState({
  interaction,
  group,
}: {
  interaction: NonNullable<PlaylistAssignment["interaction"]>;
  group?: string;
}) {
  const { t } = useTranslation("screens");
  const locale = useFormatLocale();
  if (interaction.limitation)
    return (
      <Alert className="mt-3">
        <Pointer aria-hidden="true" />
        <AlertTitle>{t("playback.touchOffTitle")}</AlertTitle>
        <AlertDescription>
          {t(touchLimitationKeys[interaction.limitation], { group })}
        </AlertDescription>
      </Alert>
    );
  return (
    <p className="mt-2 flex items-start gap-2 text-sm text-muted-foreground">
      <Pointer className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      {interaction.lastSessionAt
        ? t("playback.touchLastUsed", {
            at: new Date(interaction.lastSessionAt).toLocaleString(locale),
          })
        : t("playback.touchNotUsed")}
    </p>
  );
}

type DefaultContent = DefaultContentChangeState["content"];

/** A schedule plays, but nothing covers the gaps between its windows. */
function fallsBackToSchedules(
  assignment: PlaylistAssignment | undefined,
  content: DefaultContent,
) {
  return Boolean(
    assignment &&
    content.state === "none" &&
    assignment.relevantSchedules?.some(
      (schedule) => schedule.presentationType !== "display_control",
    ),
  );
}

function NoDefaultContent({
  canManage,
  canPublish,
  onChoose,
  onPublish,
}: {
  canManage: boolean;
  canPublish: boolean;
  onChoose: () => void;
  onPublish: () => void;
}) {
  const { t } = useTranslation(["screens", "setup"]);
  return (
    <Empty className="mt-3 gap-2 border border-dashed py-6">
      <EmptyHeader>
        <EmptyTitle className="text-sm">
          {t("playback.noDefaultTitle")}
        </EmptyTitle>
        <EmptyDescription>{t("playback.noDefaultBody")}</EmptyDescription>
      </EmptyHeader>
      {canManage && (
        <EmptyContent className="flex-row flex-wrap justify-center">
          <Button size="sm" onClick={onChoose}>
            {t("playback.chooseDefault")}
          </Button>
          {canPublish && (
            <Button size="sm" variant="outline" onClick={onPublish}>
              {t("setup:publish.openFromScreen")}
            </Button>
          )}
        </EmptyContent>
      )}
    </Empty>
  );
}

function AssignedDefaultContent({
  content,
  group,
  canManage,
  onChange,
  onRemove,
}: {
  content: Exclude<DefaultContent, { state: "none" }>;
  group: DefaultContentChangeState["group"];
  canManage: boolean;
  onChange: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation("screens");
  return (
    <ItemGroup className="mt-1">
      <Item size="sm" className="px-0">
        <ItemContent className="max-sm:basis-full">
          <ItemTitle className="line-clamp-none text-base [overflow-wrap:anywhere]">
            {content.name ?? t("playback.missingContent")}
          </ItemTitle>
          <ItemDescription>
            {t(`playbackPlan.types.${content.kind}`)}
            {content.revision != null &&
              ` · ${t("playback.revision", { revision: content.revision })}`}
          </ItemDescription>
          {group && (
            <ItemDescription>
              <Link
                to={`/groups/${group.id}`}
                className="underline underline-offset-4"
              >
                {group.name}
              </Link>
            </ItemDescription>
          )}
        </ItemContent>
        {canManage && (
          <ItemActions className="min-w-0 flex-wrap items-center">
            <Button
              size="sm"
              variant="outline"
              className="h-auto min-w-0 whitespace-normal py-1.5 text-start [overflow-wrap:anywhere]"
              onClick={onChange}
            >
              {group
                ? t("playback.changeForGroup", { name: group.name })
                : t("playback.changeDefault")}
            </Button>
            <ActionMenuButton
              label={t("playback.moreDefaultActions")}
              variant="ghost"
              size="icon-sm"
              actions={[
                {
                  actions: [
                    {
                      id: "remove",
                      label: t("playback.removeDefault"),
                      icon: "remove",
                      role: "destructive",
                      onSelect: onRemove,
                    },
                  ],
                },
              ]}
            />
          </ItemActions>
        )}
      </Item>
    </ItemGroup>
  );
}

function PlaybackFaults({
  assignment,
  onOpenDiagnostics,
}: {
  assignment?: PlaylistAssignment;
  onOpenDiagnostics: () => void;
}) {
  const { t } = useTranslation("screens");
  const faults = playbackFaults(assignment);
  if (faults.length === 0) return null;
  return (
    <div className="space-y-2">
      {faults.map((fault) => {
        if (fault.kind === "clock") {
          return (
            <Alert key={fault.kind}>
              <CircleAlert aria-hidden="true" />
              <AlertTitle>{t("detail.clockTitle")}</AlertTitle>
              <AlertDescription>
                {t("detail.clockBody")}{" "}
                <Button variant="link" size="sm" onClick={onOpenDiagnostics}>
                  {t("playback.viewDiagnostics")}
                </Button>
              </AlertDescription>
            </Alert>
          );
        }
        if (fault.kind === "schedule") {
          return (
            <Alert key={fault.kind} variant="destructive">
              <CircleAlert aria-hidden="true" />
              <AlertTitle>{t("detail.scheduleEvalTitle")}</AlertTitle>
              <AlertDescription>{fault.message}</AlertDescription>
            </Alert>
          );
        }
        if (fault.kind === "website") {
          return (
            <Alert key={fault.kind} variant="destructive">
              <CircleAlert aria-hidden="true" />
              <AlertTitle>{t("detail.websiteTitle")}</AlertTitle>
              <AlertDescription>
                {fault.message?.replaceAll("_", " ") ??
                  t("detail.websiteUnknown")}
              </AlertDescription>
            </Alert>
          );
        }
        const errorKind =
          fault.kind === "synchronization"
            ? "sync"
            : fault.kind === "playback"
              ? "playback"
              : "config";
        return (
          <Alert key={fault.kind} variant="destructive">
            <CircleAlert aria-hidden="true" />
            <AlertTitle>
              {t("detail.categorizedError", {
                kind: t(`detail.errorKind.${errorKind}`),
              })}
            </AlertTitle>
            <AlertDescription>{fault.message}</AlertDescription>
          </Alert>
        );
      })}
    </div>
  );
}

export function ScreenPlaybackCard({
  screenId,
  screenName,
  compatibilityProfile,
  screenStatus,
  lastContactAt,
  assignment,
  assignmentLoading,
  assignmentError,
  plan,
  planLoading,
  planError,
  canManage,
  csrfToken,
  onExplain,
  onOpenDiagnostics,
}: {
  screenId: string;
  screenName: string;
  compatibilityProfile?: CompatibilityProfile;
  screenStatus: string;
  lastContactAt?: string;
  assignment?: PlaylistAssignment;
  assignmentLoading: boolean;
  assignmentError: unknown;
  plan?: PlaybackPlan;
  planLoading: boolean;
  planError: unknown;
  canManage: boolean;
  csrfToken: string;
  onExplain: () => void;
  onOpenDiagnostics: () => void;
}) {
  const { t } = useTranslation("screens");
  return (
    <Card id="screen-content" className="min-w-0 scroll-mt-20">
      <CardHeader>
        <CardTitle>{t("playback.title")}</CardTitle>
        <CardDescription className="max-sm:col-span-full">
          {t("playback.body")}
        </CardDescription>
        <CardAction className="max-sm:row-end-2">
          <Button variant="ghost" size="sm" onClick={onOpenDiagnostics}>
            {t("detail.diagnostics")}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="min-w-0 space-y-5">
        <ExpectedNowSection
          screenId={screenId}
          plan={plan}
          planLoading={planLoading}
          planError={planError}
          assignment={assignment}
          screenStatus={screenStatus}
          lastContactAt={lastContactAt}
          onExplain={onExplain}
        />
        <Separator />
        <DefaultContentSection
          screenId={screenId}
          screenName={screenName}
          compatibilityProfile={compatibilityProfile}
          assignment={assignment}
          assignmentLoading={assignmentLoading}
          canManage={canManage}
          csrfToken={csrfToken}
        />
        {assignmentError != null && (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" />
            <AlertTitle>{t("detail.assignLoadError")}</AlertTitle>
            <AlertDescription>
              {apiErrorMessage(assignmentError)}
            </AlertDescription>
          </Alert>
        )}
        <PlaybackFaults
          assignment={assignment}
          onOpenDiagnostics={onOpenDiagnostics}
        />
      </CardContent>
    </Card>
  );
}
