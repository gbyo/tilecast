import { useId, type KeyboardEvent } from "react";
import { Plus, TriangleAlert } from "lucide-react";
import {
  ActionMenuButton,
  usePluginTranslation,
  type StudioActionGroup,
} from "@tilecast/studio";
import { Badge } from "@tilecast/studio/ui/badge";
import { Button } from "@tilecast/studio/ui/button";
import { Card, CardContent } from "@tilecast/studio/ui/card";
import {
  Field,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@tilecast/studio/ui/field";
import { Input } from "@tilecast/studio/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tilecast/studio/ui/select";
import { Switch } from "@tilecast/studio/ui/switch";
import en from "../locales/en.json";
import type { FormCapability, FormView } from "../types";
import type { FormsT } from "./formSchema";
import {
  addButton,
  EXPIRED_KEY,
  STATUS_GROUPS,
  targetOptions,
  viewsShowing,
  whoOptions,
  type StatusGroup,
  type StepButton,
  type StepProblem,
  type StepStatus,
  type StepWarning,
} from "./workflowModel";

export type StatusCommand = "start" | "up" | "down" | "delete";

type StatusCardProps = {
  status: StepStatus;
  steps: StepStatus[];
  views: FormView[];
  active: boolean;
  first: boolean;
  last: boolean;
  /** Another status can take over as the one new responses start with. */
  canStart: boolean;
  /** The Server has nothing that needs the status. */
  removable: boolean;
  canAddButton: boolean;
  problems: StepProblem[];
  warnings: StepWarning[];
  onOpen: () => void;
  onClose: () => void;
  onChange: (patch: Partial<StepStatus>) => void;
  onGroup: (group: StatusGroup) => void;
  onCommand: (command: StatusCommand) => void;
};

const WHO_LABELS = {
  submit: "settings.steps.who.submit",
  review: "settings.steps.who.review",
  approve: "settings.steps.who.approve",
  manage: "settings.steps.who.manage",
  view_all: "settings.steps.who.viewAll",
  view_own: "settings.steps.who.viewOwn",
} as const satisfies Record<FormCapability, string>;

export function StatusCard(props: StatusCardProps) {
  const { status, active, warnings, problems } = props;
  const { t } = usePluginTranslation("forms", en);
  const name = status.label.trim() || t("settings.steps.newStatus");
  const keep = keepReason(props, t);

  const actions: StudioActionGroup[] = [
    {
      actions: [
        ...(status.group === "submitter" && !status.initial
          ? [
              {
                id: "start",
                label: t("settings.steps.startHere"),
                icon: "enable" as const,
                disabled: !props.canStart,
                onSelect: () => props.onCommand("start"),
              },
            ]
          : []),
        {
          id: "up",
          label: t("settings.steps.moveUp"),
          icon: "move-up",
          disabled: props.first,
          onSelect: () => props.onCommand("up"),
        },
        {
          id: "down",
          label: t("settings.steps.moveDown"),
          icon: "move-down",
          disabled: props.last,
          onSelect: () => props.onCommand("down"),
        },
      ],
    },
    {
      actions: [
        {
          id: "delete",
          label: t("settings.steps.delete"),
          icon: "delete",
          role: "destructive",
          disabled: Boolean(keep),
          onSelect: () => props.onCommand("delete"),
        },
      ],
    },
  ];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Menus and pickers render elsewhere but report their keys here.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (event.key !== "Escape" || !active) return;
    event.preventDefault();
    props.onClose();
  };

  return (
    <Card
      size="sm"
      data-status={status.uid}
      data-active={active || undefined}
      className={`relative overflow-visible has-[[data-slot=status-open]:focus-visible]:ring-[3px] has-[[data-slot=status-open]:focus-visible]:ring-ring/50 data-active:ring-2 data-active:ring-primary ${active ? "" : "hover:ring-foreground/25"} ${problems.length > 0 ? "ring-destructive" : ""}`}
      onKeyDown={onKeyDown}
    >
      <CardContent className="flex items-start gap-2">
        {active ? (
          <StatusEditor {...props} keep={keep} />
        ) : (
          <div className="grid min-w-0 flex-1 gap-1 py-1">
            {/* The button covers the card, so a click anywhere opens it. */}
            <button
              type="button"
              data-slot="status-open"
              className="absolute inset-0 rounded-xl outline-none"
              aria-expanded={false}
              aria-label={t("settings.steps.edit", { name })}
              onClick={props.onOpen}
            />
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium wrap-anywhere">{name}</span>
              <StatusBadges status={status} />
            </div>
            <ButtonSummary {...props} />
            <Notes problems={problems} warnings={warnings} />
          </div>
        )}
        <ActionMenuButton
          triggerClassName="relative z-10 shrink-0"
          label={t("settings.steps.actionsFor", { name })}
          actions={actions}
          variant="ghost"
          size="icon-sm"
        />
      </CardContent>
    </Card>
  );
}

