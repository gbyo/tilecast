/**
 * Puts a Widget on a screen or Display Group until someone changes it.
 * Screens play playlists and Layouts, so the Widget goes there in a playlist
 * the person can see and edit: one that already shows it, or a new one.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import { api } from "@/api/client";
import type { Asset } from "@/api/types";
import { useCapabilities } from "@/auth/capabilities";
import { useAuth } from "@/auth/AuthProvider";
import { AssignmentErrorAlert } from "@/components/AssignmentErrorAlert";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { contentQueries } from "@/data/content";
import { screenKeys, screenQueries } from "@/data/screens";
import { DestinationField } from "./DestinationField";
import type { Destination } from "./destinations";
import {
  usePlaylistForWidget,
  type PreparedPlaylist,
} from "./usePlaylistForWidget";

const NEW = "new";

export function AssignWidgetDialog({
  asset,
  onClose,
}: {
  asset: Asset;
  onClose: () => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  const { can } = useCapabilities();
  const csrfToken = useAuth().status?.csrfToken ?? "";
  const navigate = useNavigate();
  const client = useQueryClient();
  // A list read carries no usage.
  const detail = useQuery(contentQueries.asset(asset.id));
  const using = detail.data?.playlistsUsing ?? asset.playlistsUsing ?? [];
  const [chosen, setChosen] = useState<string>();
  const [name, setName] = useState(asset.name);
  const [destination, setDestination] = useState<Destination | null>(null);
  const canCreate = can("playlist.edit");
  const { prepare, created } = usePlaylistForWidget({
    widgetId: asset.id,
    csrfToken,
    canPublish: can("playlist.publish"),
  });
  const choice = created ? NEW : (chosen ?? using[0]?.id ?? NEW);
  const existing = using.find((playlist) => playlist.id === choice);
  const playlist = async (): Promise<PreparedPlaylist> =>
    existing
      ? { ...existing, state: "published" }
      : prepare(name.trim() || asset.name);

  const assign = useMutation({
    mutationFn: async (target: Destination) => {
      const ready = await playlist();
      if (ready.state === "inReview") return ready;
      await (target.type === "group"
        ? api.assignSyncGroupPlaylist(target.id, ready.id, csrfToken)
        : api.assignPlaylist(target.id, ready.id, csrfToken));
      return ready;
    },
    onSuccess: async (ready, target) => {
      if (ready.state === "inReview") return;
      toast.add({
        title: t("widgets.use.assigned", {
          playlist: ready.name,
          destination: target.name,
        }),
        type: "success",
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: screenKeys.all }),
        client.invalidateQueries({ queryKey: ["screen-groups"] }),
      ]);
      onClose();
    },
  });
  const schedule = useMutation({
    mutationFn: playlist,
    onSuccess: (ready) => {
      if (ready.state === "inReview") return;
      const query = new URLSearchParams({ playlist: ready.id });
      if (destination) query.set(destination.type, destination.id);
      void navigate(`/schedules/new?${query.toString()}`);
    },
  });
  const busy = assign.isPending || schedule.isPending;
  const error = assign.error ?? schedule.error;
  const waiting = [assign.data, schedule.data].find(
    (ready) => ready?.state === "inReview",
  );
  const ready =
    !detail.isPending &&
    (existing !== undefined || (canCreate && (created || name.trim() !== "")));
  const options = [
    ...using.map(({ id, name }) => ({ value: id, label: name })),
    ...(canCreate ? [{ value: NEW, label: t("widgets.use.newPlaylist") }] : []),
  ];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[min(90dvh,54rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("widgets.use.assign")}</DialogTitle>
          <DialogDescription>
            {t("widgets.use.assignBody", { name: asset.name })}
          </DialogDescription>
        </DialogHeader>
        {waiting ? (
          <WaitingForReview playlist={waiting} />
        ) : (
          <div className="grid gap-4">
            {created ? (
              <Alert>
                <AlertTitle>
                  {t("widgets.use.created", { name: created.name })}
                </AlertTitle>
                <AlertDescription>
                  <Link
                    to={`/playlists/${created.id}`}
                    className="underline underline-offset-4"
                  >
                    {t("widgets.use.openPlaylist")}
                  </Link>
                </AlertDescription>
              </Alert>
            ) : (
              <>
                {using.length > 0 && (
                  <Field>
                    <FieldLabel htmlFor="widget-playlist">
                      {t("widgets.use.playlist")}
                    </FieldLabel>
                    <Select
                      items={options}
                      value={choice}
                      disabled={busy}
                      onValueChange={(next) => {
                        if (next) setChosen(next);
                      }}
                    >
                      <SelectTrigger id="widget-playlist" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {options.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                )}
                {!existing && canCreate && !detail.isPending && (
                  <Field>
                    <FieldLabel htmlFor="widget-playlist-name">
                      {t("widgets.use.playlistName")}
                    </FieldLabel>
                    <Input
                      id="widget-playlist-name"
                      value={name}
                      maxLength={120}
                      disabled={busy}
                      onChange={(event) => setName(event.target.value)}
                    />
                    <FieldDescription>
                      {t("widgets.use.playlistNameHint")}
                    </FieldDescription>
                  </Field>
                )}
                {!canCreate && using.length === 0 && !detail.isPending && (
                  <Alert>
                    <AlertDescription>
                      {t("widgets.use.noPlaylist")}
                    </AlertDescription>
                  </Alert>
                )}
              </>
            )}
            <DestinationField
              value={destination}
              onChange={(next) => {
                assign.reset();
                setDestination(next);
              }}
              disabled={busy}
            />
            {destination && <CurrentContent destination={destination} />}
            {error && (
              <AssignmentErrorAlert
                title={t("widgets.use.assignFailed")}
                error={error}
              />
            )}
          </div>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            {waiting ? t("common:actions.close") : t("common:actions.cancel")}
          </Button>
          {waiting ? (
            <Link
              to={`/playlists/${waiting.id}`}
              className={buttonVariants({ variant: "default" })}
            >
              {t("widgets.use.openPlaylist")}
            </Link>
          ) : (
            <>
              {can("schedule.edit") && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || !ready}
                  onClick={() => schedule.mutate()}
                >
                  {t("widgets.use.schedule")}
                </Button>
              )}
              <Button
                type="button"
                disabled={busy || !ready || !destination}
                onClick={() => {
                  if (destination) assign.mutate(destination);
                }}
              >
                {assign.isPending
                  ? t("widgets.use.assigning")
                  : t("widgets.use.assignAction")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function WaitingForReview({ playlist }: { playlist: PreparedPlaylist }) {
  const { t } = useTranslation("content");
  return (
    <Alert>
      <AlertTitle>{t("widgets.use.inReviewTitle")}</AlertTitle>
      <AlertDescription>
        {t("widgets.use.inReview", { name: playlist.name })}
      </AlertDescription>
    </Alert>
  );
}

/** What the destination plays now, which an assignment replaces. */
function CurrentContent({ destination }: { destination: Destination }) {
  const { t } = useTranslation("content");
  const screen = useQuery({
    ...screenQueries.assignment(destination.id),
    enabled: destination.type === "screen",
  });
  const groups = useQuery({
    queryKey: ["screen-groups"],
    queryFn: () => api.screenGroups(),
    enabled: destination.type === "group",
  });
  const current =
    destination.type === "screen"
      ? screen.data
      : groups.data?.items.find((group) => group.id === destination.id);
  const name = current?.layoutName ?? current?.playlistName;
  if (!name) return null;
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {t("widgets.use.replaces", {
        destination: destination.name,
        current: name,
      })}
    </p>
  );
}
