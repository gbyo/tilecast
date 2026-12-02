import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import {
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/studio/StudioCollapsible";
import { Item, ItemContent, ItemGroup, ItemTitle } from "../components/ui/item";
import { Badge } from "../components/ui/badge";

export type UsedByItem = {
  id: string;
  name: string;
  hint?: string;
};

export type UsedByGroup = {
  label: string;
  items: UsedByItem[];
  to?: (id: string) => string;
};

function UsedByLink({
  item,
  to,
  onNavigate,
}: {
  item: UsedByItem;
  to?: (id: string) => string;
  onNavigate?: (path: string) => void;
}) {
  const body = (
    <>
      {item.name}
      {item.hint && (
        <Badge variant="outline" className="ml-2">
          {item.hint}
        </Badge>
      )}
    </>
  );
  if (!to) return <span className="text-sm">{body}</span>;
  return (
    <Link
      to={to(item.id)}
      onClick={
        onNavigate
          ? (event) => {
              event.preventDefault();
              onNavigate(to(item.id));
            }
          : undefined
      }
      className="text-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      {body}
    </Link>
  );
}

function UsedByRows({
  group,
  onNavigate,
}: {
  group: UsedByGroup;
  onNavigate?: (path: string) => void;
}) {
  return (
    <ItemGroup className="gap-1">
      {group.items.map((item, index) => (
        <Item key={`${item.id}-${index}`} size="sm" variant="outline">
          <ItemContent>
            <ItemTitle>
              <UsedByLink item={item} to={group.to} onNavigate={onNavigate} />
            </ItemTitle>
          </ItemContent>
        </Item>
      ))}
    </ItemGroup>
  );
}

export function UsedByPanel({
  emptyMessage = "",
  groups,
  compact = false,
  onNavigate,
}: {
  emptyMessage?: string;
  groups: UsedByGroup[];
  compact?: boolean;
  onNavigate?: (path: string) => void;
}) {
  const visible = groups.filter((group) => group.items.length > 0);
  const total = visible.reduce((sum, group) => sum + group.items.length, 0);
  if (total === 0)
    return <p className="text-sm text-muted-foreground">{emptyMessage}</p>;
  if (!compact) {
    return (
      <div className="grid gap-3">
        {visible.map((group) => (
          <div key={group.label} className="grid gap-1">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {group.label}
            </p>
            <UsedByRows group={group} onNavigate={onNavigate} />
          </div>
        ))}
      </div>
    );
  }
  return (
    <CompactUsedByPanel
      groups={visible}
      total={total}
      onNavigate={onNavigate}
    />
  );
}

function CompactUsedByPanel({
  groups,
  total,
  onNavigate,
}: {
  groups: UsedByGroup[];
  total: number;
  onNavigate?: (path: string) => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="grid gap-2">
      <CollapsibleTrigger className="flex cursor-pointer items-center justify-between gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="text-sm font-medium">
          {t("widgets.usedBy.title")}{" "}
          <Badge variant="secondary">
            {t("widgets.usedBy.places", { count: total })}
          </Badge>
        </span>
        <CollapsibleChevron size={16} className="text-muted-foreground" />
      </CollapsibleTrigger>
      <CollapsibleContent className="grid gap-3">
        {groups.map((group) => (
          <CompactUsedByGroup
            key={group.label}
            group={group}
            onNavigate={onNavigate}
          />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

function CompactUsedByGroup({
  group,
  onNavigate,
}: {
  group: UsedByGroup;
  onNavigate?: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="grid gap-1">
      <CollapsibleTrigger className="flex cursor-pointer items-center justify-between gap-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="font-medium">{group.label}</span>
        <span className="flex items-center gap-1 text-muted-foreground">
          <Badge variant="secondary">{group.items.length}</Badge>
          <CollapsibleChevron size={14} />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <UsedByRows group={group} onNavigate={onNavigate} />
      </CollapsibleContent>
    </Collapsible>
  );
}
