import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FilePlus2, SquarePen } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import type { LayoutDocument, LayoutPlacement } from "../../api/types";
import { useAuth } from "../../auth/AuthProvider";
import { layoutKeys, layoutQueries } from "../../data/layouts";
import { playlistQueries } from "../../data/playlists";
import { apiErrorMessage } from "../../i18n";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "../ui/combobox";
import { Field, FieldDescription, FieldLabel } from "../ui/field";
import { Input } from "../ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { toast } from "../ui/toast";
import {
  defaultTapLabel,
  TAP_LABEL_LIMIT,
  tapActionOf,
  tapActionOwner,
  tapAreaIsSmall,
  type TapAction,
} from "./tapActions";

type TapKind = "none" | TapAction["action"];
type Target = { id: string; name: string; published: boolean };

const kinds = [
  { value: "none", labelKey: "tap.none" },
  { value: "open_layout", labelKey: "tap.openLayout" },
  { value: "open_playlist", labelKey: "tap.openPlaylist" },
  { value: "back", labelKey: "tap.back" },
  { value: "home", labelKey: "tap.home" },
] as const;

/**
 * What a tap on the selected item does. The draft saves by itself and the
 * Server refuses an action without a target or a label, so only a complete
 * action reaches the draft.
 */
export function TapActionFields({
  item,
  document,
  layoutId,
  layoutName,
  webContent,
  update,
  open,
}: {
  item: LayoutPlacement;
  document: LayoutDocument;
  layoutId: string;
  layoutName: string;
  /** The item shows a web page, which can receive the tap itself. */
  webContent: boolean;
  update: (
    placementId: string,
    change: (placement: LayoutPlacement) => void,
  ) => void;
  /** Saves this draft, then opens another editor. */
  open: (path: string) => void;
}) {
  const { t } = useTranslation("layouts");
  const fieldId = useId();
  const auth = useAuth();
  const csrf = auth.status?.csrfToken ?? "";
  const queryClient = useQueryClient();
  // An "open" choice that has no target yet.
  const [pendingKind, setPendingKind] = useState<TapKind>();
  // A label that is empty while the author types a new one.
  const [emptyLabel, setEmptyLabel] = useState(false);

  const found = tapActionOwner(document, item);
  const owner = found === "separate" ? undefined : found;
  const action = tapActionOf(owner);
  const kind: TapKind = pendingKind ?? action?.action ?? "none";

  const setAction = (next: TapAction) => {
    if (!owner) return;
    setPendingKind(undefined);
    update(owner.id, (placement) => {
      placement.interaction = {
        label:
          placement.interaction?.label ??
          (defaultTapLabel(placement, item.name) || t("tap.title")),
        on: { activate: next },
      };
    });
  };
  const chooseKind = (next: TapKind) => {
    if (!owner) return;
    setEmptyLabel(false);
    if (next === "none") {
      setPendingKind(undefined);
      if (owner.interaction)
        update(owner.id, (placement) => delete placement.interaction);
    } else if (next === "back" || next === "home") setAction({ action: next });
    else setPendingKind(next === action?.action ? undefined : next);
  };

  const createPage = useMutation({
    mutationFn: async (name: string) => {
      const { canvas } = document;
      const created = await api.createLayout(
        {
          name,
          description: "",
          orientation: canvas.orientation,
          canvasWidth: canvas.width,
          canvasHeight: canvas.height,
        },
        csrf,
      );
      return api.saveLayoutDraft(
        created.id,
        created.draftRevision,
        { ...created.draft, canvas },
        csrf,
      );
    },
    onSuccess: (page) => {
      setAction({ action: "open_layout", layoutId: page.id });
      toast.add({
        title: t("tap.pageCreated", { name: page.name }),
        type: "success",
      });
    },
    onError: (error) =>
      toast.add({
        title: t("tap.pageCreateFailed"),
        description: apiErrorMessage(error),
        type: "error",
      }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: layoutKeys.all }),
  });

  if (found === "separate")
    return (
      <p className="text-sm text-muted-foreground">{t("tap.groupSeparate")}</p>
    );
  if (!owner) return null;
  const options = kinds.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
  const kindId = `${fieldId}-kind`;
  const labelId = `${fieldId}-label`;
  return (
    <>
      <Field>
        <FieldLabel htmlFor={kindId}>{t("tap.action")}</FieldLabel>
        <Select
          value={kind}
          items={options}
          onValueChange={(next) => chooseKind(next ?? kind)}
        >
          <SelectTrigger id={kindId} aria-label={t("tap.action")}>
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
        {(kind === "back" || kind === "home") && (
          <FieldDescription>{t("tap.returnHint")}</FieldDescription>
        )}
      </Field>
      {kind === "open_layout" && (
        <>
          <LayoutTarget
            currentLayoutId={layoutId}
            value={
              action?.action === "open_layout" ? action.layoutId : undefined
            }
            onChange={(id) =>
              setAction({ action: "open_layout", layoutId: id })
            }
            open={open}
          />
          <Button
            type="button"
            variant="secondary"
            disabled={createPage.isPending}
            onClick={() =>
              createPage.mutate(
                t("tap.newPageName", {
                  layout: layoutName,
                  name:
                    owner.interaction?.label ??
                    defaultTapLabel(owner, item.name),
                }).slice(0, TAP_LABEL_LIMIT),
              )
            }
          >
            <FilePlus2 size={16} aria-hidden="true" />
            {t("tap.createPage")}
          </Button>
        </>
      )}
      {kind === "open_playlist" && (
        <PlaylistTarget
          value={
            action?.action === "open_playlist" ? action.playlistId : undefined
          }
          onChange={(id) =>
            setAction({ action: "open_playlist", playlistId: id })
          }
          open={open}
        />
      )}
      {owner.interaction && !pendingKind && (
        <Field>
          <FieldLabel htmlFor={labelId}>{t("tap.label")}</FieldLabel>
          <Input
            id={labelId}
            maxLength={TAP_LABEL_LIMIT}
            value={emptyLabel ? "" : owner.interaction.label}
            onChange={(event) => {
              const label = event.target.value;
              setEmptyLabel(!label.trim());
              if (label.trim())
                update(owner.id, (placement) => {
                  if (placement.interaction)
                    placement.interaction.label = label;
                });
            }}
            onBlur={() => setEmptyLabel(false)}
          />
          <FieldDescription>{t("tap.labelHint")}</FieldDescription>
        </Field>
      )}
      {action && webContent && (
        <Alert>
          <AlertDescription>{t("tap.webContent")}</AlertDescription>
        </Alert>
      )}
      {action && tapAreaIsSmall(document, owner.id) && (
        <Alert>
          <AlertDescription>{t("tap.small")}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

function LayoutTarget({
  currentLayoutId,
  value,
  onChange,
  open,
}: {
  currentLayoutId: string;
  value?: string;
  onChange: (id: string) => void;
  open: (path: string) => void;
}) {
  const { t } = useTranslation("layouts");
  const query = useQuery(layoutQueries.list());
  return (
    <TargetPicker
      label={t("tap.layout")}
      value={value}
      targets={query.data?.items
        // An action that opens the page it is on does nothing.
        .filter((layout) => layout.id !== currentLayoutId)
        .map((layout) => ({
          id: layout.id,
          name: layout.name,
          published: Boolean(layout.publishedRevision),
        }))}
      failed={query.isError}
      retry={() => void query.refetch()}
      onChange={onChange}
      onEdit={(id) => open(`/layouts/${id}`)}
    />
  );
}

function PlaylistTarget({
  value,
  onChange,
  open,
}: {
  value?: string;
  onChange: (id: string) => void;
  open: (path: string) => void;
}) {
  const { t } = useTranslation("layouts");
  const query = useQuery(playlistQueries.list());
  return (
    <TargetPicker
      label={t("tap.playlist")}
      value={value}
      targets={query.data?.items.map((playlist) => ({
        id: playlist.id,
        name: playlist.name,
        published: Boolean(playlist.publishedRevision),
      }))}
      failed={query.isError}
      retry={() => void query.refetch()}
      onChange={onChange}
      onEdit={(id) => open(`/playlists/${id}`)}
    />
  );
}

function TargetPicker({
  label,
  value,
  targets,
  failed,
  retry,
  onChange,
  onEdit,
}: {
  label: string;
  value?: string;
  targets?: Target[];
  failed: boolean;
  retry: () => void;
  onChange: (id: string) => void;
  onEdit: (id: string) => void;
}) {
  const { t } = useTranslation(["layouts", "common"]);
  const id = useId();
  const selected = targets?.find((target) => target.id === value) ?? null;
  const missing = Boolean(value && targets && !selected);
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Combobox
        items={targets ?? []}
        value={selected}
        isItemEqualToValue={(a: Target, b: Target) => a.id === b.id}
        itemToStringLabel={(target: Target) => target.name}
        onValueChange={(next: Target | null) => {
          if (next) onChange(next.id);
        }}
      >
        <ComboboxTrigger
          render={
            <Button
              id={id}
              type="button"
              variant="outline"
              className="w-full justify-between gap-2 font-normal"
              aria-label={selected ? `${label}: ${selected.name}` : label}
            />
          }
        >
          <span className="truncate">{selected?.name ?? t("tap.choose")}</span>
        </ComboboxTrigger>
        <ComboboxContent>
          <ComboboxInput
            showTrigger={false}
            placeholder={t("tap.search")}
            aria-label={t("tap.search")}
          />
          {failed ? (
            <div className="grid gap-2 p-3">
              <p role="alert" className="text-sm text-destructive">
                {t("tap.loadFailed")}
              </p>
              <Button type="button" variant="outline" size="sm" onClick={retry}>
                {t("common:actions.retry")}
              </Button>
            </div>
          ) : !targets ? (
            <p
              role="status"
              className="py-4 text-center text-sm text-muted-foreground"
            >
              {t("tap.loading")}
            </p>
          ) : (
            <>
              <ComboboxEmpty>{t("tap.empty")}</ComboboxEmpty>
              <ComboboxList>
                {(target: Target) => (
                  <ComboboxItem key={target.id} value={target}>
                    <span className="grid min-w-0 flex-1 gap-0.5 text-start">
                      <span className="truncate">{target.name}</span>
                      {!target.published && (
                        <span className="truncate text-xs text-muted-foreground">
                          {t("tap.notPublished")}
                        </span>
                      )}
                    </span>
                  </ComboboxItem>
                )}
              </ComboboxList>
            </>
          )}
        </ComboboxContent>
      </Combobox>
      {missing && (
        <p role="status" className="text-sm text-destructive">
          {t("tap.targetMissing")}
        </p>
      )}
      {selected && !selected.published && (
        <FieldDescription>{t("tap.targetUnpublished")}</FieldDescription>
      )}
      {selected && (
        <Button
          type="button"
          variant="secondary"
          onClick={() => onEdit(selected.id)}
        >
          <SquarePen size={16} aria-hidden="true" />
          {t("tap.editTarget")}
        </Button>
      )}
    </Field>
  );
}
