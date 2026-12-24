import {
  ArrowLeft,
  Bell,
  CircleAlert,
  ChevronDown,
  Ellipsis,
  FlaskConical,
  Search,
  TriangleAlert,
} from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import type {
  NotificationFeed,
  NotificationPriority,
} from "@/notifications/useNotifications";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import { Kbd } from "@/components/ui/kbd";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useEditorHeaderSlots } from "./EditorHeaderSlots";
import { cn } from "cn";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type StudioBreadcrumb = {
  label: string;
  to: string;
  /** The path only forwards to a child, so Back does not offer it. */
  redirects?: boolean;
};

const notificationGroups: {
  priority: NotificationPriority;
  labelKey:
    "header.groups.critical" | "header.groups.warning" | "header.groups.info";
}[] = [
  { priority: "critical", labelKey: "header.groups.critical" },
  { priority: "warning", labelKey: "header.groups.warning" },
  { priority: "info", labelKey: "header.groups.info" },
];

function shortcutLabel() {
  if (typeof navigator === "undefined") return "⌘ K";
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? "⌘ K" : "Ctrl K";
}

/**
 * The last breadcrumb: the current page. An editor that can rename its
 * resource makes the name a button.
 */
function CurrentBreadcrumb({
  label,
  only,
  onRename,
}: {
  label: string;
  only: boolean;
  onRename?: (() => void) | null;
}) {
  if (!onRename)
    return (
      <BreadcrumbPage className={cn("truncate", only && "font-semibold")}>
        {label}
      </BreadcrumbPage>
    );
  // BreadcrumbPage is an aria-disabled link, so a button inside it would read
  // as disabled and nest controls. The same visual wrapper carries no role,
  // and the button itself marks the current page.
  return (
    <span
      data-slot="breadcrumb-page"
      className={cn(
        "truncate font-normal text-foreground",
        only && "font-semibold",
      )}
    >
      <button
        type="button"
        aria-current="page"
        aria-haspopup="dialog"
        className="max-w-full truncate rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        onClick={onRename}
      >
        {label}
      </button>
    </span>
  );
}

