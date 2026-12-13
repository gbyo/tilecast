import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { useMutation } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { api } from "../api/client";
import type { Asset, PlaylistAssignment, Screen } from "../api/types";
import { useCapabilities } from "../auth/capabilities";
import { MediaUploadPanel } from "../components/content-picker/MediaUploadPanel";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Field, FieldDescription, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { Spinner } from "../components/ui/spinner";
import { apiErrorMessage } from "../i18n";
import { finishPublish, publishFromAssets } from "./publishFromAssets";
import {
  SetupAssignmentError,
  SetupScopeConfirmation,
  useSetupAssignment,
} from "./SetupAssignment";
import type { SetupIntent } from "./setupJourney";

function move<T>(items: readonly T[], from: number, to: number) {
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}

function MediaOrder({
  assets,
  onChange,
}: {
  assets: readonly Asset[];
  onChange: (assets: Asset[]) => void;
}) {
  const { t } = useTranslation("setup");
  if (assets.length === 0) return null;
  return (
    <ol aria-label={t("publish.order")} className="grid gap-2">
      {assets.map((asset, index) => (
        <li
          key={asset.id}
          className="flex items-center gap-2 rounded-lg border p-2 text-sm"
        >
          <span className="w-6 text-center text-muted-foreground tabular-nums">
            {index + 1}
          </span>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            {asset.name}
            {asset.processingStatus !== "ready" ? (
              <span className="ml-2 text-muted-foreground">
                {asset.processingStatus === "failed"
                  ? t("publish.itemFailed")
                  : t("publish.itemProcessing")}
              </span>
            ) : null}
          </span>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t("publish.moveUp", { name: asset.name })}
            disabled={index === 0}
            onClick={() => onChange(move(assets, index, index - 1))}
          >
            <ArrowUp aria-hidden="true" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t("publish.moveDown", { name: asset.name })}
            disabled={index === assets.length - 1}
            onClick={() => onChange(move(assets, index, index + 1))}
          >
            <ArrowDown aria-hidden="true" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t("publish.leaveOut", { name: asset.name })}
            onClick={() =>
              onChange(assets.filter((item) => item.id !== asset.id))
            }
          >
            <X aria-hidden="true" />
          </Button>
        </li>
      ))}
    </ol>
  );
}

/**
 * Uploads photos or videos, makes a normal static playlist of them, publishes
 * it (or submits it for review) and assigns it to the setup screen. Each
 * stage keeps its result, so a retry repeats only the stage that failed.
 */
export function UploadPublish({
  screen,
  assignment,
  csrfToken,
  onAssigned,
  onBusyChange,
}: {
  screen: Screen;
  assignment?: PlaylistAssignment;
  csrfToken: string;
  onAssigned: (intent: SetupIntent) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useTranslation(["setup", "common"]);
  const { can } = useCapabilities();
  const [assets, setAssets] = useState<Asset[]>([]);
  const [transferring, setTransferring] = useState(false);
  const [name, setName] = useState(() =>
    t("publish.defaultName", { screen: screen.name }),
  );
  const { change, assign } = useSetupAssignment({
    screen,
    assignment,
    csrfToken,
    onAssigned: (intent) => {
      finishPublish(screen.id);
      onAssigned(intent);
    },
  });
  const publish = useMutation({
    mutationFn: () =>
      publishFromAssets({
        screenId: screen.id,
        name: name.trim(),
        assets: ready,
        canPublish: can("playlist.publish"),
        csrfToken,
      }),
    onSuccess: (outcome) => {
      if (outcome.state === "published")
        assign(
          { kind: "assignPlaylist", playlistId: outcome.playlistId },
          outcome.name,
        );
    },
  });
  const recheck = useMutation({
    mutationFn: async (playlistId: string) => api.playlist(playlistId),
    onSuccess: (playlist) => {
      if (playlist.publishedRevision)
        assign(
          { kind: "assignPlaylist", playlistId: playlist.id },
          playlist.name,
        );
    },
  });
  const onAsset = (asset: Asset) =>
    setAssets((current) =>
      current.some((item) => item.id === asset.id)
        ? current.map((item) => (item.id === asset.id ? asset : item))
        : [...current, asset],
    );
  const ready = assets.filter((asset) => asset.processingStatus === "ready");
  const waiting =
    transferring ||
    assets.some(
      (asset) =>
        asset.processingStatus !== "ready" &&
        asset.processingStatus !== "failed",
    );
  const busy = publish.isPending || change.commit.isPending;
  const outcome = publish.data;

  if (outcome?.state === "inReview" && !change.commit.isSuccess)
    return (
      <Alert>
        <AlertTitle>{t("publish.inReviewTitle")}</AlertTitle>
        <AlertDescription className="grid gap-3">
          <p>{t("publish.inReviewBody", { name: outcome.name })}</p>
          {recheck.data && !recheck.data.publishedRevision ? (
            <p role="status">{t("publish.stillInReview")}</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={recheck.isPending}
              onClick={() => recheck.mutate(outcome.playlistId)}
            >
              {recheck.isPending ? <Spinner aria-hidden="true" /> : null}
              {t("publish.checkReview")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              render={<Link to="/content-review" />}
            >
              {t("publish.openReview")}
            </Button>
          </div>
          <SetupScopeConfirmation change={change} screenName={screen.name} />
        </AlertDescription>
      </Alert>
    );

  return (
    <div className="grid gap-4">
      <MediaUploadPanel
        csrf={csrfToken}
        onAsset={onAsset}
        onActiveChange={(active) => {
          setTransferring(active);
          onBusyChange?.(active);
        }}
      />
      <MediaOrder assets={assets} onChange={setAssets} />
      {assets.length > 0 ? (
        <Field>
          <FieldLabel htmlFor="setup-playlist-name">
            {t("publish.nameLabel")}
          </FieldLabel>
          <Input
            id="setup-playlist-name"
            value={name}
            maxLength={120}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
          />
          <FieldDescription>{t("publish.durationNote")}</FieldDescription>
        </Field>
      ) : null}
      {publish.isError ? (
        <Alert variant="destructive">
          <AlertTitle>{t("publish.failed")}</AlertTitle>
          <AlertDescription>{apiErrorMessage(publish.error)}</AlertDescription>
        </Alert>
      ) : null}
      <SetupAssignmentError change={change} />
      <SetupScopeConfirmation change={change} screenName={screen.name} />
      {change.pending ? null : (
        <Button
          className="w-fit"
          disabled={busy || waiting || ready.length === 0 || name.trim() === ""}
          onClick={() => {
            if (outcome?.state === "published")
              assign(
                { kind: "assignPlaylist", playlistId: outcome.playlistId },
                outcome.name,
              );
            else publish.mutate();
          }}
        >
          {busy ? <Spinner aria-hidden="true" /> : null}
          {publish.isError || change.commit.isError
            ? t("common:actions.retry")
            : can("playlist.publish")
              ? t("publish.publishAndShow", { screen: screen.name })
              : t("publish.submitAndShow", { screen: screen.name })}
        </Button>
      )}
      {waiting && assets.length > 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("publish.waitingForMedia")}
        </p>
      ) : null}
    </div>
  );
}
