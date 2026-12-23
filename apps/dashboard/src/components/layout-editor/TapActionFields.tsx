import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { FilePlus2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import type {
  Asset,
  LayoutDocument,
  LayoutPlacement,
  LayoutWidgetAction,
} from "../../api/types";
import { useAuth } from "../../auth/AuthProvider";
import { contentQueries } from "../../data/content";
import { layoutKeys } from "../../data/layouts";
import { apiErrorMessage } from "../../i18n";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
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
import { detailsPageDocument } from "./detailsPage";
import { loadRecordFields } from "./sourceRecords";
import { LayoutTarget, PlaylistTarget } from "./TargetPicker";
import {
  defaultTapLabel,
  eventSourceOf,
  TAP_LABEL_LIMIT,
  tapActionLabelKeys,
  tapActionOwner,
  tapAreaIsSmall,
  tapKindOf,
  widgetInteractionOf,
  type TapAction,
  type TapKind,
} from "./tapActions";
import { fitName } from "./touchMenuTemplate";

const actionKinds = [
  "open_layout",
  "open_playlist",
  "back",
  "home",
] as const satisfies readonly TapKind[];

type ActionContext = {
  document: LayoutDocument;
  layoutId: string;
  layoutName: string;
  /** Saves this draft, then opens another editor. */
  open: (path: string) => void;
};

/**
 * Chooses an action and its target. The draft saves by itself and the Server
 * refuses an action without a target, so only a complete action is reported.
 */
function ActionFields({
  label,
  hint,
  itemName,
  kind: saved,
  value,
  offersWidget = false,
  recordDataSourceId,
  onChange,
  onUseWidget,
  document,
  layoutId,
  layoutName,
  open,
}: ActionContext & {
  label: string;
  hint?: string;
  /** Names a Layout that the author creates here. */
  itemName: string;
  kind: TapKind;
  value?: LayoutWidgetAction;
  offersWidget?: boolean;
  /** The source of the item that a visitor selects. */
  recordDataSourceId?: string;
  onChange: (action?: LayoutWidgetAction) => void;
  onUseWidget?: () => void;
}) {
  const { t } = useTranslation("layouts");
  const fieldId = useId();
  const csrf = useAuth().status?.csrfToken ?? "";
  const queryClient = useQueryClient();
  // An "open" choice that has no target yet.
  const [pendingKind, setPendingKind] = useState<TapKind>();
  const kind = pendingKind ?? saved;

  const choose = (next: TapKind) => {
    if (next === saved) setPendingKind(undefined);
    else if (
      next === "none" ||
      next === "widget" ||
      next === "back" ||
      next === "home"
    ) {
      setPendingKind(undefined);
      if (next === "widget") onUseWidget?.();
      else onChange(next === "none" ? undefined : { action: next });
    } else setPendingKind(next);
  };
  const setTarget = (action: LayoutWidgetAction) => {
    setPendingKind(undefined);
    onChange(action);
  };

  const createPage = useMutation({
    mutationFn: async (action: "open_layout" | "open_record") => {
      const { canvas } = document;
      const details = action === "open_record" ? recordDataSourceId : undefined;
      // First, so a source that cannot be read leaves no empty Layout.
      const fields = details ? await loadRecordFields(details) : [];
      const created = await api.createLayout(
        {
          name: fitName(
            t(details ? "tap.detailsPageName" : "tap.newPageName", {
              layout: layoutName,
              name: itemName,
            }),
          ),
          description: "",
          orientation: canvas.orientation,
          canvasWidth: canvas.width,
          canvasHeight: canvas.height,
        },
        csrf,
      );
      const page = await api.saveLayoutDraft(
        created.id,
        created.draftRevision,
        details
          ? detailsPageDocument(created.draft, canvas, details, fields)
          : { ...created.draft, canvas },
        csrf,
      );
      return { action, page };
    },
    onSuccess: ({ action, page }) => {
      setTarget({ action, layoutId: page.id });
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

  const options = [
    "none" as const,
    ...(offersWidget ? (["widget"] as const) : []),
    ...(recordDataSourceId ? (["open_record"] as const) : []),
    ...actionKinds,
  ].map((option) => ({ value: option, label: t(tapActionLabelKeys[option]) }));
  return (
    <>
      <Field>
        <FieldLabel htmlFor={fieldId}>{label}</FieldLabel>
        <Select
          value={kind}
          items={options}
          onValueChange={(next) => choose(next ?? kind)}
        >
          <SelectTrigger id={fieldId} aria-label={label}>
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
        {hint && <FieldDescription>{hint}</FieldDescription>}
      </Field>
      {(kind === "open_layout" || kind === "open_record") && (
        <>
          <LayoutTarget
            label={kind === "open_record" ? t("tap.detailsPage") : undefined}
            currentLayoutId={layoutId}
            recordDataSourceId={
              kind === "open_record" ? recordDataSourceId : undefined
            }
            value={kind === saved ? value?.layoutId : undefined}
            onChange={(id) => setTarget({ action: kind, layoutId: id })}
            open={open}
          />
          {kind !== saved && (
            <Button
              type="button"
              variant="secondary"
              disabled={createPage.isPending}
              onClick={() => createPage.mutate(kind)}
            >
              <FilePlus2 size={16} aria-hidden="true" />
              {t(
                kind === "open_record"
                  ? "tap.createDetailsPage"
                  : "tap.createPage",
              )}
            </Button>
          )}
        </>
      )}
      {kind === "open_playlist" && (
        <PlaylistTarget
          value={kind === saved ? value?.playlistId : undefined}
          onChange={(id) =>
            setTarget({ action: "open_playlist", playlistId: id })
          }
          open={open}
        />
      )}
    </>
  );
}

/** What a tap on the selected item does, or how visitors use its Widget. */
export function TapActionFields({
  item,
  content,
  webContent,
  update,
  ...context
}: ActionContext & {
  item: LayoutPlacement;
  /** The library item of the selected Widget. */
  content?: Asset;
  /** The item shows a web page, which can receive the tap itself. */
  webContent: boolean;
  update: (
    placementId: string,
    change: (placement: LayoutPlacement) => void,
  ) => void;
}) {
  const { t } = useTranslation("layouts");
  const labelId = useId();
  const definitions = useQuery({
    ...contentQueries.definitions(),
    enabled: Boolean(content?.widget),
  });
  // A label that is empty while the author types a new one.
  const [emptyLabel, setEmptyLabel] = useState(false);

  const { document } = context;
  const found = tapActionOwner(document, item);
  if (found === "separate")
    return (
      <p className="text-sm text-muted-foreground">{t("tap.groupSeparate")}</p>
    );
  if (!found) return null;
  const owner = found;
  const interaction =
    owner === item ? widgetInteractionOf(definitions.data, content) : undefined;
  const control = owner.widgetInput ?? owner.interaction;
  const newLabel =
    control?.label || defaultTapLabel(owner, item.name) || t("tap.title");
  const setAction = (action?: LayoutWidgetAction) => {
    setEmptyLabel(false);
    if (!action && !control) return;
    update(owner.id, (placement) => {
      delete placement.widgetInput;
      delete placement.interaction;
      if (action)
        placement.interaction = {
          label: newLabel,
          on: { activate: action as TapAction },
        };
    });
  };
  const setEvent = (name: string, action?: LayoutWidgetAction) =>
    update(owner.id, ({ widgetInput }) => {
      if (!widgetInput) return;
      const on = { ...widgetInput.on };
      if (action) on[name] = action;
      else delete on[name];
      widgetInput.on = on;
    });
  return (
    <>
      <ActionFields
        {...context}
        label={t("tap.action")}
        hint={
          owner.widgetInput && interaction
            ? interaction.input.includes("text")
              ? t("tap.widgetSearch")
              : interaction.input.includes("scroll")
                ? t("tap.widgetScroll")
                : undefined
            : undefined
        }
        itemName={newLabel}
        kind={tapKindOf(owner)}
        value={owner.interaction?.on.activate}
        offersWidget={Boolean(interaction ?? owner.widgetInput)}
        onChange={setAction}
        onUseWidget={() =>
          update(owner.id, (placement) => {
            delete placement.interaction;
            placement.widgetInput ??= { label: newLabel };
          })
        }
      />
      {owner.widgetInput &&
        interaction?.events?.map((event) => {
          const action = owner.widgetInput?.on?.[event.name];
          return (
            <ActionFields
              {...context}
              key={event.name}
              // Tilecast's own Widgets send this event. The label of another
              // one comes from its manifest.
              label={
                event.name === "select" ? t("tap.whenSelected") : event.label
              }
              itemName={newLabel}
              kind={action?.action ?? "none"}
              value={action}
              recordDataSourceId={eventSourceOf(content, event)}
              onChange={(next) => setEvent(event.name, next)}
            />
          );
        })}
      {control && (
        <Field>
          <FieldLabel htmlFor={labelId}>{t("tap.label")}</FieldLabel>
          <Input
            id={labelId}
            maxLength={TAP_LABEL_LIMIT}
            value={emptyLabel ? "" : control.label}
            onChange={(event) => {
              const label = event.target.value;
              setEmptyLabel(!label.trim());
              if (label.trim())
                update(owner.id, (placement) => {
                  const target = placement.widgetInput ?? placement.interaction;
                  if (target) target.label = label;
                });
            }}
            onBlur={() => setEmptyLabel(false)}
          />
          <FieldDescription>{t("tap.labelHint")}</FieldDescription>
        </Field>
      )}
      {owner.interaction && webContent && (
        <Alert>
          <AlertDescription>{t("tap.webContent")}</AlertDescription>
        </Alert>
      )}
      {control && tapAreaIsSmall(document, owner.id) && (
        <Alert>
          <AlertDescription>{t("tap.small")}</AlertDescription>
        </Alert>
      )}
    </>
  );
}