export function SiteHeader({
  breadcrumbs,
  notifications,
  onSearch,
  editor = false,
  demoMode = false,
  navigationTrigger = true,
  nativeHost = false,
  accountMenu,
  sidebarMode,
  onSidebarModeChange,
}: {
  breadcrumbs: StudioBreadcrumb[];
  notifications: NotificationFeed;
  onSearch: () => void;
  /** An immersive editor: one compact header that also hosts its controls. */
  editor?: boolean;
  demoMode?: boolean;
  /** False when a native host provides navigation instead of the sidebar. */
  navigationTrigger?: boolean;
  /** True when Studio is embedded in Tilecast's native iOS/iPadOS shell. */
  nativeHost?: boolean;
  /** The account menu, when the sidebar that normally holds it is absent. */
  accountMenu?: ReactNode;
  sidebarMode?: "expanded" | "compact" | "hidden";
  onSidebarModeChange?: (mode: "expanded" | "compact" | "hidden") => void;
}) {
  const { t } = useTranslation(["navigation", "common"]);
  const slots = useEditorHeaderSlots();
  const { pathname } = useLocation();
  // Narrow headers have no room for the trail. They show the current page and
  // a Back link to its parent. An editor can supply its own Back control.
  const parent = breadcrumbs.at(-2);
  const showsParentLink =
    parent !== undefined && !parent.redirects && !(editor && slots?.hasBack);
  return (
    <header
      className={cn(
        "flex shrink-0 items-center border-b border-border",
        nativeHost
          ? editor
            ? "h-12 gap-1.5 px-2.5 max-[360px]:gap-1 max-[360px]:px-2"
            : "h-12 gap-1.5 px-2.5"
          : editor
            ? "h-13 gap-2 pr-2.5 pl-3 max-[360px]:gap-1 max-[360px]:pr-1.5 max-[360px]:pl-2"
            : "h-14 gap-3 px-4 md:px-6",
      )}
    >
      {navigationTrigger && (
        // A phone editor is immersive: Back leaves it, and the pages outside
        // it hold navigation, search, and notifications.
        <div
          className={cn(
            "flex shrink-0 items-center",
            editor && "max-sm:hidden",
          )}
        >
          <SidebarTrigger
            className="size-11 lg:size-8"
            aria-label={t("header.toggleNavigation")}
          />
          {sidebarMode && onSidebarModeChange && !editor && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="hidden w-7 xl:inline-flex"
                  />
                }
                aria-label={t("header.sidebarMode")}
              >
                <ChevronDown aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuRadioGroup
                  value={sidebarMode}
                  onValueChange={(value: unknown) => {
                    if (
                      value === "expanded" ||
                      value === "compact" ||
                      value === "hidden"
                    )
                      onSidebarModeChange(value);
                  }}
                >
                  <DropdownMenuRadioItem value="expanded">
                    {t("header.sidebarExpanded")}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="compact">
                    {t("header.sidebarCompact")}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="hidden">
                    {t("header.sidebarHidden")}
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
      {navigationTrigger && editor && (
        <Separator
          orientation="vertical"
          className="h-4 max-sm:hidden data-vertical:self-center"
        />
      )}
      {editor && <div ref={slots?.setBack} className="contents" />}
      {showsParentLink && (
        <Link
          to={parent.to}
          aria-label={t("header.backTo", { name: parent.label })}
          className={cn(
            buttonVariants({ variant: "ghost", size: "icon" }),
            "-me-2 size-11 text-muted-foreground",
            editor ? "sm:hidden" : "-ms-2 md:hidden",
          )}
        >
          <ArrowLeft className="rtl:rotate-180" aria-hidden="true" />
        </Link>
      )}
      {breadcrumbs.length > 0 ? (
        <Breadcrumb
          className={cn(
            "flex min-w-0 items-center gap-1",
            editor ? "max-sm:flex-1 sm:min-w-24" : "flex-1",
          )}
        >
          {editor && breadcrumbs.length > 1 && (
            <div className="shrink-0 max-sm:hidden xl:hidden">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button variant="ghost" size="icon-sm" />}
                  aria-label={t("common:a11y.more")}
                >
                  <Ellipsis aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {breadcrumbs.slice(0, -1).map((item) => (
                    <DropdownMenuItem
                      key={item.to}
                      render={<Link to={item.to} />}
                    >
                      {item.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
          <BreadcrumbList className="min-w-0 flex-nowrap overflow-hidden">
            {breadcrumbs.map((item, index) => (
              <Fragment key={`${item.to}:${item.label}`}>
                {/* Narrow headers show only the current page; the trail has
                    no room beside the sidebar trigger and search. */}
                {index > 0 && (
                  <BreadcrumbSeparator
                    className={editor ? "max-xl:hidden" : "max-md:hidden"}
                  />
                )}
                <BreadcrumbItem
                  className={cn(
                    "min-w-0",
                    index < breadcrumbs.length - 1 &&
                      (editor ? "max-xl:hidden" : "max-md:hidden"),
                  )}
                >
                  {index === breadcrumbs.length - 1 ? (
                    <CurrentBreadcrumb
                      label={(editor && slots?.title) || item.label}
                      only={breadcrumbs.length === 1}
                      onRename={editor ? slots?.rename : null}
                    />
                  ) : (
                    <BreadcrumbLink
                      className="truncate"
                      render={<Link to={item.to} />}
                    >
                      {item.label}
                    </BreadcrumbLink>
                  )}
                </BreadcrumbItem>
              </Fragment>
            ))}
          </BreadcrumbList>
        </Breadcrumb>
      ) : (
        <div className="min-w-0 flex-1" />
      )}
      {editor && demoMode && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Badge variant="outline" tabIndex={0} data-testid="demo-badge" />
            }
          >
            <FlaskConical
              className="hidden size-3.5 max-[420px]:block"
              aria-hidden="true"
            />
            <span className="max-[420px]:sr-only">
              {t("common:demo.badge")}
            </span>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">
            <span className="flex items-start gap-2">
              <FlaskConical
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              <span>
                <strong className="block">{t("common:demo.title")}</strong>
                {t("common:demo.description")}
              </span>
            </span>
          </TooltipContent>
        </Tooltip>
      )}
      {editor && <div ref={slots?.setLeft} className="contents" />}
      {editor && <div className="min-w-0 flex-1 max-sm:hidden" />}

      <Button
        type="button"
        variant={editor || nativeHost ? "ghost" : "outline"}
        className={cn(
          nativeHost
            ? "size-11 text-muted-foreground"
            : "size-11 text-muted-foreground lg:size-8",
          editor && "max-sm:hidden",
          !editor &&
            !nativeHost &&
            "max-lg:border-transparent max-lg:dark:border-transparent max-lg:bg-transparent max-lg:dark:bg-transparent lg:w-56 lg:justify-start lg:gap-2 lg:px-2.5",
        )}
        aria-haspopup="dialog"
        aria-label={editor ? t("header.search") : undefined}
        onClick={onSearch}
      >
        <Search aria-hidden="true" />
        <span
          className={cn(
            editor || nativeHost
              ? "sr-only"
              : "sr-only lg:not-sr-only lg:flex-1 lg:text-start",
          )}
        >
          {t("header.search")}
        </span>
        {/* i18n-ignore: keyboard shortcut glyphs, not language text */}
        {!editor && !nativeHost && (
          <Kbd className="hidden shrink-0 lg:inline-flex">
            {shortcutLabel()}
          </Kbd>
        )}
      </Button>

      <Popover key={pathname}>
        <PopoverTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              className={cn(
                "relative size-11",
                !nativeHost && "lg:size-8",
                editor && "max-sm:hidden",
              )}
              aria-label={
                notifications.count
                  ? t("header.notificationsWithCount", {
                      count: notifications.count,
                    })
                  : t("header.notifications")
              }
            />
          }
        >
          <Bell aria-hidden="true" />
          {notifications.count > 0 && (
            <Badge
              variant={
                notifications.topPriority === "critical"
                  ? "destructive"
                  : "secondary"
              }
              className={cn(
                // The icon is centered in a larger touch target, so the count
                // moves in with it.
                "absolute top-1 end-1 h-4 min-w-4 justify-center px-1 text-[10px]",
                !nativeHost && "lg:-top-1 lg:-end-1",
              )}
              aria-hidden="true"
            >
              {/* i18n-ignore: badge overflow marker, not language text */}
              {notifications.count > 99 ? "99+" : notifications.count}
            </Badge>
          )}
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-[min(24rem,calc(100vw-2rem))] gap-3 p-3"
        >
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold">
              {t("header.notifications")}
            </h2>
            <span className="text-xs text-muted-foreground">
              {notifications.count
                ? t("header.activeCount", { count: notifications.count })
                : t("header.noneActive")}
            </span>
          </div>
          {notifications.count === 0 ? (
            <p className="py-3 text-sm text-muted-foreground">
              {t("header.caughtUp")}
            </p>
          ) : (
            <div className="max-h-[min(65vh,28rem)] space-y-3 overflow-y-auto">
              {notificationGroups.map((group) => {
                const items = notifications.items.filter(
                  (item) => item.priority === group.priority,
                );
                if (!items.length) return null;
                const Icon =
                  group.priority === "critical" ? CircleAlert : TriangleAlert;
                const label = t(group.labelKey);
                return (
                  <section key={group.priority} aria-label={label}>
                    <h3 className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <Icon className="size-3.5" aria-hidden="true" />
                      {label}
                      <span>({items.length})</span>
                    </h3>
                    <ItemGroup className="gap-1">
                      {items.map((item) => (
                        <Item
                          key={item.id}
                          size="xs"
                          variant="muted"
                          render={<Link to={item.to} />}
                          className="gap-2 rounded-md px-2 py-2"
                        >
                          <ItemContent>
                            <ItemTitle>{item.title}</ItemTitle>
                            <ItemDescription>{item.detail}</ItemDescription>
                          </ItemContent>
                        </Item>
                      ))}
                    </ItemGroup>
                  </section>
                );
              })}
            </div>
          )}
        </PopoverContent>
      </Popover>
      {editor && <div ref={slots?.setRight} className="contents" />}
      {accountMenu}
    </header>
  );
}
