import { Fragment, type ReactElement, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "../ui/button";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "../ui/drawer";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "../ui/context-menu";
import {
  useAnyCoarsePointer,
  useFineHoverPointer,
} from "../../hooks/use-media-query";
import { usePhoneLayout } from "../../hooks/use-phone-layout";
import { ActionIcon } from "./actionIcons";

/**
 * Define semantic commands once; each surface presents the applicable set.
 */
export type StudioAction = {
  /** Stable within one menu. Never derived from the label. */
  id: string;
  /** Already localized. */
  label: string;
  /** Semantic icon token. Unknown tokens show no icon. */
  icon?: string;
  disabled?: boolean;
  /** Omit a redundant command from one surface. Permissions belong upstream. */
  surface?: "dropdown" | "context";
  /** Hint for an existing keyboard binding; shown only in the dropdown. */
  shortcut?: string;
  role?: "default" | "destructive";
  onSelect: () => void;
};

/** Children are commands, so the type permits exactly one submenu level. */
export type StudioSubmenu = Pick<
  StudioAction,
  "id" | "label" | "icon" | "disabled" | "surface"
> & {
  items: StudioAction[];
};

export type StudioMenuEntry = StudioAction | StudioSubmenu;
export type StudioActionGroup = { actions: StudioMenuEntry[] };
type MenuSurface = "dropdown" | "context";

/** Filter before rendering separators or deciding whether a trigger is active. */
export function actionsForSurface(
  groups: StudioActionGroup[],
  surface: MenuSurface,
): StudioActionGroup[] {
  const applies = (entry: StudioMenuEntry): boolean =>
    (!entry.surface || entry.surface === surface) &&
    (surface !== "context" || !entry.disabled);
  return groups
    .map(({ actions }) => {
      const visible: StudioMenuEntry[] = [];
      for (const entry of actions) {
        if (!applies(entry)) continue;
        if ("items" in entry) {
          const items = entry.items.filter(applies);
          if (items.length > 0) visible.push({ ...entry, items });
        } else {
          visible.push(entry);
        }
      }
      return { actions: visible };
    })
    .filter(({ actions }) => actions.length > 0);
}

/** Base UI owns activation, submenu navigation, dismissal and focus return. */
function ActionGroups({
  groups,
  surface,
}: {
  groups: StudioActionGroup[];
  surface: MenuSurface;
}) {
  const Item = surface === "context" ? ContextMenuItem : DropdownMenuItem;
  const Separator =
    surface === "context" ? ContextMenuSeparator : DropdownMenuSeparator;
  const Sub = surface === "context" ? ContextMenuSub : DropdownMenuSub;
  const SubTrigger =
    surface === "context" ? ContextMenuSubTrigger : DropdownMenuSubTrigger;
  const SubContent =
    surface === "context" ? ContextMenuSubContent : DropdownMenuSubContent;
  const label = (entry: StudioMenuEntry) => (
    <>
      {entry.icon && <ActionIcon token={entry.icon} />}
      <span className="min-w-0 flex-1 whitespace-normal wrap-anywhere">
        {entry.label}
      </span>
    </>
  );
  const command = (action: StudioAction) => (
    <Item
      key={action.id}
      variant={action.role === "destructive" ? "destructive" : "default"}
      disabled={action.disabled}
      onClick={() => action.onSelect()}
    >
      {label(action)}
      {surface === "dropdown" && action.shortcut && (
        <DropdownMenuShortcut className="shrink-0 whitespace-nowrap">
          {action.shortcut}
        </DropdownMenuShortcut>
      )}
    </Item>
  );
  return (
    <>
      {groups.map((group, index) => (
        <Fragment key={group.actions.map((entry) => entry.id).join(":")}>
          {index > 0 && <Separator />}
          {group.actions.map((entry) =>
            "items" in entry ? (
              <Sub key={entry.id}>
                <SubTrigger disabled={entry.disabled}>
                  {label(entry)}
                </SubTrigger>
                <SubContent
                  aria-label={entry.label}
                  className="w-max min-w-[min(9rem,var(--available-width))] max-w-[min(20rem,var(--available-width))]"
                >
                  {entry.items.map(command)}
                </SubContent>
              </Sub>
            ) : (
              command(entry)
            ),
          )}
        </Fragment>
      ))}
    </>
  );
}

function TouchActionGroups({ groups }: { groups: StudioActionGroup[] }) {
  const label = (entry: StudioMenuEntry) => (
    <>
      {entry.icon && <ActionIcon token={entry.icon} />}
      <span className="min-w-0 flex-1 whitespace-normal wrap-anywhere">
        {entry.label}
      </span>
    </>
  );
  const actionButton = (
    action: StudioAction,
    disabled = action.disabled ?? false,
  ) => (
    <DrawerClose
      key={action.id}
      render={
        <Button
          type="button"
          variant={action.role === "destructive" ? "destructive" : "ghost"}
          className="h-auto min-h-11 w-full min-w-0 justify-start py-2 text-start whitespace-normal"
          disabled={disabled}
        />
      }
      onClick={() => action.onSelect()}
    >
      {label(action)}
    </DrawerClose>
  );

  return (
    <div className="grid min-h-0 min-w-0 gap-2 overflow-y-auto overscroll-contain px-4 pb-4">
      {groups.map((group, index) => (
        <section
          key={group.actions.map((entry) => entry.id).join(":")}
          className={
            index === 0
              ? "grid min-w-0 gap-1"
              : "grid min-w-0 gap-1 border-t pt-2"
          }
        >
          {group.actions.map((entry) =>
            "items" in entry ? (
              <div key={entry.id} className="grid min-w-0 gap-1">
                <p className="flex min-h-8 items-center gap-2 px-2.5 text-xs font-medium text-muted-foreground">
                  {label(entry)}
                </p>
                {entry.items.map((action) =>
                  actionButton(
                    action,
                    Boolean(entry.disabled || action.disabled),
                  ),
                )}
              </div>
            ) : (
              actionButton(entry)
            ),
          )}
        </section>
      ))}
    </div>
  );
}

/**
 * A button with a Studio action menu: a three-dot icon by default, or a
 * labeled button when `children` is given. Renders nothing without actions.
 */
export function ActionMenuButton({
  label,
  actions,
  align = "end",
  variant = "outline",
  size,
  disabled,
  triggerClassName,
  triggerIcon,
  children,
}: {
  /**
   * Names the menu and the touch drawer, for example "Actions for Lobby
   * Screen". It is also the trigger's accessible name when the trigger has
   * no visible text.
   */
  label: string;
  actions: StudioActionGroup[];
  align?: "start" | "center" | "end";
  variant?: "default" | "outline" | "ghost";
  /** `icon` by default; `default` by default when `children` is given. */
  size?: "icon" | "icon-sm" | "default" | "sm";
  disabled?: boolean;
  /** Extra classes for the trigger button, for example positioning. */
  triggerClassName?: string;
  /** The icon-only trigger glyph. A horizontal ellipsis by default. */
  triggerIcon?: ReactNode;
  /** Visible trigger content. The visible text is the accessible name. */
  children?: ReactNode;
}) {
  const visible = actionsForSurface(actions, "dropdown");
  const coarse = useAnyCoarsePointer();
  const canHover = useFineHoverPointer();
  const phone = usePhoneLayout();
  // Keep phone and touch-only workflows large; an iPad with a trackpad
  // can use the anchored menu without giving up its coarse-pointer targets.
  const showDrawer = coarse && (phone || !canHover);

  if (visible.length === 0) return null;

  const labeled = children !== undefined;
  const trigger = (
    <Button
      variant={variant}
      size={size ?? (labeled ? "default" : "icon")}
      disabled={disabled}
      className={triggerClassName}
    />
  );
  const triggerLabel = labeled ? undefined : label;
  const triggerContent = labeled
    ? children
    : (triggerIcon ?? <MoreHorizontal aria-hidden="true" />);

  if (showDrawer) {
    return (
      <Drawer showSwipeHandle>
        <DrawerTrigger render={trigger} aria-label={triggerLabel}>
          {triggerContent}
        </DrawerTrigger>
        <DrawerContent aria-label={label}>
          <DrawerHeader>
            <DrawerTitle className="wrap-anywhere">{label}</DrawerTitle>
          </DrawerHeader>
          <TouchActionGroups groups={visible} />
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={trigger} aria-label={triggerLabel}>
        {triggerContent}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        aria-label={label}
        className="w-max min-w-[min(12rem,var(--available-width))] max-w-[min(20rem,var(--available-width))]"
      >
        <ActionGroups groups={visible} surface="dropdown" />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A pointer context menu for a whole row or card. It is enabled when any
 * precise hovering input is available, including Apple Pencil or an attached
 * trackpad, while the visible action button remains the touch path. Keep the trigger
 * mounted so entering batch selection does not discard focus or observers.
 */
export function ActionContextMenu({
  label,
  title,
  actions,
  children,
  className,
  render,
}: {
  /** Accessibility label, for example "Actions for Lobby Screen". */
  label: string;
  /** Visible resource name shown at the top of the context menu. */
  title?: string;
  actions: StudioActionGroup[];
  children: ReactNode;
  className?: string;
  /** Replaces the trigger element, as the underlying primitive allows. */
  render?: ReactElement;
}) {
  const visible = actionsForSurface(actions, "context");
  const count = visible.length;
  const canHover = useFineHoverPointer();
  return (
    <ContextMenu disabled={count === 0 || !canHover}>
      <ContextMenuTrigger
        suppressModifiedClick={count > 0 && canHover}
        className={
          className ?? (count === 0 && !render ? "contents" : undefined)
        }
        render={render}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56" aria-label={label}>
        <ContextMenuGroup>
          {title ? (
            <>
              <ContextMenuLabel className="line-clamp-2 wrap-anywhere">
                {title}
              </ContextMenuLabel>
              <ContextMenuSeparator />
            </>
          ) : null}
          <ActionGroups groups={visible} surface="context" />
        </ContextMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
  );
}
