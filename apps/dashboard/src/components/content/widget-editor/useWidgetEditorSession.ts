/**
 * The one owner of a Widget authoring session (docs/widget-authoring.md).
 *
 * It holds the saved baseline and the working draft, derives whether
 * anything changed, validates, saves, protects unsaved work from
 * navigation, and routes after a save or on close. Nothing else in the
 * editor keeps its own copy of these, and no Widget type can replace them.
 * Preview state (frame, zoom, time) lives in the preview pane and never
 * touches the draft.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router";
import { api, ApiError } from "@/api/client";
import type { Asset, WidgetDefinition } from "@/api/types";
import { toast } from "@/components/ui/toast";
import { recommendedFrameOf } from "@/content/widgetGeometry";
import { contentKeys, contentQueries } from "@/data/content";
import {
  uploadDestination,
  uploadFolders,
  useMyAccess,
} from "@/content/mediaPermissions";
import { apiErrorMessage } from "@/i18n";
import { withParam } from "@/navigation/returnPaths";
import { useNavigationWarning } from "@/settings/useNavigationWarning";
import type { WidgetAuthoringSection } from "@tilecast/widget-sdk";
import type { WidgetAuthoring } from "./widgetAuthoring";
import {
  initialDraft,
  sameDraft,
  widgetSaveInput,
  type WidgetConfiguration,
  type WidgetDraft,
} from "./widgetEditorModel";
import { useSaveShortcut } from "@/hooks/use-save-shortcut";
import {
  firstProblemFocus,
  validateWidgetDraft,
} from "./widgetEditorValidation";
import { enqueueWidgetSnapshot } from "./snapshotQueue";

export type WidgetSaveState = "saved" | "unsaved" | "saving" | "error";

/** Where the editor should move focus to show a problem. */
export type WidgetFocusRequest = {
  readonly target: "field" | "details";
  readonly path?: string;
  readonly section?: WidgetAuthoringSection;
  readonly nonce: number;
};

export type WidgetEditorSessionOptions = {
  definition: WidgetDefinition;
  authoring: Exclude<WidgetAuthoring, { kind: "unsupported" }>;
  /** The saved Widget; absent while creating a new one. */
  asset?: Asset;
  /** What a new Widget starts with instead of its defaults. */
  startingConfiguration?: WidgetConfiguration;
  csrf: string;
  readOnly: boolean;
  /** A validated in-app path the editor returns to. */
  returnTo: string | null;
  /** This Widget was created in the current trip from returnTo. */
  createdHere: boolean;
};

