import { newUuid } from "../lib/uuid";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import {
  EllipsisVertical,
  LayoutGrid,
  LayoutTemplate,
  List,
  Plus,
  Pointer,
  SquarePen,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api } from "../api/client";
import { layoutKeys, layoutQueries, playsAlone } from "../data/layouts";
import type {
  Layout,
  LayoutDocument,
  LayoutOrientation,
  LayoutSummary,
} from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { apiErrorMessage, useFormatLocale } from "../i18n";
import { FilterBar, type FilterDefinition } from "../components/FilterBar";
import { cn } from "cn";
import { LayoutThumbnail } from "../components/PresentationPreview";
import { Badge } from "../components/ui/badge";
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../components/ui/card";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../components/ui/item";
import { Alert, AlertDescription } from "../components/ui/alert";
import {
  buildTouchMenu,
  createTouchMenuPages,
  type TouchMenu,
} from "../components/layout-editor/touchMenuTemplate";
import { useConfirm } from "../components/ConfirmDialog";
import { useLinkedFromNotice } from "../content/useLinkedFromNotice";
import { Button } from "../components/ui/button";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group";
import {
  ActionContextMenu,
  ActionMenuButton,
  type StudioAction,
  type StudioActionGroup,
} from "../components/studio/ActionMenu";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import {
  Empty,
  EmptyContent,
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
import { ToggleGroup, ToggleGroupItem } from "../components/ui/toggle-group";
import { toast } from "../components/ui/toast";
import { hasCapability } from "../auth/capabilities";

export type LayoutsT = TFunction<"layouts", undefined>;

const presets = [
  {
    labelKey: "library.presetFullHdLandscape",
    orientation: "landscape" as const,
    width: 1920,
    height: 1080,
  },
  {
    labelKey: "library.presetFullHdPortrait",
    orientation: "portrait" as const,
    width: 1080,
    height: 1920,
  },
  {
    labelKey: "library.preset4kLandscape",
    orientation: "landscape" as const,
    width: 3840,
    height: 2160,
  },
  {
    labelKey: "library.preset4kPortrait",
    orientation: "portrait" as const,
    width: 2160,
    height: 3840,
  },
] as const;

type LayoutTemplateKind = "blank" | "announcement" | "touchMenu";

type PendingAnnouncementTemplate = {
  layoutId: string;
  draftRevision: number;
  document: LayoutDocument;
  placementIds: readonly string[];
  /** The pages that a touch menu opens. They exist before its cards do. */
  menu?: TouchMenu;
};

class AnnouncementDraftChangedError extends Error {}

function buildAnnouncementTemplate(draft: LayoutDocument) {
  const document = structuredClone(draft);
  const accentId = newUuid();
  const headlineId = newUuid();
  document.placements.push(
    {
      id: accentId,
      type: "primitive",
      name: "Accent",
      x: 0,
      y: 0,
      width: Math.max(24, document.canvas.width * 0.025),
      height: document.canvas.height,
      layer: 1,
      opacity: 1,
      visible: true,
      locked: false,
      primitive: { kind: "rectangle", fillColor: "#2D7FF9" },
    },
    {
      id: headlineId,
      type: "primitive",
      name: "Headline",
      x: document.canvas.width * 0.1,
      y: document.canvas.height * 0.24,
      width: document.canvas.width * 0.8,
      height: document.canvas.height * 0.5,
      layer: 2,
      opacity: 1,
      visible: true,
      locked: false,
      primitive: {
        kind: "text",
        // i18n-ignore: default headline text is layout content shown on screens, not UI
        text: "Announcement",
        fontFamily: "Inter",
        fontSize: 112,
        fontWeight: 700,
        textAlign: "left",
        verticalAlign: "center",
        color: "#F5F7FA",
        backgroundColor: "#00000000",
        lineHeight: 1.1,
        maximumLines: 3,
        overflow: "ellipsis",
      },
    },
  );
  return { document, placementIds: [accentId, headlineId] as const };
}

export type LayoutLibraryOrientationFilter = "all" | LayoutOrientation;
export type LayoutLibraryPublicationFilter =
  "all" | "published" | "changes" | "draft";
export type LayoutLibrarySort = "updated" | "name" | "created" | "published";
export type LayoutPublicationState = Exclude<
  LayoutLibraryPublicationFilter,
  "all"
>;

const layoutOrientationOptions = [
  { value: "all", labelKey: "library.orientationAll" },
  { value: "landscape", labelKey: "orientation.landscape" },
  { value: "portrait", labelKey: "orientation.portrait" },
  { value: "custom", labelKey: "orientation.custom" },
] as const;

const layoutPublicationOptions = [
  { value: "all", labelKey: "library.statusAll" },
  { value: "published", labelKey: "library.statusPublished" },
  { value: "changes", labelKey: "library.publicationChanges" },
  { value: "draft", labelKey: "library.publicationDraft" },
] as const;

const layoutSortOptions = [
  { value: "updated", labelKey: "library.sortUpdated" },
  { value: "name", labelKey: "library.sortName" },
  { value: "created", labelKey: "library.sortCreated" },
  { value: "published", labelKey: "library.sortPublished" },
] as const;

const layoutViewStorageKey = "tilecast.layout-library.view";

function storedLayoutView(): "grid" | "list" {
  if (typeof window === "undefined") return "grid";
  try {
    return window.localStorage.getItem(layoutViewStorageKey) === "list"
      ? "list"
      : "grid";
  } catch {
    return "grid";
  }
}

function timestamp(value?: string): number {
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

function orientationLabel(value: LayoutOrientation, t: LayoutsT): string {
  if (value === "landscape") return t("orientation.landscape");
  if (value === "portrait") return t("orientation.portrait");
  return t("orientation.custom");
}

export function layoutPublicationState(
  layout: LayoutSummary,
): LayoutPublicationState {
  if (!layout.publishedRevision) return "draft";
  if (layout.hasUnpublishedChanges) return "changes";
  return "published";
}

export function layoutPublicationLabel(
  layout: LayoutSummary,
  t: LayoutsT,
): string {
  const state = layoutPublicationState(layout);
  if (state === "draft") return t("library.publicationDraft");
  if (state === "changes") return t("library.publicationChanges");
  return t("library.publicationPublished", {
    revision: layout.publishedRevision,
  });
}

export function filterAndSortLayouts(
  layouts: LayoutSummary[],
  search: string,
  orientation: LayoutLibraryOrientationFilter,
  publication: LayoutLibraryPublicationFilter,
  sort: LayoutLibrarySort,
  t: LayoutsT,
  locale: string,
): LayoutSummary[] {
  const collator = new Intl.Collator(locale, {
    numeric: true,
    sensitivity: "base",
  });
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const filtered = layouts.filter((layout) => {
    const state = layoutPublicationState(layout);
    if (orientation !== "all" && layout.orientation !== orientation)
      return false;
    if (publication !== "all" && state !== publication) return false;
    if (!normalizedSearch) return true;
    const searchable = [
      layout.name,
      layout.description,
      layout.orientation,
      orientationLabel(layout.orientation, t),
      `${layout.canvasWidth}x${layout.canvasHeight}`,
      `${layout.canvasWidth} × ${layout.canvasHeight}`,
      layoutPublicationLabel(layout, t),
    ]
      .join(" ")
      .toLocaleLowerCase();
    return searchable.includes(normalizedSearch);
  });

  return [...filtered].sort((left, right) => {
    if (sort === "name") return collator.compare(left.name, right.name);
    if (sort === "created") {
      return (
        timestamp(right.createdAt) - timestamp(left.createdAt) ||
        collator.compare(left.name, right.name)
      );
    }
    if (sort === "published") {
      return (
        timestamp(right.publishedAt) - timestamp(left.publishedAt) ||
        timestamp(right.updatedAt) - timestamp(left.updatedAt) ||
        collator.compare(left.name, right.name)
      );
    }
    return (
      timestamp(right.updatedAt) - timestamp(left.updatedAt) ||
      collator.compare(left.name, right.name)
    );
  });
}

export function formatLayoutUpdatedAt(
  value: string,
  t: LayoutsT,
  locale: string,
  now = Date.now(),
): string {
  const valueTimestamp = Date.parse(value);
  if (!Number.isFinite(valueTimestamp)) return t("library.updatedUnavailable");
  const elapsed = Math.max(0, now - valueTimestamp);
  if (elapsed < 60_000) return t("library.updatedJustNow");
  if (elapsed < 3_600_000) {
    const minutes = Math.max(1, Math.floor(elapsed / 60_000));
    return t("library.updatedMinutesAgo", { count: minutes });
  }
  if (elapsed < 86_400_000) {
    const hours = Math.max(1, Math.floor(elapsed / 3_600_000));
    return t("library.updatedHoursAgo", { count: hours });
  }
  if (elapsed < 604_800_000) {
    const days = Math.max(1, Math.floor(elapsed / 86_400_000));
    return t("library.updatedDaysAgo", { count: days });
  }
  const options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
  };
  if (new Date(valueTimestamp).getFullYear() !== new Date(now).getFullYear()) {
    options.year = "numeric";
  }
  return t("library.updatedOnDate", {
    date: new Intl.DateTimeFormat(locale, options).format(valueTimestamp),
  });
}

// Container queries follow the space the library gets, which shrinks with the
// sidebar. Matches the playlist library.
const gridClassName =
  "grid grid-cols-1 gap-4 @md:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4 @7xl:grid-cols-5";

type LayoutEntryProps = {
  layout: LayoutSummary;
  actions: StudioActionGroup[];
  canManage: boolean;
};

function LayoutLink({
  layout,
  canManage,
}: Pick<LayoutEntryProps, "layout" | "canManage">) {
  const { t } = useTranslation("layouts");
  return (
    <Link
      to={`/layouts/${layout.id}`}
      title={layout.name}
      className="outline-none after:absolute after:inset-0"
      aria-label={
        canManage
          ? t("library.cardEdit", { name: layout.name })
          : t("library.cardOpen", { name: layout.name })
      }
    >
      {layout.name}
    </Link>
  );
}

/** Canvas size and last change, the facts every Layout has. */
function LayoutFacts({ layout }: { layout: LayoutSummary }) {
  const { t } = useTranslation("layouts");
  const locale = useFormatLocale();
  return (
    <>
      {layout.canvasWidth} × {layout.canvasHeight}
      {" · "}
      {formatLayoutUpdatedAt(layout.updatedAt, t, locale)}
    </>
  );
}

/** Badges only what sets a Layout apart; a published one has none. */
function LayoutBadges({
  layout,
  className,
}: {
  layout: LayoutSummary;
  className?: string;
}) {
  const { t } = useTranslation("layouts");
  const unpublished = layoutPublicationState(layout) !== "published";
  if (!unpublished && !layout.recordDataSourceId) return null;
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-1", className)}>
      {unpublished && (
        <Badge variant="secondary">{layoutPublicationLabel(layout, t)}</Badge>
      )}
      {layout.recordDataSourceId && (
        <Badge variant="outline">{t("details.title")}</Badge>
      )}
    </div>
  );
}

