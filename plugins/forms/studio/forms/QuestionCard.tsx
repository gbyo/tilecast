import {
  useEffect,
  useId,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import {
  ChevronDown,
  Copy,
  GripVertical,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import {
  ActionMenuButton,
  useDesktopLayout,
  usePluginTranslation,
  type StudioActionGroup,
} from "@tilecast/studio";
import { Button } from "@tilecast/studio/ui/button";
import { Card, CardContent, CardFooter } from "@tilecast/studio/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tilecast/studio/ui/collapsible";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@tilecast/studio/ui/drawer";
import { Field, FieldError, FieldLabel } from "@tilecast/studio/ui/field";
import { Input } from "@tilecast/studio/ui/input";
import { Switch } from "@tilecast/studio/ui/switch";
import { Textarea } from "@tilecast/studio/ui/textarea";
import en from "../locales/en.json";
import { FormRenderer } from "./FormRenderer";
import { controlMeta, controlsWithOutputType } from "./formSchema";
import { OptionsEditor } from "./OptionsEditor";
import { QuestionSettings } from "./QuestionSettings";
import { QuestionTypeIcon, QuestionTypePicker } from "./QuestionTypePicker";
import {
  toField,
  withControl,
  type DropEdge,
  type Question,
} from "./questionModel";

const DRAG_TYPE = "application/x-tilecast-form-question";

export type QuestionCommand =
  "up" | "down" | "top" | "bottom" | "duplicate" | "delete";

const KEY_COMMANDS: Record<string, QuestionCommand | undefined> = {
  ArrowUp: "up",
  ArrowDown: "down",
  Home: "top",
  End: "bottom",
};

export type QuestionCardProps = {
  question: Question;
  position: { first: boolean; last: boolean };
  active: boolean;
  problem?: string;
  /** The output type a published question keeps, so screens keep working. */
  lockedType?: string;
  keyLocked: boolean;
  /** Stored option values that saved views filter by. */
  viewValues?: Set<string>;
  dragging: boolean;
  dropEdge: DropEdge | null;
  onOpen: () => void;
  onClose: () => void;
  onChange: (next: Question) => void;
  onRename: (label: string) => void;
  onCommand: (command: QuestionCommand) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: (edge: DropEdge) => void;
};

export function QuestionCard(props: QuestionCardProps) {
  const { question, position, active, dragging, dropEdge } = props;
  const { t } = usePluginTranslation("forms", en);
  const card = useRef<HTMLDivElement>(null);
  const field = toField(question, t);
  // A text block's label is never shown, so its own text names it.
  const name =
    question.control === "help_text"
      ? question.description || field.label
      : field.label;

  const actions: StudioActionGroup[] = [
    {
      actions: [
        {
          id: "move",
          label: t("builder.actions.move"),
          icon: "move",
          items: [
            {
              id: "up",
              label: t("builder.actions.moveUp"),
              icon: "move-up",
              shortcut: "Alt+↑",
              disabled: position.first,
              onSelect: () => props.onCommand("up"),
            },
            {
              id: "down",
              label: t("builder.actions.moveDown"),
              icon: "move-down",
              shortcut: "Alt+↓",
              disabled: position.last,
              onSelect: () => props.onCommand("down"),
            },
            {
              id: "top",
              label: t("builder.actions.moveTop"),
              icon: "move-top",
              shortcut: "Alt+Home",
              disabled: position.first,
              onSelect: () => props.onCommand("top"),
            },
            {
              id: "bottom",
              label: t("builder.actions.moveBottom"),
              icon: "move-bottom",
              shortcut: "Alt+End",
              disabled: position.last,
              onSelect: () => props.onCommand("bottom"),
            },
          ],
        },
        {
          id: "duplicate",
          label: t("builder.actions.duplicate"),
          icon: "duplicate",
          onSelect: () => props.onCommand("duplicate"),
        },
      ],
    },
    {
      actions: [
        {
          id: "delete",
          label: t("builder.actions.deleteQuestion"),
          icon: "delete",
          role: "destructive",
          onSelect: () => props.onCommand("delete"),
        },
      ],
    },
  ];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Menus and pickers render elsewhere but report their keys here.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (event.key === "Escape" && active) {
      event.preventDefault();
      props.onClose();
      return;
    }
    const command = event.altKey ? KEY_COMMANDS[event.key] : undefined;
    if (!command || event.target instanceof HTMLTextAreaElement) return;
    event.preventDefault();
    props.onCommand(command);
  };

  return (
    <Card
      ref={card}
      size="sm"
      data-question={question.uid}
      data-active={active || undefined}
      className={`relative overflow-visible has-[[data-slot=question-open]:focus-visible]:ring-[3px] has-[[data-slot=question-open]:focus-visible]:ring-ring/50 data-active:ring-2 data-active:ring-primary ${active ? "" : "hover:ring-foreground/25"} ${props.problem ? "ring-destructive" : ""} ${dragging ? "opacity-50" : ""} ${dropEdge === "before" ? "before:pointer-events-none before:absolute before:inset-x-0 before:-top-2 before:h-0.5 before:rounded-full before:bg-primary" : ""} ${dropEdge === "after" ? "after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-2 after:h-0.5 after:rounded-full after:bg-primary" : ""}`}
      onKeyDown={onKeyDown}
      onDragOver={(event) => {
        if (!dragging) props.onDragOver(dropEdgeFor(event));
      }}
    >
      <CardContent className="flex items-start gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="relative z-10 -ms-1.5 shrink-0 cursor-grab text-muted-foreground active:cursor-grabbing max-sm:hidden"
          draggable
          aria-label={t("builder.row.reorder", { name })}
          title={t("builder.row.reorderHint")}
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData(DRAG_TYPE, question.uid);
            if (card.current) {
              event.dataTransfer.setDragImage(card.current, 16, 16);
            }
            props.onDragStart();
          }}
          onDragEnd={props.onDragEnd}
        >
          <GripVertical aria-hidden="true" />
        </Button>
        {active ? (
          <QuestionEditor {...props} name={name} />
        ) : (
          <div className="min-w-0 flex-1 py-1">
            {/* The button covers the card, so a click anywhere opens it. */}
            <button
              type="button"
              data-slot="question-open"
              className="absolute inset-0 rounded-xl outline-none"
              aria-expanded={false}
              aria-label={t(
                question.required
                  ? "builder.row.editRequired"
                  : "builder.row.edit",
                { name, type: t(controlMeta(question.control).labelKey) },
              )}
              onClick={props.onOpen}
            />
            <div inert>
              <FormRenderer schema={{ fields: [field] }} readOnly />
            </div>
            {props.problem && (
              <FieldError className="mt-2">{props.problem}</FieldError>
            )}
          </div>
        )}
        <ActionMenuButton
          triggerClassName="relative z-10 shrink-0"
          label={t("builder.row.actionsFor", { name })}
          actions={actions}
          variant="ghost"
          size="icon-sm"
        />
      </CardContent>
      {active && <QuestionFooter {...props} name={name} />}
    </Card>
  );
}