function StatusBadges({ status }: { status: StepStatus }) {
  const { t } = usePluginTranslation("forms", en);
  return (
    <>
      {status.initial && (
        <Badge variant="outline">{t("settings.steps.startsHere")}</Badge>
      )}
      {status.records > 0 && (
        <Badge variant="secondary">
          {t("settings.steps.responses", { count: status.records })}
        </Badge>
      )}
    </>
  );
}

function ButtonSummary({ status, steps }: StatusCardProps) {
  const { t } = usePluginTranslation("forms", en);
  if (status.buttons.length === 0) {
    return status.key === EXPIRED_KEY ? (
      <p className="text-muted-foreground">{t("settings.steps.expiredHint")}</p>
    ) : null;
  }
  return (
    <ul className="flex list-none flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
      {status.buttons.map((button) => (
        <li key={button.uid} className="wrap-anywhere">
          {t("settings.steps.buttonGoes", {
            button: button.label,
            status: nameOf(steps, button.to, t),
          })}
        </li>
      ))}
    </ul>
  );
}

function Notes({
  problems,
  warnings,
}: Pick<StatusCardProps, "problems" | "warnings">) {
  const { t } = usePluginTranslation("forms", en);
  const kinds = [...new Set(problems.map(({ kind }) => kind))];
  return (
    <>
      {kinds.map((kind) => (
        <FieldError key={kind}>
          {t(`settings.steps.problems.${kind}`)}
        </FieldError>
      ))}
      {warnings.map((warning) => (
        <p
          key={warning}
          className="flex items-start gap-1.5 text-amber-700 dark:text-amber-400"
        >
          <TriangleAlert
            className="mt-0.5 size-3.5 shrink-0"
            aria-hidden="true"
          />
          {t(`settings.steps.warnings.${warning}`)}
        </p>
      ))}
    </>
  );
}

