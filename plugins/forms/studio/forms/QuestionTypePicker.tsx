import { useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  AlignLeft,
  Calendar,
  CalendarClock,
  CircleDot,
  Hash,
  Heading,
  Image,
  Info,
  Link2,
  ListChecks,
  SquareCheck,
  Type,
  type LucideIcon,
} from "lucide-react";
import { usePluginTranslation } from "@tilecast/studio";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@tilecast/studio/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@tilecast/studio/ui/popover";
import en from "../locales/en.json";
import type { FormFieldControl } from "../types";
import { CONTROLS, controlMeta } from "./formSchema";

const ICONS: Record<FormFieldControl, LucideIcon> = {
  short_text: Type,
  long_text: AlignLeft,
  number: Hash,
  integer: Hash,
  boolean: SquareCheck,
  select: CircleDot,
  multi_select: ListChecks,
  date: Calendar,
  datetime: CalendarClock,
  url: Link2,
  image: Image,
  section: Heading,
  help_text: Info,
};

export function QuestionTypeIcon({ control }: { control: FormFieldControl }) {
  const Icon = ICONS[control];
  return <Icon aria-hidden="true" />;
}

/** A searchable list of question types, opened from `trigger`. */
export function QuestionTypePicker({
  trigger,
  children,
  controls = CONTROLS.map((meta) => meta.control),
  value,
  returnFocus = true,
  onPick,
}: {
  trigger: ReactElement;
  children: ReactNode;
  controls?: FormFieldControl[];
  value?: FormFieldControl;
  /** False when picking a type moves focus somewhere else. */
  returnFocus?: boolean;
  onPick: (control: FormFieldControl) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const [open, setOpen] = useState(false);
  const picked = useRef(false);
  const metas = controls.map(controlMeta);
  const groups = [
    {
      id: "questions",
      heading: t("builder.types.questions"),
      items: metas.filter((meta) => !meta.presentation),
    },
    {
      id: "layout",
      heading: t("builder.types.layout"),
      items: metas.filter((meta) => meta.presentation),
    },
  ].filter((group) => group.items.length > 0);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) picked.current = false;
        setOpen(next);
      }}
    >
      <PopoverTrigger render={trigger}>{children}</PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-88 p-0"
        aria-label={t("builder.types.title")}
        finalFocus={() => returnFocus || !picked.current}
      >
        <Command label={t("builder.types.search")}>
          <CommandInput placeholder={t("builder.types.search")} />
          <CommandList className="max-h-96">
            <CommandEmpty>{t("builder.types.none")}</CommandEmpty>
            {groups.map((group) => (
              <CommandGroup
                key={group.id}
                heading={group.heading}
                className="**:[[cmdk-group-items]]:grid **:[[cmdk-group-items]]:grid-cols-2"
              >
                {group.items.map((meta) => (
                  <CommandItem
                    key={meta.control}
                    value={meta.control}
                    keywords={[t(meta.labelKey), t(meta.descriptionKey)]}
                    data-checked={meta.control === value}
                    onSelect={() => {
                      picked.current = true;
                      setOpen(false);
                      if (meta.control !== value) onPick(meta.control);
                    }}
                  >
                    <QuestionTypeIcon control={meta.control} />
                    <span className="min-w-0 wrap-anywhere">
                      {t(meta.labelKey)}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
