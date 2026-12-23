import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { FilePlus2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  Asset,
  LayoutDocument,
  LayoutPlacement,
  LayoutWidgetAction,
} from "../../api/types";
import { contentQueries } from "../../data/content";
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
import { LayoutTarget, PlaylistTarget } from "./TargetPicker";
import {
  defaultTapLabel,
  eventSourceOf,
  isSameChoice,
  TAP_LABEL_LIMIT,
  tapActionLabelKeys,
  tapActionOwner,
  tapAreaIsSmall,
  tapChoiceOf,
  widgetInteractionOf,
  type TapAction,
  type TapChoice,
  type TapKind,
  type WidgetInteraction,
} from "./tapActions";
import { useCreatePage, type PageAction } from "./useCreatePage";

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
type UpdatePlacement = (
  placementId: string,
  change: (placement: LayoutPlacement) => void,
) => void;
/**
 * With `replaces`, the action applies only while that choice is still there.
 * The author can leave this item and choose another action before a new Layout
 * is ready, and that choice stays.
 */
type ChangeAction = (action?: LayoutWidgetAction, replaces?: TapChoice) => void;

/**
 * Chooses an action and its target. The draft saves by itself and the Server
 * refuses an action without a target, so only a complete action is reported.
 */
function ActionFields({
  label,
  hint,
  itemName,
  choice,
  offersWidget = false,
  recordDataSourceId,
  onChange,
  onUseWidget,
  ...context
}: ActionContext & {
  label: string;
  hint?: string;
  /** Names a Layout that the author creates here. */
  itemName: string;
  choice: TapChoice;
  offersWidget?: boolean;
  /** The source of the item that a visitor selects. */
  recordDataSourceId?: string;
  onChange: ChangeAction;
  onUseWidget?: () => void;
}) {
  const { t } = useTranslation("layouts");
  const fieldId = useId();
  // An "open" choice that has no target yet.
  const [pendingKind, setPendingKind] = useState<TapKind>();
  const { kind: saved, action: value } = choice;
  const kind = pendingKind ?? saved;
  const setTarget: ChangeAction = (action, replaces) => {
    setPendingKind(undefined);
    onChange(action, replaces);
  };
  const createPage = useCreatePage({
    document: context.document,
    layoutName: context.layoutName,
    itemName,
    recordDataSourceId,
    onCreated: (action, layoutId, replaces) =>
      setTarget({ action, layoutId }, replaces),
  });

  const choose = (next: TapKind) => {
    const needsTarget = next.startsWith("open_") && next !== saved;
    setPendingKind(needsTarget ? next : undefined);
    if (needsTarget || next === saved) return;
    if (next === "widget") onUseWidget?.();
    else
      onChange(
        next === "back" || next === "home" ? { action: next } : undefined,
      );
  };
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
          disabled={createPage.isPending}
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
        <PageTarget
          action={kind}
          layoutId={context.layoutId}
          recordDataSourceId={recordDataSourceId}
          value={kind === saved ? value?.layoutId : undefined}
          creating={createPage.isPending}
          onChange={(id) => setTarget({ action: kind, layoutId: id })}
          onCreate={
            kind === saved
              ? undefined
              : () => createPage.mutate({ action: kind, replaces: choice })
          }
          open={context.open}
        />
      )}
      {kind === "open_playlist" && (
        <PlaylistTarget
          value={kind === saved ? value?.playlistId : undefined}
          onChange={(id) =>
            setTarget({ action: "open_playlist", playlistId: id })
          }
          open={context.open}
        />
      )}
    </>
  );
}

/** The Layout or the details page that an action opens, or a new one. */
function PageTarget({
  action,
  layoutId,
  recordDataSourceId,
  value,
  creating,
  onChange,
  onCreate,
  open,
}: {
  action: PageAction;
  layoutId: string;
  recordDataSourceId?: string;
  value?: string;
  creating: boolean;
  onChange: (id: string) => void;
  /** Absent when the action has a target. */
  onCreate?: () => void;
  open: (path: string) => void;
}) {
  const { t } = useTranslation("layouts");
  const details = action === "open_record";
  return (
    <>
      <LayoutTarget
        label={details ? t("tap.detailsPage") : undefined}
        disabled={creating}
        currentLayoutId={layoutId}
        recordDataSourceId={details ? recordDataSourceId : undefined}
        value={value}
        onChange={onChange}
        open={open}
      />
      {onCreate && (
        <Button
          type="button"
          variant="secondary"
          disabled={creating}
          onClick={onCreate}
        >
          <FilePlus2 size={16} aria-hidden="true" />
          {t(details ? "tap.createDetailsPage" : "tap.createPage")}
        </Button>
      )}
    </>
  );
}

const widgetHintKey = (interaction: WidgetInteraction) =>
  interaction.input.includes("text")
    ? ("tap.widgetSearch" as const)
    : interaction.input.includes("scroll")
      ? ("tap.widgetScroll" as const)
      : undefined;