function StatusEditor({
  status,
  steps,
  views,
  canAddButton,
  problems,
  warnings,
  keep,
  onClose,
  onChange,
  onGroup,
}: StatusCardProps & { keep?: string }) {
  const { t } = usePluginTranslation("forms", en);
  const id = useId();
  const groupItems = STATUS_GROUPS.map((value) => ({
    value,
    label: t(`settings.steps.groups.${value}`),
  }));
  const setButtons = (buttons: StepButton[]) => onChange({ buttons });
  const add = () => {
    const added = addButton(steps, status.uid, (who) =>
      t(
        who === "submit"
          ? "settings.steps.newSubmit"
          : who === "approve"
            ? "settings.steps.newApprove"
            : "settings.steps.newButton",
      ),
    );
    if (added.button) setButtons([...status.buttons, added.button]);
  };
  // The main view takes the status, unless some view shows it already.
  const view =
    status.eligible && viewsShowing(views, status.key).length === 0
      ? views[0]
      : undefined;

  return (
    <div className="grid min-w-0 flex-1 gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>
            {t("settings.steps.name")}
          </FieldLabel>
          <Input
            id={`${id}-name`}
            data-status-name
            value={status.label}
            maxLength={80}
            aria-invalid={
              problems.some(({ kind }) => kind === "noName") || undefined
            }
            onChange={(event) => onChange({ label: event.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-group`}>
            {t("settings.steps.group")}
          </FieldLabel>
          <Select
            items={groupItems}
            value={status.group}
            onValueChange={(value) => value && onGroup(value)}
          >
            <SelectTrigger
              id={`${id}-group`}
              data-status-group
              className="w-full"
              // A new response always starts with its submitter.
              disabled={status.initial}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {groupItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
      <div className="flex flex-wrap gap-2 empty:hidden">
        <StatusBadges status={status} />
      </div>
      {status.key === EXPIRED_KEY && (
        <p className="text-muted-foreground">
          {t("settings.steps.expiredHint")}
        </p>
      )}
      {view && (
        <Field orientation="horizontal" className="w-auto">
          <Switch
            id={`${id}-view`}
            checked={status.addToView === view.id}
            onCheckedChange={(checked) =>
              onChange({ addToView: checked ? view.id : undefined })
            }
          />
          <FieldLabel htmlFor={`${id}-view`} className="font-normal">
            {t("settings.steps.showInView", { view: view.name })}
          </FieldLabel>
        </Field>
      )}
      <FieldSet className="gap-3">
        <FieldLegend variant="label">{t("settings.steps.buttons")}</FieldLegend>
        {status.buttons.length === 0 && (
          <p className="text-muted-foreground">
            {t("settings.steps.noButtons")}
          </p>
        )}
        {status.buttons.map((button, index) => (
          <ButtonRow
            key={button.uid}
            button={button}
            status={status}
            steps={steps}
            problems={problems}
            first={index === 0}
            last={index === status.buttons.length - 1}
            onChange={(patch) =>
              setButtons(
                status.buttons.map((other) =>
                  other === button ? { ...button, ...patch } : other,
                ),
              )
            }
            onRemove={() =>
              setButtons(status.buttons.filter((other) => other !== button))
            }
            onMove={(delta) => {
              const next = [...status.buttons];
              next.splice(index, 1);
              next.splice(index + delta, 0, button);
              setButtons(next);
            }}
          />
        ))}
        {canAddButton && targetOptions(steps, status).length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start justify-self-start"
            onClick={add}
          >
            <Plus data-icon="inline-start" aria-hidden="true" />
            {t("settings.steps.addButton")}
          </Button>
        )}
      </FieldSet>
      <Notes problems={problems} warnings={warnings} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-muted-foreground">{keep}</p>
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>
          {t("settings.steps.done")}
        </Button>
      </div>
    </div>
  );
}

function ButtonRow({
  button,
  status,
  steps,
  problems,
  first,
  last,
  onChange,
  onRemove,
  onMove,
}: {
  button: StepButton;
  status: StepStatus;
  steps: StepStatus[];
  problems: StepProblem[];
  first: boolean;
  last: boolean;
  onChange: (patch: Partial<StepButton>) => void;
  onRemove: () => void;
  onMove: (delta: -1 | 1) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const targets = targetOptions(steps, status, button).map(({ uid }) => ({
    value: uid,
    label: nameOf(steps, uid, t),
  }));
  const people = whoOptions(status, button).map((value) => ({
    value,
    label: t(WHO_LABELS[value]),
  }));
  const has = (kind: StepProblem["kind"]) =>
    problems.some(
      (problem) =>
        problem.kind === kind &&
        "button" in problem &&
        problem.button === button.uid,
    ) || undefined;
  const actions: StudioActionGroup[] = [
    {
      actions: [
        {
          id: "up",
          label: t("settings.steps.moveUp"),
          icon: "move-up",
          disabled: first,
          onSelect: () => onMove(-1),
        },
        {
          id: "down",
          label: t("settings.steps.moveDown"),
          icon: "move-down",
          disabled: last,
          onSelect: () => onMove(1),
        },
      ],
    },
    {
      actions: [
        {
          id: "remove",
          label: t("settings.steps.removeButton"),
          icon: "delete",
          role: "destructive",
          onSelect: onRemove,
        },
      ],
    },
  ];

  return (
    <div
      role="group"
      aria-label={button.label.trim() || t("settings.steps.newButton")}
      className="flex items-start gap-2 rounded-lg border p-2"
    >
      <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-3">
        <Input
          aria-label={t("settings.steps.buttonName")}
          aria-invalid={has("noButtonName")}
          value={button.label}
          maxLength={80}
          onChange={(event) => onChange({ label: event.target.value })}
        />
        <Select
          items={targets}
          value={button.to}
          onValueChange={(to) => to && onChange({ to })}
        >
          <SelectTrigger
            className="w-full"
            aria-label={t("settings.steps.buttonTo")}
            aria-invalid={has("sameTarget")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {targets.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {people.length === 1 ? (
          <p className="self-center px-1 text-muted-foreground">
            {people[0]!.label}
          </p>
        ) : (
          <Select
            items={people}
            value={button.who}
            onValueChange={(who) => who && onChange({ who })}
          >
            <SelectTrigger
              className="w-full"
              aria-label={t("settings.steps.buttonWho")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {people.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      <ActionMenuButton
        triggerClassName="shrink-0"
        label={t("settings.steps.actionsFor", {
          name: button.label.trim() || t("settings.steps.newButton"),
        })}
        actions={actions}
        variant="ghost"
        size="icon-sm"
      />
    </div>
  );
}

function nameOf(steps: StepStatus[], uid: string, t: FormsT): string {
  const label = steps.find((step) => step.uid === uid)?.label.trim();
  return label || t("settings.steps.newStatus");
}

/** Why the status cannot be deleted, or undefined when it can. */
function keepReason(
  { status, views, removable }: StatusCardProps,
  t: FormsT,
): string | undefined {
  if (status.initial) return t("settings.steps.keepInitial");
  if (status.records > 0) {
    return t("settings.steps.keepRecords", { count: status.records });
  }
  if (removable) return undefined;
  const using = viewsShowing(views, status.key);
  return t("settings.steps.keepView", {
    views: using.map(({ name }) => name).join(", "),
  });
}