function dropEdgeFor(event: DragEvent<HTMLElement>): DropEdge {
  const bounds = event.currentTarget.getBoundingClientRect();
  return event.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
}

function QuestionEditor({
  question,
  problem,
  lockedType,
  viewValues,
  onChange,
  onRename,
}: QuestionCardProps & { name: string }) {
  const { t } = usePluginTranslation("forms", en);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  // Opening a card, or adding a question, starts with its text.
  useEffect(() => {
    root.current
      ?.querySelector<HTMLElement>("[data-question-text]")
      ?.focus({ preventScroll: false });
  }, []);
  const controls = lockedType ? controlsWithOutputType(lockedType) : undefined;
  const isText = question.control === "help_text";

  return (
    <div ref={root} className="grid min-w-0 flex-1 gap-3">
      <div className="flex flex-wrap items-start gap-2">
        {isText ? (
          <Textarea
            data-question-text
            className="min-w-48 flex-1"
            aria-label={t("builder.question.text")}
            placeholder={t("builder.question.textPlaceholder")}
            value={question.description ?? ""}
            onChange={(event) =>
              onChange({ ...question, description: event.target.value })
            }
          />
        ) : (
          <Input
            data-question-text
            className="min-w-48 flex-1 font-medium"
            aria-label={t(
              question.control === "section"
                ? "builder.question.heading"
                : "builder.question.label",
            )}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-problem` : undefined}
            placeholder={t("builder.question.untitled")}
            value={question.label}
            onChange={(event) => onRename(event.target.value)}
          />
        )}
        <QuestionTypePicker
          controls={controls}
          value={question.control}
          onPick={(control) => onChange(withControl(question, control))}
          trigger={
            <Button
              type="button"
              variant="outline"
              disabled={controls?.length === 1}
              aria-label={t("builder.question.type", {
                type: t(controlMeta(question.control).labelKey),
              })}
            />
          }
        >
          <QuestionTypeIcon control={question.control} />
          {t(controlMeta(question.control).labelKey)}
          <ChevronDown data-icon="inline-end" aria-hidden="true" />
        </QuestionTypePicker>
      </div>
      {question.options && (
        <OptionsEditor
          question={question}
          viewValues={viewValues}
          onChange={onChange}
        />
      )}
      {problem && <FieldError id={`${id}-problem`}>{problem}</FieldError>}
    </div>
  );
}

function QuestionFooter({
  question,
  name,
  problem,
  keyLocked,
  onChange,
  onCommand,
}: QuestionCardProps & { name: string }) {
  const { t } = usePluginTranslation("forms", en);
  const desktop = useDesktopLayout();
  const id = useId();
  const [open, setOpen] = useState(false);
  const presentation = controlMeta(question.control).presentation;
  const settings = (
    <QuestionSettings
      question={question}
      keyLocked={keyLocked}
      onChange={onChange}
    />
  );
  const settingsButton = <Button type="button" variant="ghost" size="sm" />;
  const settingsLabel = (
    <>
      <SlidersHorizontal data-icon="inline-start" aria-hidden="true" />
      {t("builder.question.moreSettings")}
    </>
  );

  return (
    <Collapsible open={open && desktop} onOpenChange={setOpen} className="grid">
      <CardFooter className="flex-wrap justify-between gap-2">
        {presentation ? (
          <span />
        ) : (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Field orientation="horizontal" className="w-auto">
              <Switch
                id={`${id}-required`}
                checked={Boolean(question.required)}
                onCheckedChange={(required) =>
                  onChange({ ...question, required })
                }
              />
              <FieldLabel htmlFor={`${id}-required`} className="font-normal">
                {t("fieldEditor.required")}
              </FieldLabel>
            </Field>
            {desktop ? (
              <CollapsibleTrigger render={settingsButton}>
                {settingsLabel}
              </CollapsibleTrigger>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-haspopup="dialog"
                onClick={() => setOpen(true)}
              >
                {settingsLabel}
              </Button>
            )}
          </div>
        )}
        {/* On a phone these only fit on a second row. The menu has both. */}
        <div
          className={presentation ? "flex gap-1" : "flex gap-1 max-sm:hidden"}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("builder.row.duplicate", { name })}
            onClick={() => onCommand("duplicate")}
          >
            <Copy aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("builder.row.delete", { name })}
            onClick={() => onCommand("delete")}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </div>
      </CardFooter>
      {desktop && !presentation && (
        <CollapsibleContent className="border-t p-4">
          {settings}
        </CollapsibleContent>
      )}
      {!desktop && !presentation && (
        <Drawer open={open} onOpenChange={setOpen}>
          <DrawerContent className="max-h-[calc(100dvh-2rem)]">
            <DrawerHeader>
              <DrawerTitle>{t("builder.question.moreSettings")}</DrawerTitle>
              <DrawerDescription>{name}</DrawerDescription>
            </DrawerHeader>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-4">
              {settings}
              {problem && <FieldError className="mt-4">{problem}</FieldError>}
            </div>
          </DrawerContent>
        </Drawer>
      )}
    </Collapsible>
  );
}
