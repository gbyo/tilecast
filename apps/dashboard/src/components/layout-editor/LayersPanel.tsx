import {
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  BoxSelect,
  Eye,
  EyeOff,
  GripVertical,
  Group,
  Lock,
  LockOpen,
  Pointer,
  Type,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LayoutPlacement } from "../../api/types";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "../ui/context-menu";
import { Item, ItemActions, ItemGroup } from "../ui/item";
import { isTapControl } from "./tapActions";

const DRAG_TYPE = "application/x-tilecast-layout-layer";
type Side = "above" | "below";

/** The placements, front to back. Rows can be dragged into another order. */
export function LayersPanel({
  placements,
  selection,
  onSelect,
  onToggle,
  onReorder,
  onStep,
  onContextMenu,
  onMenuOpenChange,
  menu,
}: {
  placements: LayoutPlacement[];
  selection: ReadonlySet<string>;
  onSelect: (selection: Set<string>) => void;
  onToggle: (id: string, flag: "visible" | "locked") => void;
  onReorder: (
    moving: ReadonlySet<string>,
    targetId: string,
    side: Side,
  ) => void;
  /** Moves one layer a single step, for the keyboard. */
  onStep: (id: string, direction: "forward" | "backward") => void;
  onContextMenu: (
    event: MouseEvent<HTMLElement>,
    item: LayoutPlacement,
  ) => void;
  onMenuOpenChange: (id: string, open: boolean) => void;
  menu: (item: LayoutPlacement) => ReactNode;
}) {
  const { t } = useTranslation("layouts");
  const list = useRef<HTMLDivElement>(null);
  const [dragged, setDragged] = useState<ReadonlySet<string>>();
  const [drop, setDrop] = useState<{ id: string; side: Side }>();
  const endDrag = () => {
    setDragged(undefined);
    setDrop(undefined);
  };
  const sideOf = (event: DragEvent<HTMLElement>): Side => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return event.clientY < bounds.top + bounds.height / 2 ? "above" : "below";
  };
  const stepWithKeyboard = (event: KeyboardEvent, id: string) => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown"))
      return;
    event.preventDefault();
    event.stopPropagation();
    onStep(id, event.key === "ArrowUp" ? "forward" : "backward");
    // The row moves in the list, which can drop its focus.
    window.requestAnimationFrame(() =>
      list.current
        ?.querySelector<HTMLElement>(`[data-layer-select="${id}"]`)
        ?.focus(),
    );
  };
  return (
    <ItemGroup
      ref={list}
      role="list"
      data-density-surface="collection"
      className="gap-0.5 p-2"
      aria-label={t("editor.sectionLayers")}
    >
      {[...placements]
        .sort((a, b) => b.layer - a.layer)
        .map((item) => (
          <ContextMenu
            key={item.id}
            onOpenChange={(open) => onMenuOpenChange(item.id, open)}
          >
            <ContextMenuTrigger
              render={
                <Item
                  role="listitem"
                  size="xs"
                  variant={selection.has(item.id) ? "muted" : "default"}
                  data-layer-row={item.id}
                  className={cn(
                    "relative flex-nowrap gap-1 py-1 pr-1 pl-1 hover:bg-muted/50 data-[variant=muted]:border-border",
                    dragged?.has(item.id) && "opacity-50",
                    drop?.id === item.id &&
                      "after:pointer-events-none after:absolute after:inset-x-1 after:h-0.5 after:rounded-full after:bg-primary",
                    drop?.id === item.id &&
                      (drop.side === "above"
                        ? "after:-top-px"
                        : "after:-bottom-px"),
                  )}
                  onContextMenu={(event) => onContextMenu(event, item)}
                  onDragOver={(event) => {
                    if (!dragged || dragged.has(item.id)) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setDrop({ id: item.id, side: sideOf(event) });
                  }}
                  onDrop={(event) => {
                    if (!dragged || dragged.has(item.id)) return;
                    event.preventDefault();
                    onReorder(dragged, item.id, sideOf(event));
                    endDrag();
                  }}
                />
              }
            >
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="cursor-grab text-muted-foreground active:cursor-grabbing"
                draggable
                aria-label={t("editor.layerReorder", { name: item.name })}
                title={t("editor.layerReorderHint")}
                onKeyDown={(event) => stepWithKeyboard(event, item.id)}
                onDragStart={(event) => {
                  event.stopPropagation();
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData(DRAG_TYPE, item.id);
                  // A selected row takes the whole selection with it.
                  setDragged(
                    selection.has(item.id)
                      ? new Set(selection)
                      : new Set([item.id]),
                  );
                }}
                onDragEnd={endDrag}
              >
                <GripVertical aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-layer-select={item.id}
                className="min-w-0 flex-1 justify-start gap-2 px-1.5 font-normal"
                aria-pressed={selection.has(item.id)}
                onKeyDown={(event) => stepWithKeyboard(event, item.id)}
                onClick={(event) =>
                  onSelect(
                    new Set(
                      event.shiftKey ? [...selection, item.id] : [item.id],
                    ),
                  )
                }
              >
                {item.primitive?.kind === "text" ? (
                  <Type aria-hidden="true" />
                ) : item.primitive?.kind === "group" ? (
                  <Group aria-hidden="true" />
                ) : (
                  <BoxSelect aria-hidden="true" />
                )}
                <span className="truncate">{item.name}</span>
                {isTapControl(item) && (
                  <>
                    <Pointer
                      className="ms-auto text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="sr-only">{t("tap.layerBadge")}</span>
                  </>
                )}
              </Button>
              <ItemActions className="gap-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={
                    item.visible
                      ? t("editor.layerHide", { name: item.name })
                      : t("editor.layerShow", { name: item.name })
                  }
                  aria-pressed={item.visible}
                  title={
                    item.visible ? t("editor.menuHide") : t("editor.menuShow")
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggle(item.id, "visible");
                  }}
                >
                  {item.visible ? (
                    <Eye aria-hidden="true" />
                  ) : (
                    <EyeOff aria-hidden="true" />
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={
                    item.locked
                      ? t("editor.layerUnlock", { name: item.name })
                      : t("editor.layerLock", { name: item.name })
                  }
                  aria-pressed={item.locked}
                  title={
                    item.locked ? t("editor.menuUnlock") : t("editor.menuLock")
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggle(item.id, "locked");
                  }}
                >
                  {item.locked ? (
                    <Lock aria-hidden="true" />
                  ) : (
                    <LockOpen aria-hidden="true" />
                  )}
                </Button>
              </ItemActions>
            </ContextMenuTrigger>
            <ContextMenuContent
              aria-label={t("editor.layerActions", { name: item.name })}
            >
              {menu(item)}
            </ContextMenuContent>
          </ContextMenu>
        ))}
    </ItemGroup>
  );
}
