import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConfigField } from "@tilecast/config-schema";
import type { PluginManifestV3 } from "@tilecast/plugin-sdk/manifest";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ConfirmDialog";
import { apiErrorMessage } from "@/i18n";
import { PluginPage } from "../../PluginPage";
import { useStudioSession } from "../../session";
import { HostedPluginLinks } from "../HostedPluginLinks";
import { localizePluginFields } from "../localize";
import {
  moderationClient,
  moderationItemsKey,
  moderationQueuesKey,
  type ModerationDecision,
  type ModerationQueue,
  type ModerationResult,
  type ModerationState,
} from "./api";
import { ModerationItemCard } from "./ModerationItemCard";
import { moderationStates } from "./model";

/**
 * The generated Moderation page: the plugin's review queues, the items of
 * one state, and the decisions a person with the queue's reviewer
 * capability can make. The host records a decision only when the plugin
 * accepts it.
 */
export function HostedModerationPage({
  pluginId,
  manifest,
}: {
  pluginId: string;
  manifest: PluginManifestV3;
}) {
  const { t } = useTranslation("plugins");
  const queues = useQuery({
    queryKey: moderationQueuesKey(pluginId),
    queryFn: moderationClient(pluginId).queues,
  });
  const [selectedQueue, setSelectedQueue] = useState<string>();
  const queue =
    queues.data?.find((candidate) => candidate.id === selectedQueue) ??
    queues.data?.[0];
  return (
    <PluginPage
      pluginId={pluginId}
      title={t("hosted.moderation.title")}
      description={t("hosted.moderation.description")}
      actions={<HostedPluginLinks manifest={manifest} current="moderation" />}
    >
      {queues.isPending && <Skeleton className="h-40 w-full" />}
      {queues.isError && (
        <Alert variant="destructive">
          <AlertDescription>
            {t("hosted.moderation.loadError")}
          </AlertDescription>
        </Alert>
      )}
      {queues.data && queues.data.length > 1 && (
        <Tabs
          value={queue?.id}
          onValueChange={(id) => setSelectedQueue(String(id))}
        >
          <TabsList>
            {queues.data.map((candidate) => (
              <TabsTrigger key={candidate.id} value={candidate.id}>
                {candidate.title}
                <Badge variant="secondary">{candidate.pending}</Badge>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}
      {queue && (
        <ModerationQueuePanel
          key={queue.id}
          pluginId={pluginId}
          queue={queue}
        />
      )}
    </PluginPage>
  );
}

function ModerationQueuePanel({
  pluginId,
  queue,
}: {
  pluginId: string;
  queue: ModerationQueue;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const session = useStudioSession();
  const queryClient = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [state, setState] = useState<ModerationState>("pending");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cursors, setCursors] = useState<string[]>([""]);
  const after = cursors[cursors.length - 1] ?? "";
  const fields = useMemo(
    () =>
      localizePluginFields(pluginId, queue.fields as unknown as ConfigField[]),
    [pluginId, queue.fields],
  );
  const items = useQuery({
    queryKey: moderationItemsKey(pluginId, queue.id, state, after),
    queryFn: () => moderationClient(pluginId).items(queue.id, state, after),
    enabled: queue.canReview,
  });
  const refresh = () => {
    setSelected(new Set());
    void queryClient.invalidateQueries({
      queryKey: moderationQueuesKey(pluginId),
    });
  };
  const report = (results: ModerationResult[]) => {
    const failed = results.filter((result) => result.code);
    const recorded = results.length - failed.length;
    if (recorded > 0)
      toast.add({
        title: t("hosted.moderation.recorded", { count: recorded }),
        type: "success",
      });
    if (failed.length > 0)
      toast.add({
        title: t("hosted.moderation.notRecorded", { count: failed.length }),
        description: failed.some((result) => result.code === "hook_failed")
          ? t("hosted.moderation.hookFailed")
          : t("hosted.moderation.alreadyDecided"),
        type: "error",
      });
  };
  const decide = useMutation({
    mutationFn: (decisions: ModerationDecision[]) =>
      moderationClient(pluginId).decide(queue.id, decisions, session.csrfToken),
    onSuccess: (results) => {
      report(results);
      refresh();
    },
  });
  const takeDown = useMutation({
    mutationFn: ({ itemId, note }: { itemId: string; note: string }) =>
      moderationClient(pluginId).takeDown(
        queue.id,
        itemId,
        note,
        session.csrfToken,
      ),
    onSuccess: () => {
      toast.add({ title: t("hosted.moderation.takenDown"), type: "success" });
      refresh();
    },
  });
  const busy = decide.isPending || takeDown.isPending;
  const confirmTakeDown = async (itemId: string, note: string) => {
    const ok = await confirm({
      title: t("hosted.moderation.takeDownTitle"),
      body: t("hosted.moderation.takeDownBody"),
      action: t("hosted.moderation.takeDown"),
      destructive: true,
    });
    if (ok) takeDown.mutate({ itemId, note });
  };
  const decideSelected = (decision: "approved" | "rejected") =>
    decide.mutate([...selected].map((itemId) => ({ itemId, decision })));
  const error = decide.error ?? takeDown.error;
  return (
    <div className="flex flex-col gap-4">
      {dialog}
      {queue.description && (
        <p className="text-sm text-muted-foreground">{queue.description}</p>
      )}
      {queue.takedownsPending > 0 && (
        <Alert role="status">
          <AlertDescription>
            {t("hosted.moderation.takedownsPending", {
              count: queue.takedownsPending,
            })}
          </AlertDescription>
        </Alert>
      )}
      {!queue.canReview ? (
        <Alert role="status">
          <AlertDescription>
            {t("hosted.moderation.noReviewer")}
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <Field className="w-auto">
              <FieldLabel htmlFor={`moderation-state-${queue.id}`}>
                {t("hosted.moderation.state")}
              </FieldLabel>
              <NativeSelect
                id={`moderation-state-${queue.id}`}
                value={state}
                onChange={(event) => {
                  setSelected(new Set());
                  setCursors([""]);
                  setState(event.target.value as ModerationState);
                }}
              >
                {moderationStates.map((value) => (
                  <NativeSelectOption key={value} value={value}>
                    {t(`hosted.moderation.states.${value}`)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <p className="text-sm text-muted-foreground">
              {t("hosted.moderation.pendingCount", {
                count: queue.pending,
                limit: queue.maxPending,
              })}
            </p>
            {state === "pending" && selected.size > 0 && (
              <div className="ms-auto flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => decideSelected("approved")}
                >
                  {t("hosted.moderation.approveSelected", {
                    count: selected.size,
                  })}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => decideSelected("rejected")}
                >
                  {t("hosted.moderation.rejectSelected", {
                    count: selected.size,
                  })}
                </Button>
              </div>
            )}
          </div>
          {error && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
            </Alert>
          )}
          {items.isPending && <Skeleton className="h-40 w-full" />}
          {items.isError && (
            <Alert variant="destructive">
              <AlertDescription>
                {t("hosted.moderation.loadError")}
              </AlertDescription>
            </Alert>
          )}
          {items.data && items.data.length === 0 && (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>{t("hosted.moderation.emptyTitle")}</EmptyTitle>
                <EmptyDescription>
                  {t("hosted.moderation.emptyDescription")}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
          {items.data && items.data.length > 0 && (
            <div className="flex flex-col gap-3">
              {items.data.map((item) => (
                <ModerationItemCard
                  key={item.itemId}
                  pluginId={pluginId}
                  queue={queue.id}
                  fields={fields}
                  item={item}
                  busy={busy}
                  selected={selected.has(item.itemId)}
                  onSelect={(on) =>
                    setSelected((current) => {
                      const next = new Set(current);
                      if (on) next.add(item.itemId);
                      else next.delete(item.itemId);
                      return next;
                    })
                  }
                  onDecide={(decision, note) =>
                    decide.mutate([
                      { itemId: item.itemId, decision, ...(note && { note }) },
                    ])
                  }
                  onTakeDown={(note) => void confirmTakeDown(item.itemId, note)}
                />
              ))}
            </div>
          )}
          {(cursors.length > 1 || items.data?.length === 50) && (
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy || items.isFetching || cursors.length === 1}
                onClick={() => {
                  setSelected(new Set());
                  setCursors((current) => current.slice(0, -1));
                }}
              >
                {t("common:actions.previous")}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy || items.isFetching || items.data?.length !== 50}
                onClick={() => {
                  const last = items.data?.at(-1);
                  if (last) {
                    setSelected(new Set());
                    setCursors((current) => [...current, last.itemId]);
                  }
                }}
              >
                {t("common:actions.next")}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