/** What a tap on the selected item does, or how visitors use its Widget. */
export function TapActionFields({
  item,
  contentOf,
  webContent,
  update,
  ...context
}: ActionContext & {
  item: LayoutPlacement;
  /** The library item of a Widget. A group stores the action in a member. */
  contentOf: (widgetId: string) => Asset | undefined;
  /** The item shows a web page, which can receive the tap itself. */
  webContent: boolean;
  update: UpdatePlacement;
}) {
  const { t } = useTranslation("layouts");
  const found = tapActionOwner(context.document, item);
  if (found === "separate")
    return (
      <p className="text-sm text-muted-foreground">{t("tap.groupSeparate")}</p>
    );
  if (!found) return null;
  const control = found.widgetInput ?? found.interaction;
  return (
    <>
      <OwnerFields
        {...context}
        owner={found}
        content={found.widgetId ? contentOf(found.widgetId) : undefined}
        newLabel={
          control?.label || defaultTapLabel(found, item.name) || t("tap.title")
        }
        update={update}
      />
      {control && (
        <TapLabelField
          label={control.label}
          onChange={(label) =>
            update(found.id, (placement) => {
              const target = placement.widgetInput ?? placement.interaction;
              if (target) target.label = label;
            })
          }
        />
      )}
      {found.interaction && webContent && (
        <Alert>
          <AlertDescription>{t("tap.webContent")}</AlertDescription>
        </Alert>
      )}
      {control && tapAreaIsSmall(context.document, found.id) && (
        <Alert>
          <AlertDescription>{t("tap.small")}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

/** The action of a placement, and the events of its Widget. */
function OwnerFields({
  owner,
  content,
  newLabel,
  update,
  ...context
}: ActionContext & {
  owner: LayoutPlacement;
  content?: Asset;
  newLabel: string;
  update: UpdatePlacement;
}) {
  const { t } = useTranslation("layouts");
  const definitions = useQuery({
    ...contentQueries.definitions(),
    enabled: Boolean(content?.widget),
  });
  const interaction = widgetInteractionOf(definitions.data, content);
  const hintKey =
    owner.widgetInput && interaction && widgetHintKey(interaction);

  const setAction: ChangeAction = (action, replaces) => {
    if (!action && !owner.widgetInput && !owner.interaction) return;
    update(owner.id, (placement) => {
      if (replaces && !isSameChoice(tapChoiceOf(placement), replaces)) return;
      const { label } = placement.widgetInput ?? placement.interaction ?? {};
      delete placement.widgetInput;
      delete placement.interaction;
      if (action)
        placement.interaction = {
          label: label ?? newLabel,
          on: { activate: action as TapAction },
        };
    });
  };
  const setEvent = (
    name: string,
    action?: LayoutWidgetAction,
    replaces?: TapChoice,
  ) =>
    update(owner.id, ({ widgetInput }) => {
      if (!widgetInput) return;
      const on = { ...widgetInput.on };
      if (replaces && !isSameChoice(eventChoice(on[name]), replaces)) return;
      if (action) on[name] = action;
      else delete on[name];
      widgetInput.on = on;
    });
  return (
    <>
      <ActionFields
        {...context}
        label={t("tap.action")}
        hint={hintKey && t(hintKey)}
        itemName={newLabel}
        choice={tapChoiceOf(owner)}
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
        interaction?.events?.map((event) => (
          <ActionFields
            {...context}
            key={event.name}
            // Tilecast's own Widgets send this event. The label of another
            // one comes from its manifest.
            label={
              event.name === "select" ? t("tap.whenSelected") : event.label
            }
            itemName={newLabel}
            choice={eventChoice(owner.widgetInput?.on?.[event.name])}
            recordDataSourceId={eventSourceOf(content, event)}
            onChange={(next, replaces) => setEvent(event.name, next, replaces)}
          />
        ))}
    </>
  );
}

const eventChoice = (action?: LayoutWidgetAction): TapChoice => ({
  kind: action?.action ?? "none",
  action,
});

/** The label of an action. The draft never receives an empty one. */
function TapLabelField({
  label,
  onChange,
}: {
  label: string;
  onChange: (label: string) => void;
}) {
  const { t } = useTranslation("layouts");
  const id = useId();
  // The label is empty while the author types a new one.
  const [empty, setEmpty] = useState(false);
  return (
    <Field>
      <FieldLabel htmlFor={id}>{t("tap.label")}</FieldLabel>
      <Input
        id={id}
        maxLength={TAP_LABEL_LIMIT}
        value={empty ? "" : label}
        onChange={(event) => {
          const next = event.target.value;
          setEmpty(!next.trim());
          if (next.trim()) onChange(next);
        }}
        onBlur={() => setEmpty(false)}
      />
      <FieldDescription>{t("tap.labelHint")}</FieldDescription>
    </Field>
  );
}
