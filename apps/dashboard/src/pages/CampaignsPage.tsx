import { newUuid } from "../lib/uuid";
import { useEffect, useMemo, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { Link, useNavigate, useParams } from "react-router";
import { useTranslation } from "react-i18next";
import {
  Archive,
  CalendarRange,
  ChevronDown,
  ChevronUp,
  Plus,
  MoreHorizontal,
  RotateCcw,
  Save,
  Send,
} from "lucide-react";
import { api } from "../api/client";
import { hasNextPage } from "../api/pagination";
import { apiErrorMessage, useFormatLocale } from "../i18n";
import type {
  Campaign,
  CampaignBlock,
  CampaignDestination,
  CampaignSnapshot,
} from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { PageHeader } from "../components/PageHeader";
import { DateInput, DateTimeInput } from "../components/date-picker";
import { Alert, AlertDescription } from "../components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { Field, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toast";
import { hasCapability } from "../auth/capabilities";
import { useNavigationWarning } from "../settings/useNavigationWarning";
import { TimezonePicker } from "../settings/SettingControl";
import { PlaylistPicker } from "../components/content-picker/PlaylistPicker";
import {
  Combobox,
  ComboboxInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxList,
  ComboboxItem,
} from "../components/ui/combobox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "../components/ui/collapsible";

function nextHour() {
  const date = new Date(Date.now() + 60 * 60 * 1000);
  date.setSeconds(0, 0);
  return date.toISOString();
}

function makeBlock(
  type: CampaignBlock["contentType"],
  contentId: string,
  t: TFunction<"alerts">,
): CampaignBlock {
  const start = new Date(Date.now() + 5 * 60 * 1000);
  start.setSeconds(0, 0);
  return {
    id: newUuid(),
    name: t("campaigns.editor.defaultBlockName"),
    contentType: type,
    contentId,
    priority: 0,
    type: "one_time",
    timezone: "UTC",
    oneTimeStart: start.toISOString(),
    oneTimeEnd: nextHour(),
    enabled: true,
  };
}

function snapshotForEdit(campaign: Campaign): CampaignSnapshot {
  return {
    ...campaign.draft,
    destinations: [...(campaign.draft.destinations ?? [])],
    blocks: [...(campaign.draft.blocks ?? [])],
  };
}

const blockScheduleOptions = [
  { value: "one_time", labelKey: "campaigns.editor.scheduleTypes.oneTime" },
  { value: "weekly", labelKey: "campaigns.editor.scheduleTypes.weekly" },
] as const;

const blockContentOptions = [
  { value: "playlist", labelKey: "campaigns.editor.contentTypes.playlist" },
  { value: "layout", labelKey: "campaigns.editor.contentTypes.layout" },
] as const;

const destinationTypeOptions = [
  { value: "screen", labelKey: "campaigns.editor.destinationTypes.screen" },
  { value: "group", labelKey: "campaigns.editor.destinationTypes.group" },
] as const;

function optionLabel<T extends { value: string; label: string }>(
  options: readonly T[],
  value: string,
) {
  return options.find((option) => option.value === value)?.label ?? value;
}

function dateTimeInput(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function dateTimeValue(value: string) {
  return value ? new Date(value).toISOString() : undefined;
}

export function CampaignsPage() {
  const { id } = useParams();
  return id ? <CampaignEditor key={id} campaignId={id} /> : <CampaignLibrary />;
}

function CampaignLibrary() {
  const { t } = useTranslation(["alerts", "common"]);
  const auth = useAuth();
  const csrf = auth.status?.csrfToken ?? "";
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const canCreate = hasCapability(auth.status, "campaign.edit");
  const query = useInfiniteQuery({
    queryKey: ["campaigns"],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => api.campaignPage("", pageParam),
    getNextPageParam: (page) => (hasNextPage(page) ? page.page + 1 : undefined),
  });
  const create = useMutation({
    mutationFn: () =>
      api.createCampaign({ name: name.trim(), timezone: "UTC" }, csrf),
    onSuccess: (campaign) => {
      toast.add({ title: "Campaign created.", type: "success" });
      void navigate(`/campaigns/${campaign.id}`);
    },
  });
  const closeCreate = () => {
    setCreating(false);
    setName("");
    create.reset();
  };

  return (
    <section className="grid gap-4">
      <PageHeader
        title={t("campaigns.library.title")}
        description={t("campaigns.library.description")}
        actions={
          canCreate ? (
            <Button type="button" onClick={() => setCreating(true)}>
              <Plus size={16} aria-hidden="true" />{" "}
              {t("campaigns.library.createButton")}
            </Button>
          ) : undefined
        }
      />
      {query.isError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{t("campaigns.library.loadError")}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {t("common:actions.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {query.isLoading ? (
        <div className="grid gap-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : query.isError && !query.data ? null : !(
          query.data?.pages.flatMap((page) => page.items).length ?? 0
        ) ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarRange size={24} aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("campaigns.library.emptyTitle")}</EmptyTitle>
            <EmptyDescription>
              {t("campaigns.library.emptyBody")}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid gap-2">
          {query.data?.pages
            .flatMap((page) => page.items)
            .map((campaign) => (
              <Link
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border border-border p-3 hover:bg-muted"
                to={`/campaigns/${campaign.id}`}
                key={campaign.id}
              >
                <div className="grid min-w-0 gap-0.5">
                  <strong className="truncate text-sm">{campaign.name}</strong>
                  <span className="truncate text-xs text-muted-foreground">
                    {campaign.description ||
                      t("campaigns.library.noDescription")}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {t("campaigns.library.listMeta", {
                      blocks: t("campaigns.library.blockCount", {
                        count: campaign.draft.blocks.length,
                      }),
                      destinations: t("campaigns.library.destinationCount", {
                        count: campaign.draft.destinations.length,
                      }),
                    })}
                  </span>
                </div>
                <Badge variant="secondary">{campaign.status}</Badge>
              </Link>
            ))}
        </div>
      )}
      {query.hasNextPage && (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage
              ? t("common:status.loading")
              : t("common:actions.loadMore")}
          </Button>
        </div>
      )}
      <Dialog
        open={creating}
        onOpenChange={(open) => {
          if (!open) closeCreate();
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("campaigns.library.createTitle")}</DialogTitle>
            <DialogDescription>
              {t("campaigns.library.createDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <Field>
              <FieldLabel htmlFor="campaign-create-name">
                {t("campaigns.library.nameLabel")}
              </FieldLabel>
              <Input
                id="campaign-create-name"
                autoFocus
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            {create.error && (
              <Alert variant="destructive">
                <AlertDescription>
                  {apiErrorMessage(create.error)}
                </AlertDescription>
              </Alert>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeCreate}>
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              disabled={!name.trim() || create.isPending}
              onClick={() => create.mutate()}
            >
              {create.isPending
                ? t("campaigns.library.creating")
                : t("campaigns.library.createSubmit")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function CampaignEditor({ campaignId }: { campaignId: string }) {
  const { t } = useTranslation(["alerts", "common", "settings"]);
  const locale = useFormatLocale();
  const auth = useAuth();
  const csrf = auth.status?.csrfToken ?? "";
  const navigate = useNavigate();
  const canEdit = hasCapability(auth.status, "campaign.edit");
  const canPublish = hasCapability(auth.status, "campaign.publish");
  const queryClient = useQueryClient();
  const campaignQuery = useQuery({
    queryKey: ["campaign", campaignId],
    queryFn: () => api.campaign(campaignId),
  });
  const screens = useQuery({
    queryKey: ["screens", "campaign-picker"],
    queryFn: api.screens,
  });
  const groups = useQuery({
    queryKey: ["screen-groups", "campaign-picker"],
    queryFn: () => api.screenGroups(),
  });
  const preflight = useQuery({
    queryKey: ["campaign-preflight", campaignId],
    queryFn: () => api.campaignPreflight(campaignId),
    enabled: Boolean(campaignQuery.data),
  });
  const releases = useQuery({
    queryKey: ["campaign-releases", campaignId],
    queryFn: () => api.campaignReleases(campaignId),
    enabled: Boolean(campaignQuery.data),
  });
  const history = useQuery({
    queryKey: ["publication-history", "campaign", campaignId],
    queryFn: () => api.publicationHistory("campaign", campaignId),
    enabled: Boolean(campaignQuery.data),
  });
  const [draft, setDraft] = useState<CampaignSnapshot>();
  const [savedDraft, setSavedDraft] = useState<{
    snapshot: CampaignSnapshot;
    revision: number;
  }>();
  const dirty =
    !!draft &&
    !!savedDraft &&
    JSON.stringify(draft) !== JSON.stringify(savedDraft.snapshot);
  const navigationWarning = useNavigationWarning({
    dirty,
    title: t("settings:actionBar.unsavedTitle"),
  });
  const [contentPickerOpen, setContentPickerOpen] = useState(false);
  const [selectedContentName, setSelectedContentName] = useState("");
  const [selectedType, setSelectedType] =
    useState<CampaignBlock["contentType"]>("playlist");
  const [selectedContent, setSelectedContent] = useState("");
  const [destinationType, setDestinationType] =
    useState<CampaignDestination["type"]>("screen");
  const [destination, setDestination] = useState("");
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const [expandedBlockId, setExpandedBlockId] = useState<string | null>(null);

  useEffect(() => {
    if (
      campaignQuery.data &&
      (!savedDraft ||
        (!dirty && campaignQuery.data.draftRevision !== savedDraft.revision))
    ) {
      const snapshot = snapshotForEdit(campaignQuery.data);
      setDraft(snapshot);
      setSavedDraft({ snapshot, revision: campaignQuery.data.draftRevision });
    }
  }, [campaignQuery.data, savedDraft, dirty]);

  const save = useMutation({
    mutationFn: (snapshot: CampaignSnapshot) =>
      api.updateCampaignDraft(campaignId, savedDraft!.revision, snapshot, csrf),
    onSuccess: (campaign, submitted) => {
      toast.add({ title: "Campaign draft saved.", type: "success" });
      const snapshot = snapshotForEdit(campaign);
      setDraft((current) => (current === submitted ? snapshot : current));
      setSavedDraft({ snapshot, revision: campaign.draftRevision });
      queryClient.setQueryData(["campaign", campaignId], campaign);
      void queryClient.invalidateQueries({
        queryKey: ["campaign", campaignId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["campaign-preflight", campaignId],
      });
      void queryClient.invalidateQueries({ queryKey: ["campaigns"] });
    },
  });
  const preflightRun = useMutation({
    mutationFn: () => api.campaignPreflight(campaignId),
    onSuccess: (result) =>
      queryClient.setQueryData(["campaign-preflight", campaignId], result),
  });
  const publish = useMutation({
    mutationFn: () =>
      api.publishCampaign(campaignId, savedDraft!.revision, csrf),
    onSuccess: () => {
      toast.add({ title: "Campaign published.", type: "success" });
      void queryClient.invalidateQueries({
        queryKey: ["campaign", campaignId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["campaign-preflight", campaignId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["campaign-releases", campaignId],
      });
      void queryClient.invalidateQueries({ queryKey: ["content-submissions"] });
    },
  });
  const restore = useMutation({
    mutationFn: (releaseId: string) =>
      api.restoreCampaignRelease(campaignId, releaseId, csrf),
    onSuccess: (campaign) => {
      toast.add({
        title: "Campaign release restored to draft.",
        type: "success",
      });
      const snapshot = snapshotForEdit(campaign);
      setDraft(snapshot);
      setSavedDraft({ snapshot, revision: campaign.draftRevision });
      queryClient.setQueryData(["campaign", campaignId], campaign);
      void queryClient.invalidateQueries({
        queryKey: ["campaign", campaignId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["campaign-preflight", campaignId],
      });
    },
  });
  const restorePublication = useMutation({
    mutationFn: (publicationId: string) =>
      api.restorePublicationToDraft(
        "campaign",
        campaignId,
        publicationId,
        csrf,
      ),
    onSuccess: async () => {
      toast.add({ title: "Publication restored to draft.", type: "success" });
      await queryClient.invalidateQueries({
        queryKey: ["campaign", campaignId],
        refetchType: "none",
      });
      const restored = await queryClient.fetchQuery({
        queryKey: ["campaign", campaignId],
        queryFn: () => api.campaign(campaignId),
      });
      if (restored) {
        const snapshot = snapshotForEdit(restored);
        setDraft(snapshot);
        setSavedDraft({ snapshot, revision: restored.draftRevision });
      }
      void queryClient.invalidateQueries({
        queryKey: ["campaign-preflight", campaignId],
      });
    },
  });
  const rollback = useMutation({
    mutationFn: (publicationId: string) =>
      api.rollbackPublication("campaign", campaignId, publicationId, csrf),
    onSuccess: () => {
      toast.add({ title: "Publication rolled back.", type: "success" });
      void queryClient.invalidateQueries({
        queryKey: ["campaign", campaignId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["campaign-releases", campaignId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["publication-history", "campaign", campaignId],
      });
      void queryClient.invalidateQueries({ queryKey: ["content-submissions"] });
    },
  });
  const archive = useMutation({
    mutationFn: () => api.archiveCampaign(campaignId, csrf),
    onSuccess: () => {
      toast.add({ title: "Campaign archived.", type: "success" });
      void queryClient.invalidateQueries({ queryKey: ["campaigns"] });
      void navigate("/campaigns");
    },
  });

  const scheduleTypeOptions = useMemo(
    () =>
      blockScheduleOptions.map((option) => ({
        value: option.value,
        label: t(option.labelKey),
      })),
    [t],
  );
  const contentTypeOptions = useMemo(
    () =>
      blockContentOptions.map((option) => ({
        value: option.value,
        label: t(option.labelKey),
      })),
    [t],
  );
  const destinationTypeSelectOptions = useMemo(
    () =>
      destinationTypeOptions.map((option) => ({
        value: option.value,
        label: t(option.labelKey),
      })),
    [t],
  );
  // Short weekday names in the interface language. 2024-01-07 was a Sunday.
  const weekdayNames = useMemo(
    () =>
      Array.from({ length: 7 }, (_, day) =>
        new Date(2024, 0, 7 + day).toLocaleDateString(locale, {
          weekday: "short",
        }),
      ),
    [locale],
  );
  // Each block's chosen weekdays, as a Set for the checkbox lookups.
  const weekdaysByBlock = useMemo(
    () =>
      new Map(
        (draft?.blocks ?? []).map((block) => [
          block.id,
          new Set(block.daysOfWeek ?? []),
        ]),
      ),
    [draft?.blocks],
  );
  const destinationOptions =
    destinationType === "screen"
      ? (screens.data?.items.map((item) => ({
          id: item.id,
          name: item.name,
        })) ?? [])
      : (groups.data?.items.map((item) => ({ id: item.id, name: item.name })) ??
        []);

  if (campaignQuery.error && !campaignQuery.data)
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {apiErrorMessage(campaignQuery.error)}
        </AlertDescription>
      </Alert>
    );
  if (campaignQuery.isLoading || !draft)
    return (
      <div className="grid gap-2">
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>
    );
  const campaign = campaignQuery.data;
  if (!campaign)
    return (
      <Alert variant="destructive">
        <AlertDescription>{t("campaigns.editor.notFound")}</AlertDescription>
      </Alert>
    );

  const authoringBusy =
    restore.isPending ||
    restorePublication.isPending ||
    archive.isPending ||
    rollback.isPending ||
    publish.isPending;

  const addBlock = () => {
    if (!selectedContent) return;
    const block = makeBlock(selectedType, selectedContent, t);
    setDraft({
      ...draft,
      blocks: [...draft.blocks, block],
    });
    setExpandedBlockId(block.id);
    setSelectedContent("");
    setSelectedContentName("");
  };
  const addDestination = () => {
    if (
      !destination ||
      draft.destinations.some(
        (item) => item.type === destinationType && item.id === destination,
      )
    )
      return;
    setDraft({
      ...draft,
      destinations: [
        ...draft.destinations,
        { type: destinationType, id: destination },
      ],
    });
    setDestination("");
  };
  const updateBlock = (blockID: string, patch: Partial<CampaignBlock>) => {
    setDraft({
      ...draft,
      blocks: draft.blocks.map((block) =>
        block.id === blockID ? { ...block, ...patch } : block,
      ),
    });
  };

  return (
    <section className="grid gap-4">
      {navigationWarning}
      <PageHeader
        title={campaign.name}
        description={t("campaigns.editor.subtitle", {
          status: campaign.status,
          revision: campaign.draftRevision,
        })}
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={() => void preflightRun.mutate()}
              disabled={dirty || save.isPending || preflightRun.isPending}
            >
              {t("campaigns.editor.preflightButton")}
            </Button>
            {canEdit && (
              <Button
                type="button"
                variant={canPublish ? "outline" : "default"}
                onClick={() => save.mutate(draft)}
                // Saving and publishing both carry the draft revision, so one
                // waits for the other.
                disabled={!dirty || save.isPending || authoringBusy}
              >
                <Save size={16} aria-hidden="true" />{" "}
                {t("campaigns.editor.saveDraft")}
              </Button>
            )}
            {canPublish && (
              <Button
                type="button"
                onClick={() => publish.mutate()}
                disabled={
                  dirty ||
                  authoringBusy ||
                  save.isPending ||
                  campaignQuery.isError ||
                  savedDraft?.revision !== campaign.draftRevision
                }
              >
                <Send size={16} aria-hidden="true" />{" "}
                {t("campaigns.editor.submitPublish")}
              </Button>
            )}
            {canEdit && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label={t("common:actions.toggleOptions")}
                    />
                  }
                >
                  <MoreHorizontal aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    variant="destructive"
                    disabled={dirty || authoringBusy || save.isPending}
                    onClick={() => setConfirmingArchive(true)}
                  >
                    <Archive aria-hidden="true" />
                    {t("campaigns.editor.archiveButton")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        }
      />
      {campaignQuery.isError && (
        <Alert variant="destructive">
          <AlertDescription>
            {apiErrorMessage(campaignQuery.error)}
          </AlertDescription>
          <Button
            variant="outline"
            onClick={() => void campaignQuery.refetch()}
          >
            {t("common:actions.retry")}
          </Button>
        </Alert>
      )}
      {dirty && (
        <Alert>
          <AlertDescription>
            {t("settings:actionBar.unsavedTitle")} ·{" "}
            {t("campaigns.editor.saveDraft")}
          </AlertDescription>
        </Alert>
      )}
      <AlertDialog
        open={confirmingArchive}
        onOpenChange={(open) => {
          if (!open) setConfirmingArchive(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("campaigns.editor.archiveTitle", { name: campaign.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("campaigns.editor.archiveBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common:actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={archive.isPending}
              onClick={() => {
                setConfirmingArchive(false);
                archive.mutate();
              }}
            >
              {t("campaigns.editor.archiveConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {(save.error ||
        publish.error ||
        restore.error ||
        restorePublication.error ||
        rollback.error) && (
        <Alert variant="destructive">
          <AlertDescription>
            {
              (
                save.error ||
                publish.error ||
                restore.error ||
                restorePublication.error ||
                rollback.error
              )?.message
            }
          </AlertDescription>
        </Alert>
      )}
      {archive.error && (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(archive.error)}</AlertDescription>
        </Alert>
      )}
      {publish.isSuccess && (
        <Alert>
          <AlertDescription>
            {t("campaigns.editor.publishedNotice")}
          </AlertDescription>
        </Alert>
      )}

      <div
        className="grid gap-6"
        inert={authoringBusy}
        aria-busy={authoringBusy}
      >
        <section className="grid gap-3 rounded-xl border border-border p-4">
          <header className="grid gap-1">
            <h3 className="text-base font-semibold">
              {t("campaigns.editor.draftTitle")}
            </h3>
            <p className="text-sm text-muted-foreground">
              {t("campaigns.editor.draftHint")}
            </p>
          </header>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="campaign-name">
                {t("campaigns.editor.nameLabel")}
              </FieldLabel>
              <Input
                id="campaign-name"
                value={draft.name}
                disabled={!canEdit}
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="campaign-timezone">
                {t("campaigns.editor.timezoneLabel")}
              </FieldLabel>
              <TimezonePicker
                id="campaign-timezone"
                label={t("campaigns.editor.timezoneLabel")}
                value={draft.timezone}
                disabled={!canEdit}
                onChange={(timezone) => setDraft({ ...draft, timezone })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="campaign-start">
                {t("campaigns.editor.startLabel")}
              </FieldLabel>
              <DateTimeInput
                id="campaign-start"
                aria-label={t("campaigns.editor.startLabel")}
                timeLabel={t("campaigns.editor.startTimeLabel")}
                value={dateTimeInput(draft.campaignStart)}
                disabled={!canEdit}
                onChange={(value) =>
                  setDraft({
                    ...draft,
                    campaignStart: dateTimeValue(value),
                  })
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="campaign-end">
                {t("campaigns.editor.endLabel")}
              </FieldLabel>
              <DateTimeInput
                id="campaign-end"
                aria-label={t("campaigns.editor.endLabel")}
                timeLabel={t("campaigns.editor.endTimeLabel")}
                value={dateTimeInput(draft.campaignEnd)}
                disabled={!canEdit}
                onChange={(value) =>
                  setDraft({
                    ...draft,
                    campaignEnd: dateTimeValue(value),
                  })
                }
              />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="campaign-description">
              {t("campaigns.editor.descriptionLabel")}
            </FieldLabel>
            <Textarea
              id="campaign-description"
              value={draft.description}
              disabled={!canEdit}
              onChange={(event) =>
                setDraft({ ...draft, description: event.target.value })
              }
            />
          </Field>
        </section>

        <section className="grid gap-3 rounded-xl border border-border p-4">
          <header className="grid gap-1">
            <h3 className="text-base font-semibold">
              {t("campaigns.editor.blocksTitle")}
            </h3>
            <p className="text-sm text-muted-foreground">
              {t("campaigns.editor.blocksHint")}
            </p>
          </header>
          {draft.blocks.map((block, index) => (
            <Collapsible
              open={canEdit && expandedBlockId === block.id}
              onOpenChange={(open) =>
                setExpandedBlockId(open ? block.id : null)
              }
              className="grid gap-3 border-t border-border py-3 first:border-t-0 first:pt-0 last:pb-0"
              key={block.id}
            >
              <div className="grid gap-1">
                <div className="flex min-w-0 items-start justify-between gap-3">
                  <strong className="truncate text-sm">{block.name}</strong>
                  {canEdit && (
                    <CollapsibleTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="shrink-0"
                        />
                      }
                    >
                      {expandedBlockId === block.id ? (
                        <ChevronUp size={15} aria-hidden="true" />
                      ) : (
                        <ChevronDown size={15} aria-hidden="true" />
                      )}
                      {expandedBlockId === block.id
                        ? t("common:actions.close")
                        : t("common:actions.edit")}
                    </CollapsibleTrigger>
                  )}
                </div>
                <span className="text-xs text-muted-foreground">
                  {optionLabel(contentTypeOptions, block.contentType)} ·{" "}
                  {optionLabel(scheduleTypeOptions, block.type)} ·{" "}
                  {block.timezone}
                </span>
                <span className="text-xs text-muted-foreground">
                  {block.type === "one_time"
                    ? `${new Date(block.oneTimeStart ?? "").toLocaleString(locale)} – ${new Date(block.oneTimeEnd ?? "").toLocaleString(locale)}`
                    : `${block.dailyStart ?? ""} – ${block.dailyEnd ?? ""}`}
                </span>
                {canEdit && (
                  <CollapsibleContent className="grid gap-4 pt-2 sm:grid-cols-2">
                    <Field className="sm:col-span-2">
                      <FieldLabel htmlFor={`block-name-${block.id}`}>
                        {t("campaigns.editor.blockNameLabel", {
                          index: index + 1,
                        })}
                      </FieldLabel>
                      <Input
                        id={`block-name-${block.id}`}
                        value={block.name}
                        onChange={(event) =>
                          updateBlock(block.id, { name: event.target.value })
                        }
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`block-type-${block.id}`}>
                        {t("campaigns.editor.scheduleTypeLabel")}
                      </FieldLabel>
                      <Select
                        value={block.type}
                        onValueChange={(next) =>
                          updateBlock(block.id, {
                            type: next as CampaignBlock["type"],
                          })
                        }
                        items={scheduleTypeOptions}
                      >
                        <SelectTrigger
                          id={`block-type-${block.id}`}
                          aria-label={t("campaigns.editor.scheduleTypeAria", {
                            index: index + 1,
                          })}
                        >
                          <SelectValue>
                            {optionLabel(scheduleTypeOptions, block.type)}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {scheduleTypeOptions.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`block-timezone-${block.id}`}>
                        {t("campaigns.editor.blockTimezoneLabel")}
                      </FieldLabel>
                      <TimezonePicker
                        id={`block-timezone-${block.id}`}
                        label={t("campaigns.editor.blockTimezoneLabel")}
                        value={block.timezone}
                        onChange={(timezone) =>
                          updateBlock(block.id, { timezone })
                        }
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`block-priority-${block.id}`}>
                        {t("campaigns.editor.priorityLabel")}
                      </FieldLabel>
                      <Input
                        id={`block-priority-${block.id}`}
                        type="number"
                        min="0"
                        value={block.priority}
                        onChange={(event) =>
                          updateBlock(block.id, {
                            priority: Number(event.target.value),
                          })
                        }
                      />
                    </Field>
                    {/* The wrapping label names the checkbox; no extra
                        aria-label. */}
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={block.enabled}
                        onCheckedChange={(checked) =>
                          updateBlock(block.id, {
                            enabled: checked === true,
                          })
                        }
                      />
                      <span>{t("campaigns.editor.enabledLabel")}</span>
                    </label>
                    {block.type === "one_time" ? (
                      <>
                        <Field>
                          <FieldLabel htmlFor={`block-start-${block.id}`}>
                            {t("campaigns.editor.startsLabel")}
                          </FieldLabel>
                          <DateTimeInput
                            id={`block-start-${block.id}`}
                            aria-label={t("campaigns.editor.startsLabel")}
                            timeLabel={t("campaigns.editor.startTimeLabel")}
                            value={dateTimeInput(block.oneTimeStart)}
                            onChange={(value) =>
                              updateBlock(block.id, {
                                oneTimeStart: dateTimeValue(value),
                              })
                            }
                          />
                        </Field>
                        <Field>
                          <FieldLabel htmlFor={`block-end-${block.id}`}>
                            {t("campaigns.editor.endsLabel")}
                          </FieldLabel>
                          <DateTimeInput
                            id={`block-end-${block.id}`}
                            aria-label={t("campaigns.editor.endsLabel")}
                            timeLabel={t("campaigns.editor.endTimeLabel")}
                            value={dateTimeInput(block.oneTimeEnd)}
                            onChange={(value) =>
                              updateBlock(block.id, {
                                oneTimeEnd: dateTimeValue(value),
                              })
                            }
                          />
                        </Field>
                      </>
                    ) : (
                      <>
                        <Field>
                          <FieldLabel htmlFor={`block-range-start-${block.id}`}>
                            {t("campaigns.editor.rangeStartLabel")}
                          </FieldLabel>
                          <DateInput
                            id={`block-range-start-${block.id}`}
                            value={block.startDate ?? ""}
                            onChange={(value) =>
                              updateBlock(block.id, {
                                startDate: value || undefined,
                              })
                            }
                          />
                        </Field>
                        <Field>
                          <FieldLabel htmlFor={`block-range-end-${block.id}`}>
                            {t("campaigns.editor.rangeEndLabel")}
                          </FieldLabel>
                          <DateInput
                            id={`block-range-end-${block.id}`}
                            value={block.endDate ?? ""}
                            onChange={(value) =>
                              updateBlock(block.id, {
                                endDate: value || undefined,
                              })
                            }
                          />
                        </Field>
                        <Field>
                          <FieldLabel htmlFor={`block-daily-start-${block.id}`}>
                            {t("campaigns.editor.dailyStartLabel")}
                          </FieldLabel>
                          <Input
                            id={`block-daily-start-${block.id}`}
                            type="time"
                            value={block.dailyStart ?? ""}
                            onChange={(event) =>
                              updateBlock(block.id, {
                                dailyStart: event.target.value || undefined,
                              })
                            }
                          />
                        </Field>
                        <Field>
                          <FieldLabel htmlFor={`block-daily-end-${block.id}`}>
                            {t("campaigns.editor.dailyEndLabel")}
                          </FieldLabel>
                          <Input
                            id={`block-daily-end-${block.id}`}
                            type="time"
                            value={block.dailyEnd ?? ""}
                            onChange={(event) =>
                              updateBlock(block.id, {
                                dailyEnd: event.target.value || undefined,
                              })
                            }
                          />
                        </Field>
                        <fieldset className="grid gap-2 sm:col-span-2">
                          <legend className="text-sm font-medium">
                            {t("campaigns.editor.weekdaysLabel")}
                          </legend>
                          <div className="flex flex-wrap gap-x-4 gap-y-2">
                            {weekdayNames.map((label, day) => (
                              <label
                                key={label}
                                className="flex items-center gap-2 text-sm"
                              >
                                <Checkbox
                                  checked={
                                    weekdaysByBlock.get(block.id)?.has(day) ??
                                    false
                                  }
                                  onCheckedChange={(checked) => {
                                    const days = new Set(
                                      block.daysOfWeek ?? [],
                                    );
                                    if (checked === true) days.add(day);
                                    else days.delete(day);
                                    updateBlock(block.id, {
                                      daysOfWeek: [...days].sort(
                                        (a, b) => a - b,
                                      ),
                                    });
                                  }}
                                />
                                <span>{label}</span>
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      </>
                    )}
                  </CollapsibleContent>
                )}
              </div>
              {canEdit && expandedBlockId === block.id && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-fit"
                  onClick={() => {
                    setDraft({
                      ...draft,
                      blocks: draft.blocks.filter(
                        (_, itemIndex) => itemIndex !== index,
                      ),
                    });
                    setExpandedBlockId(null);
                  }}
                >
                  {t("campaigns.editor.removeButton")}
                </Button>
              )}
            </Collapsible>
          ))}
          {canEdit && (
            <div className="grid items-end gap-4 sm:grid-cols-3">
              <Field>
                <FieldLabel htmlFor="campaign-content-type">
                  {t("campaigns.editor.contentTypeLabel")}
                </FieldLabel>
                <Select
                  value={selectedType}
                  onValueChange={(next) => {
                    setSelectedType(next as CampaignBlock["contentType"]);
                    setSelectedContent("");
                    setSelectedContentName("");
                  }}
                  items={contentTypeOptions}
                >
                  <SelectTrigger
                    id="campaign-content-type"
                    aria-label={t("campaigns.editor.contentTypeLabel")}
                  >
                    <SelectValue>
                      {optionLabel(contentTypeOptions, selectedType)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {contentTypeOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="campaign-content">
                  {t("campaigns.editor.contentLabel")}
                </FieldLabel>
                <Button
                  id="campaign-content"
                  type="button"
                  variant="outline"
                  className="h-auto min-h-8 min-w-0 justify-start whitespace-normal wrap-anywhere"
                  onClick={() => setContentPickerOpen(true)}
                >
                  {selectedContentName || t("campaigns.editor.selectContent")}
                </Button>
                {contentPickerOpen && (
                  <PlaylistPicker
                    open
                    allowedKinds={[selectedType]}
                    selectedId={selectedContent}
                    title={t("campaigns.editor.selectContent")}
                    confirmLabel={t("common:actions.confirm")}
                    onClose={() => setContentPickerOpen(false)}
                    onConfirm={(choice) => {
                      const item =
                        choice.kind === "playlist"
                          ? choice.playlist
                          : choice.layout;
                      setSelectedContent(item.id);
                      setSelectedContentName(item.name);
                      setContentPickerOpen(false);
                    }}
                  />
                )}
              </Field>
              <Button
                type="button"
                variant="outline"
                onClick={addBlock}
                disabled={!selectedContent}
              >
                <Plus size={16} aria-hidden="true" />{" "}
                {t("campaigns.editor.addBlock")}
              </Button>
            </div>
          )}
        </section>

        <section className="grid gap-3 rounded-xl border border-border p-4">
          <header className="grid gap-1">
            <h3 className="text-base font-semibold">
              {t("campaigns.editor.destinationsTitle")}
            </h3>
            <p className="text-sm text-muted-foreground">
              {t("campaigns.editor.destinationsHint")}
            </p>
          </header>
          <div className="grid gap-2">
            {draft.destinations.map((item) => (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3"
                key={`${item.type}:${item.id}`}
              >
                <span className="text-sm">
                  {item.type} ·{" "}
                  {destinationLabel(
                    item,
                    screens.data?.items ?? [],
                    groups.data?.items ?? [],
                  )}
                </span>
                {canEdit && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        destinations: draft.destinations.filter(
                          (candidate) => candidate !== item,
                        ),
                      })
                    }
                  >
                    {t("campaigns.editor.removeButton")}
                  </Button>
                )}
              </div>
            ))}
          </div>
          {canEdit && (
            <div className="grid items-end gap-4 sm:grid-cols-3">
              <Field>
                <FieldLabel htmlFor="campaign-destination-type">
                  {t("campaigns.editor.destinationTypeLabel")}
                </FieldLabel>
                <Select
                  value={destinationType}
                  onValueChange={(next) => {
                    setDestinationType(next as CampaignDestination["type"]);
                    setDestination("");
                  }}
                  items={destinationTypeSelectOptions}
                >
                  <SelectTrigger
                    id="campaign-destination-type"
                    aria-label={t("campaigns.editor.destinationTypeLabel")}
                  >
                    <SelectValue>
                      {optionLabel(
                        destinationTypeSelectOptions,
                        destinationType,
                      )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {destinationTypeSelectOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="campaign-destination">
                  {t("campaigns.editor.destinationLabel")}
                </FieldLabel>
                <Combobox
                  items={destinationOptions.map((item) => item.id)}
                  value={destination || null}
                  onValueChange={(next) => setDestination(next ?? "")}
                  itemToStringLabel={(id) =>
                    destinationOptions.find((item) => item.id === id)?.name ??
                    id
                  }
                >
                  <ComboboxInput
                    id="campaign-destination"
                    className="w-full"
                    placeholder={t("campaigns.editor.selectDestination")}
                  />
                  <ComboboxContent>
                    <ComboboxEmpty>
                      {t("campaigns.editor.selectDestination")}
                    </ComboboxEmpty>
                    <ComboboxList>
                      {(id: string) => (
                        <ComboboxItem key={id} value={id}>
                          {destinationOptions.find((item) => item.id === id)
                            ?.name ?? id}
                        </ComboboxItem>
                      )}
                    </ComboboxList>
                  </ComboboxContent>
                </Combobox>
                {(destinationType === "screen" ? screens : groups).isError && (
                  <Alert variant="destructive">
                    <AlertDescription>
                      {apiErrorMessage(
                        (destinationType === "screen" ? screens : groups).error,
                      )}
                    </AlertDescription>
                    <Button
                      variant="outline"
                      onClick={() =>
                        void (
                          destinationType === "screen" ? screens : groups
                        ).refetch()
                      }
                    >
                      {t("common:actions.retry")}
                    </Button>
                  </Alert>
                )}
                {(destinationType === "screen" ? screens : groups)
                  .isLoading && <Skeleton className="h-8" />}
              </Field>
              <Button
                type="button"
                variant="outline"
                onClick={addDestination}
                disabled={!destination}
              >
                <Plus size={16} aria-hidden="true" />{" "}
                {t("campaigns.editor.addDestination")}
              </Button>
            </div>
          )}
        </section>

        <section className="grid gap-3 rounded-xl border border-border p-4">
          <header className="grid gap-1">
            <h3 className="text-base font-semibold">
              {t("campaigns.editor.preflightTitle")}
            </h3>
            <p className="text-sm text-muted-foreground">
              {t("campaigns.editor.preflightHint")}
            </p>
          </header>
          {!dirty && preflight.data && (
            <Alert variant={preflight.data.valid ? undefined : "destructive"}>
              <AlertDescription>
                <div>
                  {preflight.data.valid
                    ? t("campaigns.editor.readySummary", {
                        blocks: t("campaigns.editor.blockCount", {
                          count: preflight.data.blockCount,
                        }),
                        destinations: t("campaigns.editor.destinationCount", {
                          count: preflight.data.destinationCount,
                        }),
                      })
                    : t("campaigns.editor.notReady")}
                </div>
                {preflight.data.issues.map((issue) => (
                  <div key={`${issue.code}:${issue.message}`}>
                    {issue.severity}: {issue.message}
                  </div>
                ))}
              </AlertDescription>
            </Alert>
          )}
        </section>

        <section className="grid gap-3 rounded-xl border border-border p-4">
          <header className="grid gap-1">
            <h3 className="text-base font-semibold">
              {t("campaigns.editor.releasesTitle")}
            </h3>
            <p className="text-sm text-muted-foreground">
              {t("campaigns.editor.releasesHint")}
            </p>
          </header>
          {releases.data?.items.map((release) => (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3"
              key={release.id}
            >
              <div className="grid gap-0.5">
                <strong className="text-sm">
                  {t("campaigns.editor.releaseTitle", {
                    number: release.releaseNumber,
                  })}
                </strong>
                <span className="text-xs text-muted-foreground">
                  {t("campaigns.editor.releaseMeta", {
                    status: release.status,
                    date: release.publishedAt
                      ? new Date(release.publishedAt).toLocaleString(locale)
                      : t("campaigns.editor.notPublished"),
                  })}
                </span>
              </div>
              {canEdit && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => restore.mutate(release.id)}
                  disabled={
                    dirty ||
                    restore.isPending ||
                    save.isPending ||
                    publish.isPending ||
                    restorePublication.isPending
                  }
                >
                  <RotateCcw size={16} aria-hidden="true" />{" "}
                  {t("campaigns.editor.restoreDraft")}
                </Button>
              )}
            </div>
          ))}
        </section>

        <section className="grid gap-3 rounded-xl border border-border p-4">
          <header className="grid gap-1">
            <h3 className="text-base font-semibold">
              {t("campaigns.editor.publicationsTitle")}
            </h3>
            <p className="text-sm text-muted-foreground">
              {t("campaigns.editor.publicationsHint")}
            </p>
          </header>
          {history.data?.items.map((publication) => (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3"
              key={publication.id}
            >
              <div className="grid gap-0.5">
                <strong className="text-sm">
                  {t("campaigns.editor.releaseTitle", {
                    number: publication.revision,
                  })}
                </strong>
                <span className="text-xs text-muted-foreground">
                  {t("campaigns.editor.publicationMeta", {
                    method: publication.method,
                    date: new Date(publication.publishedAt).toLocaleString(
                      locale,
                    ),
                    screens: t("campaigns.editor.screenCount", {
                      count: publication.affectedScreenCount,
                    }),
                  })}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canEdit && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => restorePublication.mutate(publication.id)}
                    disabled={
                      dirty ||
                      restorePublication.isPending ||
                      save.isPending ||
                      publish.isPending ||
                      restore.isPending
                    }
                  >
                    {t("campaigns.editor.restoreAsDraft")}
                  </Button>
                )}
                {canPublish && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => rollback.mutate(publication.id)}
                    disabled={
                      dirty ||
                      rollback.isPending ||
                      save.isPending ||
                      publish.isPending
                    }
                  >
                    {t("campaigns.editor.rollbackToRelease")}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </section>
      </div>
    </section>
  );
}

function destinationLabel(
  item: CampaignDestination,
  screens: { id: string; name: string }[],
  groups: { id: string; name: string }[],
) {
  const source = item.type === "screen" ? screens : groups;
  return source.find((candidate) => candidate.id === item.id)?.name ?? item.id;
}