function LayoutMenu({
  label,
  actions,
}: {
  label: string;
  actions: StudioActionGroup[];
}) {
  return (
    <ActionMenuButton
      label={label}
      actions={actions}
      variant="ghost"
      size="icon-sm"
      triggerIcon={<EllipsisVertical aria-hidden="true" />}
    />
  );
}

function LayoutCard({ layout, actions, canManage }: LayoutEntryProps) {
  const { t } = useTranslation("layouts");
  const label = t("library.cardActions", { name: layout.name });
  return (
    <ActionContextMenu
      label={label}
      title={layout.name}
      actions={actions}
      render={
        <Card
          role="article"
          size="sm"
          data-orientation={layout.orientation}
          data-publication={layoutPublicationState(layout)}
          className="relative min-w-0 gap-0 py-0 transition-shadow hover:ring-foreground/25 has-[a:focus-visible]:ring-[3px] has-[a:focus-visible]:ring-ring/50"
        />
      }
    >
      <LayoutThumbnail layout={layout} />
      {/* A container would hold the title link's overlay inside the header. */}
      <CardHeader className="[container-type:normal]! flex-1 content-start rounded-none border-t py-3">
        <CardTitle className="min-w-0 truncate">
          <LayoutLink layout={layout} canManage={canManage} />
        </CardTitle>
        <CardDescription className="min-w-0 text-xs tabular-nums">
          <LayoutFacts layout={layout} />
        </CardDescription>
        <CardAction className="relative z-10">
          <LayoutMenu label={label} actions={actions} />
        </CardAction>
        {layout.description && (
          <CardDescription
            title={layout.description}
            className="col-span-full line-clamp-2 min-w-0 wrap-anywhere"
          >
            {layout.description}
          </CardDescription>
        )}
        <LayoutBadges layout={layout} className="col-span-full mt-1" />
      </CardHeader>
    </ActionContextMenu>
  );
}