export function useWidgetEditorSession({
  definition,
  authoring,
  asset,
  startingConfiguration,
  csrf,
  readOnly,
  returnTo,
  createdHere,
}: WidgetEditorSessionOptions) {
  const { t } = useTranslation(["content", "common"]);
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const newName = t("widgets.editor.newName", { name: definition.name });
  const [start] = useState(() => {
    const draft = initialDraft(definition, authoring, asset, newName);
    return asset || !startingConfiguration
      ? draft
      : { ...draft, configuration: startingConfiguration };
  });
  // A create that changed the draft while in flight hands its newer draft to
  // the created Widget's route, so those edits survive the navigation.
  const carried = (location.state as { carriedDraft?: WidgetDraft } | null)
    ?.carriedDraft;
  const [baseline, setBaseline] = useState<WidgetDraft>(start);
  const [draft, setDraft] = useState<WidgetDraft>(
    asset && carried ? carried : start,
  );
  const isNew = !asset;
  const needsDestination = isNew && !readOnly;
  const access = useMyAccess(needsDestination);
  const restricted = access.data?.content.libraryMode === "restricted";
  const folders = useQuery({
    ...contentQueries.folders(),
    enabled: needsDestination && restricted,
  });
  const [chosenFolder, setChosenFolder] = useState<string>();
  const permissions = {
    libraryAll: access.data?.content.libraryMode === "all",
    writableFolderIds: new Set(access.data?.content.writableFolderIds ?? []),
  };
  const destinationFolders = uploadFolders(permissions, folders.data ?? []);
  const destination = uploadDestination(permissions, {
    chosen: chosenFolder,
    folders: folders.data ?? [],
  });
  const destinationError = access.isError || (restricted && folders.isError);
  const destinationLoading =
    access.isPending || (restricted && folders.isPending);
  const destinationReady =
    !needsDestination ||
    (!destinationError && !destinationLoading && destination !== null);
  // Edits since the Widget opened or was last saved.
  const changed = !sameDraft(baseline, draft);
  // A new Widget needs saving even before it is edited.
  const dirty = isNew || changed;
  const validation = useMemo(
    () => validateWidgetDraft(definition, draft, t),
    [definition, draft, t],
  );
  // Problems are shown after someone tries to save, not while they type.
  const [revealed, setRevealed] = useState(false);
  const [focusRequest, setFocusRequest] = useState<WidgetFocusRequest | null>(
    null,
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Counts wholesale replacements of the draft (Discard), so list rows in
  // the inspector start over instead of inheriting the old rows' identity.
  const [draftEpoch, setDraftEpoch] = useState(0);

  // One pass for the editor's own departures (after create, delete), which
  // must not ask to discard what was just saved or deliberately removed.
  const bypass = useRef(false);
  const leave = useCallback(
    (to: string, options?: { replace?: boolean; state?: unknown }) => {
      bypass.current = true;
      void Promise.resolve(navigate(to, options)).finally(() => {
        bypass.current = false;
      });
    },
    [navigate],
  );
  const displayName = draft.name.trim() || newName;
  const navigationDialog = useNavigationWarning({
    dirty: changed && !readOnly,
    title: t("widgets.editor.discard.title"),
    body: t("widgets.editor.discard.body", { name: displayName }),
    cancel: t("widgets.editor.discard.keepEditing"),
    shouldBlock: () => !bypass.current,
  });

  const updateConfiguration = useCallback(
    (update: SetStateAction<WidgetConfiguration>) =>
      setDraft((current) => ({
        ...current,
        configuration:
          typeof update === "function" ? update(current.configuration) : update,
      })),
    [],
  );
  const updateField = useCallback(
    (key: string, value: unknown) =>
      updateConfiguration((current) => ({ ...current, [key]: value })),
    [updateConfiguration],
  );
  const updateDetails = useCallback(
    (details: { name: string; description: string }) =>
      setDraft((current) => ({ ...current, ...details })),
    [],
  );

  const save = useMutation({
    mutationFn: (sent: WidgetDraft) => {
      const input = widgetSaveInput(definition, sent);
      return asset
        ? api.updateWidget(asset.id, input, csrf)
        : api.createWidget(
            { ...input, ...(destination ? { folderId: destination } : {}) },
            csrf,
          );
    },
    onError: (error) => {
      if (
        isNew &&
        error instanceof ApiError &&
        (error.code === "widget_folder_required" ||
          error.code === "content_folder_not_found")
      ) {
        // A grant can change while the editor is open. Preserve the draft
        // and refresh the available destinations rather than retrying blindly.
        void access.refetch();
        void folders.refetch();
      }
    },
    onSuccess: (saved, sent) => {
      queryClient.setQueryData(contentKeys.asset(saved.id), saved);
      void queryClient.invalidateQueries({ queryKey: contentKeys.assets });
      // The Server's normalized Widget is the new baseline. Edits made
      // while the request was in flight stay in the draft as changes.
      const next = initialDraft(definition, authoring, saved, newName);
      setBaseline(next);
      setDraft((current) => (sameDraft(current, sent) ? next : current));
      setRevealed(false);
      toast.add({
        title: isNew
          ? t("widgets.editor.toast.created")
          : t("widgets.editor.toast.saved"),
        type: "success",
      });
      // The thumbnail follows the save and never decides it.
      if (authoring.kind === "component")
        enqueueWidgetSnapshot({
          asset: saved,
          renderFrame: recommendedFrameOf(definition) ?? undefined,
          onFailed: () =>
            toast.add({
              title: t("widgets.editor.toast.thumbnailFailed"),
              description: t("widgets.editor.toast.thumbnailFailedHint"),
              type: "warning",
            }),
        });
      if (isNew) {
        // Keep editing the Widget that now exists. A trip that started
        // elsewhere keeps its return path and reports the new Widget on
        // the way back (see closeTarget).
        const query = new URLSearchParams();
        if (returnTo) {
          query.set("returnTo", returnTo);
          query.set("created", "1");
        }
        const newer = sameDraft(draft, sent) ? undefined : draft;
        leave(
          `/widgets/${saved.id}${query.size ? `?${query.toString()}` : ""}`,
          { replace: true, state: newer ? { carriedDraft: newer } : undefined },
        );
      }
    },
  });

  const canSave =
    !readOnly &&
    dirty &&
    destinationReady &&
    !save.isPending &&
    !(revealed && !validation.valid);

  const requestSave = useCallback(() => {
    if (readOnly || save.isPending || !dirty || !destinationReady) return;
    if (!validation.valid) {
      setRevealed(true);
      const request = firstProblemFocus(validation);
      if (request?.target === "details") setDetailsOpen(true);
      if (request) setFocusRequest({ ...request, nonce: Date.now() });
      return;
    }
    save.mutate(draft);
  }, [readOnly, save, dirty, validation, draft, destinationReady]);

  useSaveShortcut(requestSave, readOnly);

  const discard = useCallback(() => {
    setDraft(baseline);
    setDraftEpoch((current) => current + 1);
    setRevealed(false);
    save.reset();
  }, [baseline, save]);

  const id = asset?.id;
  const closeTarget = returnTo
    ? createdHere && id
      ? withParam(returnTo, "newWidget", id)
      : returnTo
    : "/widgets";
  // Close is ordinary navigation: the navigation warning confirms it when
  // there are unsaved changes, exactly like any other departure.
  const close = useCallback(() => {
    void navigate(closeTarget);
  }, [navigate, closeTarget]);

  const saveState: WidgetSaveState = save.isPending
    ? "saving"
    : save.isError && dirty
      ? "error"
      : dirty
        ? "unsaved"
        : "saved";

  return {
    definition,
    authoring,
    asset,
    isNew,
    readOnly,
    baseline,
    draft,
    draftEpoch,
    displayName,
    changed,
    dirty,
    validation,
    revealed,
    focusRequest,
    detailsOpen,
    setDetailsOpen,
    saveState,
    saveError: save.error ? apiErrorMessage(save.error) : null,
    canSave,
    destination: needsDestination
      ? {
          restricted,
          folders: destinationFolders,
          selected: destination,
          choose: setChosenFolder,
          loading: destinationLoading,
          error: destinationError,
          retry: () => {
            void access.refetch();
            if (restricted) void folders.refetch();
          },
        }
      : null,
    returnTo,
    closeTarget,
    updateConfiguration,
    updateField,
    updateDetails,
    save: requestSave,
    discard,
    close,
    leave,
    navigationDialog,
  };
}

export type WidgetEditorSession = ReturnType<typeof useWidgetEditorSession>;