function LayoutRow({ layout, actions, canManage }: LayoutEntryProps) {
  const { t } = useTranslation("layouts");
  const label = t("library.cardActions", { name: layout.name });
  return (
    <ActionContextMenu
      label={label}
      title={layout.name}
      actions={actions}
      className="contents"
    >
      <Item
        size="sm"
        variant="outline"
        className="relative flex-nowrap gap-3"
        data-orientation={layout.orientation}
        data-publication={layoutPublicationState(layout)}
      >
        <ItemMedia className="group-has-data-[slot=item-description]/item:translate-y-0 group-has-data-[slot=item-description]/item:self-center">
          <LayoutThumbnail layout={layout} className="w-20 rounded-md" />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="max-w-full">
            <LayoutLink layout={layout} canManage={canManage} />
          </ItemTitle>
          <ItemDescription className="line-clamp-1 text-xs tabular-nums">
            <LayoutFacts layout={layout} />
          </ItemDescription>
          <LayoutBadges layout={layout} />
        </ItemContent>
        <ItemActions className="relative z-10">
          <LayoutMenu label={label} actions={actions} />
        </ItemActions>
      </Item>
    </ActionContextMenu>
  );
}

export function LayoutsPage() {
  const { t } = useTranslation(["layouts", "common", "schedules"]);
  const formatLocale = useFormatLocale();
  const auth = useAuth();
  const csrf = auth.status?.csrfToken ?? "";
  const canManage = hasCapability(auth.status, "layout.edit");
  const canSchedule =
    hasCapability(auth.status, "schedule.read") &&
    hasCapability(auth.status, "schedule.edit");
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { t: tScreens } = useTranslation("screens");
  const [search, setSearch] = useState("");
  const [orientation, setOrientation] =
    useState<LayoutLibraryOrientationFilter>("all");
  const [publication, setPublication] =
    useState<LayoutLibraryPublicationFilter>("all");
  const [sort, setSort] = useState<LayoutLibrarySort>("updated");
  const [view, setView] = useState<"grid" | "list">(storedLayoutView);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [preset, setPreset] = useState(0);
  const [template, setTemplate] = useState<LayoutTemplateKind>("blank");
  const [actionError, setActionError] = useState("");
  const pendingAnnouncementRef = useRef<PendingAnnouncementTemplate | null>(
    null,
  );
  const [pendingAnnouncementLayoutId, setPendingAnnouncementLayoutId] =
    useState<string>();
  const [renaming, setRenaming] = useState<LayoutSummary>();
  const [renameName, setRenameName] = useState("");
  const { confirm, dialog: confirmDialog } = useConfirm();
  const withLinkedFrom = useLinkedFromNotice();

  const layouts = useInfiniteQuery(layoutQueries.pages(search));
  const touchMenuTemplate = (layout: Layout) => {
    const menu = buildTouchMenu(layout.draft, {
      heading: t("library.touchMenu.heading"),
      cards: [
        t("library.touchMenu.directory"),
        t("library.touchMenu.events"),
        t("library.touchMenu.information"),
      ],
      pageBody: t("library.touchMenu.pageBody"),
      pageName: (card) =>
        t("tap.newPageName", { layout: layout.name, name: card }),
    });
    return { document: menu.document, placementIds: menu.placementIds, menu };
  };
  const templateDocument = async (pending: PendingAnnouncementTemplate) =>
    pending.menu ? createTouchMenuPages(pending.menu, csrf) : pending.document;
  const create = useMutation({
    mutationFn: async () => {
      const pendingAnnouncement = pendingAnnouncementRef.current;
      if (pendingAnnouncement) {
        const current = await api.layout(pendingAnnouncement.layoutId);
        const templateWasSaved = pendingAnnouncement.placementIds.every((id) =>
          current.draft.placements.some((placement) => placement.id === id),
        );
        if (templateWasSaved) return current;
        if (current.draftRevision !== pendingAnnouncement.draftRevision) {
          throw new AnnouncementDraftChangedError(
            t("library.announcementDraftChanged"),
          );
        }
        return api.saveLayoutDraft(
          current.id,
          current.draftRevision,
          await templateDocument(pendingAnnouncement),
          csrf,
        );
      }

      const selectedPreset = presets[preset]!;
      const created = await api.createLayout(
        {
          name: name.trim(),
          description: description.trim(),
          orientation: selectedPreset.orientation,
          canvasWidth: selectedPreset.width,
          canvasHeight: selectedPreset.height,
        },
        csrf,
      );
      if (template === "blank") return created;
      const pending: PendingAnnouncementTemplate = {
        layoutId: created.id,
        draftRevision: created.draftRevision,
        ...(template === "announcement"
          ? buildAnnouncementTemplate(created.draft)
          : touchMenuTemplate(created)),
      };
      pendingAnnouncementRef.current = pending;
      setPendingAnnouncementLayoutId(created.id);
      return api.saveLayoutDraft(
        created.id,
        created.draftRevision,
        await templateDocument(pending),
        csrf,
      );
    },
    onSuccess: (layout) => {
      pendingAnnouncementRef.current = null;
      setPendingAnnouncementLayoutId(undefined);
      toast.add({ title: t("library.toastCreated"), type: "success" });
      void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
      void navigate(`/layouts/${layout.id}`);
    },
    onError: () => {
      if (pendingAnnouncementRef.current) {
        void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
      }
    },
  });
  const announcementDraftChanged =
    create.error instanceof AnnouncementDraftChangedError;
  const duplicate = useMutation({
    mutationFn: (id: string) => api.duplicateLayout(id, csrf),
    onMutate: () => setActionError(""),
    onSuccess: (layout) => {
      toast.add({ title: t("library.toastDuplicated"), type: "success" });
      void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
      void navigate(`/layouts/${layout.id}`);
    },
    onError: (error) =>
      setActionError(
        error instanceof Error
          ? apiErrorMessage(error)
          : t("library.duplicateFailed"),
      ),
  });
  const rename = useMutation({
    mutationFn: ({
      layout,
      nextName,
    }: {
      layout: LayoutSummary;
      nextName: string;
    }) =>
      api.updateLayout(
        layout.id,
        { name: nextName, description: layout.description },
        csrf,
      ),
    onMutate: () => setActionError(""),
    onSuccess: () => {
      toast.add({ title: t("library.toastRenamed"), type: "success" });
      setRenaming(undefined);
      setRenameName("");
      void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
    },
    onError: (error) =>
      setActionError(
        error instanceof Error
          ? apiErrorMessage(error)
          : t("library.renameFailed"),
      ),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteLayout(id, csrf),
    onMutate: () => setActionError(""),
    onSuccess: () => {
      toast.add({ title: t("library.toastDeleted"), type: "success" });
      void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
    },
    onError: (error) =>
      setActionError(
        error instanceof Error
          ? apiErrorMessage(error)
          : t("library.deleteFailed"),
      ),
  });
  const requestDelete = async (layout: LayoutSummary) => {
    // The list has no usage. Without it, the confirmation is still correct.
    const detail = await queryClient
      .fetchQuery(layoutQueries.detail(layout.id))
      .catch(() => undefined);
    const confirmed = await confirm({
      title: t("library.deleteTitle", {
        name: layout.name || t("library.deleteFallbackName"),
      }),
      body: withLinkedFrom(
        t("library.deleteDescription"),
        detail && [...detail.usage.linkedFrom, ...detail.usage.startPageOf],
      ),
      action: t("library.deleteSubmit"),
      destructive: true,
    });
    if (confirmed) remove.mutate(layout.id);
  };

  useEffect(() => {
    if (canManage && searchParams.get("create") === "1") setCreating(true);
  }, [canManage, searchParams]);

  useEffect(() => {
    try {
      window.localStorage.setItem(layoutViewStorageKey, view);
    } catch {
      // The view preference is optional; the library remains usable without storage.
    }
  }, [view]);

  const allLayouts = useMemo(
    () => layouts.data?.pages.flatMap((page) => page.items) ?? [],
    [layouts.data?.pages],
  );
  const totalLayouts = layouts.data?.pages[0]?.total ?? 0;
  const visibleLayouts = useMemo(
    () =>
      filterAndSortLayouts(
        allLayouts,
        search,
        orientation,
        publication,
        sort,
        t,
        formatLocale,
      ),
    [allLayouts, formatLocale, orientation, publication, search, sort, t],
  );
  const orientationOptions = layoutOrientationOptions.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
  const publicationOptions = layoutPublicationOptions.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
  const sortOptions = layoutSortOptions.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
  const filterDefinitions: FilterDefinition[] = [
    {
      key: "search",
      kind: "search",
      label: t("library.searchLabel"),
      placeholder: t("library.searchPlaceholder"),
    },
    {
      key: "orientation",
      kind: "select",
      label: t("library.filterOrientation"),
      allLabel: orientationOptions[0]?.label ?? t("library.orientationAll"),
      options: orientationOptions.slice(1),
    },
    {
      key: "publication",
      kind: "select",
      label: t("library.filterStatus"),
      allLabel: publicationOptions[0]?.label ?? t("library.statusAll"),
      options: publicationOptions.slice(1),
    },
  ];

  const closeCreate = () => {
    const creationPending = create.isPending;
    if (announcementDraftChanged && pendingAnnouncementRef.current) {
      pendingAnnouncementRef.current = null;
      setPendingAnnouncementLayoutId(undefined);
    }
    setCreating(false);
    if (!creationPending && !pendingAnnouncementRef.current) {
      setName("");
      setDescription("");
      setPreset(0);
      setTemplate("blank");
    }
    if (!creationPending) create.reset();
    if (searchParams.has("create")) {
      const next = new URLSearchParams(searchParams);
      next.delete("create");
      setSearchParams(next, { replace: true });
    }
  };
  const openRename = (layout: LayoutSummary) => {
    setActionError("");
    setRenaming(layout);
    setRenameName(layout.name);
  };
  const closeRename = () => {
    setRenaming(undefined);
    setRenameName("");
    rename.reset();
  };
  const createFieldsDisabled =
    create.isPending || Boolean(pendingAnnouncementLayoutId);
  const clearLibraryFilters = () => {
    setSearch("");
    setOrientation("all");
    setPublication("all");
  };
  const actionsFor = (layout: LayoutSummary): StudioActionGroup[] => {
    const playable = playsAlone(layout);
    const primary: StudioAction[] = [
      {
        id: "open",
        label: canManage ? t("common:actions.edit") : t("library.menuOpen"),
        icon: "edit",
        onSelect: () => void navigate(`/layouts/${layout.id}`),
      },
    ];
    if (playable && hasCapability(auth.status, "screen.manage")) {
      primary.push({
        id: "assign-content",
        label: tScreens("grid.assignContent"),
        icon: "screens",
        onSelect: () =>
          void navigate(
            `/screens/bulk?layout=${encodeURIComponent(layout.id)}`,
          ),
      });
    }
    const danger: StudioAction[] = [];
    if (canManage) {
      primary.push(
        {
          id: "rename",
          label: t("library.menuRename"),
          icon: "rename",
          disabled: rename.isPending,
          onSelect: () => openRename(layout),
        },
        {
          id: "duplicate",
          label: t("library.menuDuplicate"),
          icon: "duplicate",
          disabled: duplicate.isPending,
          onSelect: () => duplicate.mutate(layout.id),
        },
      );
      danger.push({
        id: "delete",
        label: t("common:actions.delete"),
        icon: "trash",
        role: "destructive",
        disabled: remove.isPending,
        onSelect: () => void requestDelete(layout),
      });
    }
    const scheduling: StudioAction[] =
      canSchedule && playable
        ? [
            {
              id: "schedule",
              label: t("schedules:page.create"),
              icon: "schedules",
              onSelect: () =>
                void navigate(
                  `/schedules/new?layout=${encodeURIComponent(layout.id)}`,
                ),
            },
          ]
        : [];
    return [{ actions: primary }, { actions: scheduling }, { actions: danger }];
  };

  const createButton = canManage ? (
    <Button type="button" className="ms-auto" onClick={() => setCreating(true)}>
      <Plus aria-hidden="true" />
      {t("library.createLayout")}
    </Button>
  ) : null;

  return (
    <section className="grid w-full min-w-0 gap-4">
      <h1 className="sr-only">{t("library.title")}</h1>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {layouts.data ? (
          <p
            className="text-sm text-muted-foreground tabular-nums"
            aria-live="polite"
          >
            {visibleLayouts.length === totalLayouts
              ? t("library.count", { count: totalLayouts })
              : t("library.showingCount", {
                  count: totalLayouts,
                  shown: visibleLayouts.length,
                  total: totalLayouts,
                })}
          </p>
        ) : layouts.isLoading ? (
          <Skeleton className="h-5 w-24" />
        ) : null}
        {createButton}
      </div>
      <FilterBar
        definitions={filterDefinitions}
        values={{
          search,
          orientation: orientation === "all" ? "" : orientation,
          publication: publication === "all" ? "" : publication,
        }}
        onChange={(key, value) => {
          if (key === "search") setSearch(value);
          if (key === "orientation")
            setOrientation((value || "all") as LayoutLibraryOrientationFilter);
          if (key === "publication")
            setPublication((value || "all") as LayoutLibraryPublicationFilter);
        }}
        onClear={clearLibraryFilters}
      >
        <Select
          items={sortOptions}
          value={sort}
          onValueChange={(next) => setSort(next as LayoutLibrarySort)}
        >
          <SelectTrigger
            aria-label={t("library.sortLabel")}
            className="w-48 max-sm:flex-1"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sortOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <ToggleGroup
          aria-label={t("library.viewLabel")}
          variant="outline"
          spacing={0}
          value={[view]}
          onValueChange={(values) => {
            const next = values[0];
            if (next === "grid" || next === "list") setView(next);
          }}
        >
          <ToggleGroupItem value="grid" aria-label={t("library.viewGrid")}>
            <LayoutGrid size={16} aria-hidden="true" />
          </ToggleGroupItem>
          <ToggleGroupItem value="list" aria-label={t("library.viewList")}>
            <List size={16} aria-hidden="true" />
          </ToggleGroupItem>
        </ToggleGroup>
      </FilterBar>

      {layouts.isError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>
              {layouts.error instanceof Error
                ? apiErrorMessage(layouts.error)
                : t("library.loadFailed")}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={layouts.isFetching}
              onClick={() => void layouts.refetch()}
            >
              {t("common:actions.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {actionError && (
        <Alert variant="destructive">
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      {layouts.isLoading ? (
        <div role="status" aria-label={t("common:status.loading")}>
          {view === "grid" ? (
            <div className="@container" aria-hidden="true">
              <div className={gridClassName}>
                {Array.from({ length: 4 }, (_, index) => (
                  <Card key={index} size="sm" className="gap-0 py-0">
                    <Skeleton className="aspect-video rounded-none" />
                    <CardHeader className="rounded-none border-t py-3">
                      <Skeleton className="h-5 w-3/5" />
                      <Skeleton className="h-3.5 w-4/5" />
                    </CardHeader>
                  </Card>
                ))}
              </div>
            </div>
          ) : (
            <div className="grid gap-2" aria-hidden="true">
              <Skeleton className="h-16" />
              <Skeleton className="h-16" />
            </div>
          )}
        </div>
      ) : layouts.isError && !layouts.data ? null : allLayouts.length === 0 &&
        !search.trim() ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LayoutTemplate size={24} aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("library.emptyTitle")}</EmptyTitle>
            <EmptyDescription>
              {canManage
                ? t("library.emptyCreateHint")
                : t("library.emptyReadOnlyHint")}
            </EmptyDescription>
          </EmptyHeader>
          {canManage && (
            <EmptyContent>
              <Button type="button" onClick={() => setCreating(true)}>
                {t("library.createLayout")}
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : visibleLayouts.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LayoutTemplate size={24} aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("library.noResultsTitle")}</EmptyTitle>
            <EmptyDescription>{t("library.noResultsHint")}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              type="button"
              variant="outline"
              onClick={clearLibraryFilters}
            >
              {t("library.clearFilters")}
            </Button>
          </EmptyContent>
        </Empty>
      ) : view === "grid" ? (
        <div className="@container">
          <div className={gridClassName}>
            {visibleLayouts.map((layout) => (
              <LayoutCard
                key={layout.id}
                layout={layout}
                actions={actionsFor(layout)}
                canManage={canManage}
              />
            ))}
          </div>
        </div>
      ) : (
        <ItemGroup
          render={<ul />}
          className="has-data-[size=sm]:gap-2"
          data-density-surface="collection"
        >
          {visibleLayouts.map((layout) => (
            <li key={layout.id}>
              <LayoutRow
                layout={layout}
                actions={actionsFor(layout)}
                canManage={canManage}
              />
            </li>
          ))}
        </ItemGroup>
      )}

      {layouts.hasNextPage && (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            disabled={layouts.isFetchingNextPage}
            onClick={() => void layouts.fetchNextPage()}
          >
            {layouts.isFetchingNextPage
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
        <DialogContent className="max-w-lg" scrollable>
          <DialogHeader>
            <DialogTitle>{t("library.createLayout")}</DialogTitle>
            <DialogDescription>
              {t("library.createDescription")}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="-mx-1 grid content-start gap-4 px-1">
            <Field>
              <FieldLabel htmlFor="layout-create-name">
                {t("library.formName")}
              </FieldLabel>
              <Input
                id="layout-create-name"
                autoFocus
                disabled={createFieldsDisabled}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="layout-create-description">
                {t("library.formDescription")}
              </FieldLabel>
              <Textarea
                id="layout-create-description"
                rows={3}
                disabled={createFieldsDisabled}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </Field>
            <fieldset className="grid gap-2">
              <legend className="text-sm font-medium">
                {t("canvas.sizeTitle")}
              </legend>
              <RadioGroup
                className="sm:grid-cols-2"
                aria-label={t("canvas.sizeTitle")}
                value={String(preset)}
                disabled={createFieldsDisabled}
                onValueChange={(value) => setPreset(Number(value))}
              >
                {presets.map((item, index) => (
                  <FieldLabel key={item.labelKey} className="w-full min-w-0">
                    <Field orientation="horizontal" className="items-center">
                      <RadioGroupItem value={String(index)} />
                      <span
                        aria-hidden="true"
                        className={
                          item.orientation === "landscape"
                            ? "h-6 w-10 shrink-0 rounded-sm border-2 border-current"
                            : "h-10 w-6 shrink-0 rounded-sm border-2 border-current"
                        }
                      />
                      <span className="grid min-w-0 gap-0.5 wrap-anywhere">
                        <strong className="text-sm">{t(item.labelKey)}</strong>
                        <small className="text-xs font-normal opacity-80">
                          {item.width} × {item.height}
                        </small>
                      </span>
                    </Field>
                  </FieldLabel>
                ))}
              </RadioGroup>
            </fieldset>
            <fieldset className="grid gap-2">
              <legend className="text-sm font-medium">
                {t("library.templateLegend")}
              </legend>
              <RadioGroup
                className="sm:grid-cols-2"
                aria-label={t("library.templateLegend")}
                value={template}
                disabled={createFieldsDisabled}
                onValueChange={(value: unknown) => {
                  if (
                    value === "blank" ||
                    value === "announcement" ||
                    value === "touchMenu"
                  )
                    setTemplate(value);
                }}
              >
                <FieldLabel className="w-full min-w-0">
                  <Field orientation="horizontal" className="items-center">
                    <RadioGroupItem value="blank" />
                    <LayoutTemplate size={20} aria-hidden="true" />
                    <span className="grid min-w-0 gap-0.5 wrap-anywhere">
                      <strong className="text-sm">
                        {t("library.templateBlank")}
                      </strong>
                      <small className="text-xs font-normal opacity-80">
                        {t("library.templateBlankHint")}
                      </small>
                    </span>
                  </Field>
                </FieldLabel>
                <FieldLabel className="w-full min-w-0">
                  <Field orientation="horizontal" className="items-center">
                    <RadioGroupItem value="announcement" />
                    <SquarePen size={20} aria-hidden="true" />
                    <span className="grid min-w-0 gap-0.5 wrap-anywhere">
                      <strong className="text-sm">
                        {t("library.templateAnnouncement")}
                      </strong>
                      <small className="text-xs font-normal opacity-80">
                        {t("library.templateAnnouncementHint")}
                      </small>
                    </span>
                  </Field>
                </FieldLabel>
                <FieldLabel className="w-full min-w-0">
                  <Field orientation="horizontal" className="items-center">
                    <RadioGroupItem value="touchMenu" />
                    <Pointer size={20} aria-hidden="true" />
                    <span className="grid min-w-0 gap-0.5 wrap-anywhere">
                      <strong className="text-sm">
                        {t("library.templateTouchMenu")}
                      </strong>
                      <small className="text-xs font-normal opacity-80">
                        {t("library.templateTouchMenuHint")}
                      </small>
                    </span>
                  </Field>
                </FieldLabel>
              </RadioGroup>
            </fieldset>
            {create.error && (
              <Alert variant="destructive">
                <AlertDescription>
                  {pendingAnnouncementLayoutId && (
                    <p>
                      {announcementDraftChanged
                        ? t("library.announcementDraftChanged")
                        : template === "touchMenu"
                          ? t("library.touchMenuInitFailed")
                          : t("library.announcementInitFailed")}
                    </p>
                  )}
                  {!announcementDraftChanged &&
                    (create.error instanceof Error
                      ? apiErrorMessage(create.error)
                      : t("library.createFailed"))}
                </AlertDescription>
              </Alert>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeCreate}>
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              disabled={!name.trim() || create.isPending}
              onClick={() => create.mutate()}
            >
              {pendingAnnouncementLayoutId
                ? create.isPending
                  ? t("library.announcementSaving")
                  : t("library.announcementRetry")
                : create.isPending
                  ? t("library.creating")
                  : t("library.createLayout")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(renaming)}
        onOpenChange={(open) => {
          if (!open) closeRename();
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("library.renameTitle")}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-4">
            <Field>
              <FieldLabel htmlFor="layout-rename-name">
                {t("library.formName")}
              </FieldLabel>
              <Input
                id="layout-rename-name"
                autoFocus
                value={renameName}
                onChange={(event) => setRenameName(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.nativeEvent.isComposing &&
                    !rename.isPending &&
                    renaming &&
                    renameName.trim() &&
                    renameName.trim() !== renaming.name
                  ) {
                    rename.mutate({
                      layout: renaming,
                      nextName: renameName.trim(),
                    });
                  }
                }}
              />
            </Field>
            {rename.error && (
              <Alert variant="destructive">
                <AlertDescription>
                  {rename.error instanceof Error
                    ? apiErrorMessage(rename.error)
                    : t("library.renameFailed")}
                </AlertDescription>
              </Alert>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeRename}>
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              disabled={
                !renaming ||
                !renameName.trim() ||
                renameName.trim() === renaming.name ||
                rename.isPending
              }
              onClick={() => {
                if (!renaming) return;
                rename.mutate({
                  layout: renaming,
                  nextName: renameName.trim(),
                });
              }}
            >
              {rename.isPending
                ? t("common:actions.saving")
                : t("library.renameSave")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </section>
  );
}

export const layoutPresets: {
  labelKey: string;
  orientation: LayoutOrientation;
  width: number;
  height: number;
}[] = [...presets];
