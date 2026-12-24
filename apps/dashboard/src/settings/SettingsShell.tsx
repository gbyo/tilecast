import { useEffect, useState } from "react";
import { PanelLeft } from "lucide-react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { useCapabilities } from "../auth/capabilities";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/studio/StudioCollapsible";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "../components/ui/sheet";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from "../components/ui/sidebar";
import {
  visibleSettingsNavigation,
  sectionDetails,
  type SettingsSectionId,
} from "./settingsNavigation";

/** The Settings sections the signed-in account can see. */
function useVisibleSettings() {
  const { canAny } = useCapabilities();
  return visibleSettingsNavigation(canAny);
}

export function SettingsShell({
  active,
  dirty,
  onNavigate,
  children,
}: {
  active: SettingsSectionId;
  dirty: Set<SettingsSectionId>;
  onNavigate: (next: SettingsSectionId) => boolean;
  children: React.ReactNode;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  // Confirmed navigation can complete asynchronously after the Sheet link returns.
  const [previousSection, setPreviousSection] = useState(active);
  if (previousSection !== active) {
    setPreviousSection(active);
    setMobileNavigationOpen(false);
  }
  const details = sectionDetails[active];
  const settingsNavigation = useVisibleSettings();
  const items = settingsNavigation.flatMap((group) => group.items);
  const activeItem = items.find((item) => item.id === active);
  if (details.workspace)
    return (
      <SettingsWorkspace active={active} dirty={dirty} onNavigate={onNavigate}>
        {children}
      </SettingsWorkspace>
    );
  return (
    <div className="mx-auto grid max-w-[1240px] grid-cols-[208px_minmax(0,1fr)] items-start gap-8 max-[1050px]:grid-cols-[190px_minmax(0,1fr)] max-[1050px]:gap-[22px] max-[850px]:grid-cols-1">
      <div className="min-w-0 min-[851px]:sticky min-[851px]:top-4">
        <Sheet
          open={mobileNavigationOpen}
          onOpenChange={setMobileNavigationOpen}
        >
          <SheetTrigger
            render={
              <Button
                variant="outline"
                className="hidden w-full justify-between max-[850px]:flex"
              />
            }
          >
            <span className="flex min-w-0 items-center gap-2">
              <PanelLeft aria-hidden="true" />
              <span className="truncate">
                {activeItem ? t(activeItem.labelKey) : t("shell.sectionsLabel")}
              </span>
            </span>
            <span className="text-xs font-normal text-muted-foreground">
              {t("shell.sectionsLabel")}
            </span>
          </SheetTrigger>
          <SheetContent side="left" className="w-72 gap-0 overflow-y-auto">
            <SheetHeader>
              <SheetTitle>{t("shell.sectionsLabel")}</SheetTitle>
            </SheetHeader>
            <nav aria-label={t("shell.sectionsLabel")} className="px-2 pb-4">
              <SettingsSectionsNav
                active={active}
                dirty={dirty}
                onNavigate={(nextSection) => {
                  const shouldNavigate = onNavigate(nextSection);
                  if (shouldNavigate) setMobileNavigationOpen(false);
                  return shouldNavigate;
                }}
              />
            </nav>
          </SheetContent>
        </Sheet>
        <nav
          aria-label={t("shell.sectionsLabel")}
          className="max-h-[calc(var(--studio-content-height,100dvh)-2rem)] overflow-y-auto overscroll-contain max-[850px]:hidden"
        >
          {/* A column on the content surface, not a second chrome panel. */}
          <SettingsSectionsNav
            active={active}
            dirty={dirty}
            onNavigate={onNavigate}
          />
        </nav>
      </div>
      {/* The Studio shell provides the main landmark; this is a section of it. */}
      <div className="min-w-0" data-slot="settings-content">
        <header className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 border-b border-border pb-[18px] max-[850px]:mt-[18px]">
          <span className="grid size-[38px] place-items-center rounded-md bg-primary/10 row-span-2 text-primary">
            <details.icon size={20} aria-hidden="true" />
          </span>
          <h1 className="col-start-2 text-[25px] leading-[1.2] max-[600px]:text-[22px]">
            {t(details.titleKey)}
          </h1>
          <p className="col-start-2 mt-1.5 max-w-[760px] text-sm text-muted-foreground">
            {t(details.descriptionKey)}
          </p>
        </header>
        {children}
      </div>
    </div>
  );
}

/**
 * A section that needs the whole content width, such as a graph. The page
 * header stays, and the section list opens from it in a Sheet rather than
 * holding a permanent column.
 */
function SettingsWorkspace({
  active,
  dirty,
  onNavigate,
  children,
}: {
  active: SettingsSectionId;
  dirty: Set<SettingsSectionId>;
  onNavigate: (next: SettingsSectionId) => boolean;
  children: React.ReactNode;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const [open, setOpen] = useState(false);
  const [previousSection, setPreviousSection] = useState(active);
  if (previousSection !== active) {
    setPreviousSection(active);
    setOpen(false);
  }
  const details = sectionDetails[active];
  return (
    <div
      className="grid min-w-0 content-start gap-4"
      data-slot="settings-content"
    >
      <header className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-3 border-b border-border pb-4 max-sm:grid-cols-[auto_minmax(0,1fr)]">
        <span className="grid size-[38px] place-items-center self-start rounded-md bg-primary/10 text-primary">
          <details.icon size={20} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h1 className="text-[25px] leading-[1.2] max-[600px]:text-[22px]">
            {t(details.titleKey)}
          </h1>
          <p className="mt-1 max-w-[760px] text-sm text-muted-foreground">
            {t(details.descriptionKey)}
          </p>
        </div>
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger
            render={
              <Button
                variant="outline"
                className="max-sm:col-span-2 max-sm:justify-self-start"
              />
            }
          >
            <PanelLeft aria-hidden="true" />
            {t("shell.sectionsLabel")}
          </SheetTrigger>
          <SheetContent side="left" className="w-72 gap-0 overflow-y-auto">
            <SheetHeader>
              <SheetTitle>{t("shell.sectionsLabel")}</SheetTitle>
            </SheetHeader>
            <nav aria-label={t("shell.sectionsLabel")} className="px-2 pb-4">
              <SettingsSectionsNav
                active={active}
                dirty={dirty}
                onNavigate={(next) => {
                  const shouldNavigate = onNavigate(next);
                  if (shouldNavigate) setOpen(false);
                  return shouldNavigate;
                }}
              />
            </nav>
          </SheetContent>
        </Sheet>
      </header>
      {children}
    </div>
  );
}

function SettingsSectionsNav({
  active,
  dirty,
  onNavigate,
}: {
  active: SettingsSectionId;
  dirty: Set<SettingsSectionId>;
  onNavigate: (next: SettingsSectionId) => boolean;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const settingsNavigation = useVisibleSettings();
  // The group that holds the active section. The effect depends on this key
  // and not on the navigation list, which is rebuilt on every render: a
  // group the person collapses must stay collapsed until the active section
  // moves to another group.
  const activeGroup = settingsNavigation.find((group) =>
    group.items.some((item) => item.id === active),
  )?.labelKey;
  const [openGroups, setOpenGroups] = useState<Set<string>>(
    () => new Set(activeGroup ? [activeGroup] : []),
  );
  useEffect(() => {
    if (!activeGroup) return;
    setOpenGroups((prev) => {
      if (prev.has(activeGroup)) return prev;
      const next = new Set(prev);
      next.add(activeGroup);
      return next;
    });
  }, [activeGroup]);
  const setGroupOpen = (key: string, open: boolean) => {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  };
  return (
    <Sidebar collapsible="none" className="h-auto w-full bg-transparent">
      <SidebarContent>
        {settingsNavigation.map((group) => {
          const open = openGroups.has(group.labelKey);
          const groupDirty = group.items.some((item) => dirty.has(item.id));
          return (
            <SidebarGroup key={group.labelKey}>
              <Collapsible
                open={open}
                onOpenChange={(next) => setGroupOpen(group.labelKey, next)}
              >
                <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring">
                  <span className="text-xs font-medium text-sidebar-foreground/70">
                    {t(group.labelKey)}
                  </span>
                  <span className="flex items-center gap-1.5">
                    {!open && groupDirty ? (
                      <Badge variant="secondary">
                        {t("shell.unsavedBadge")}
                      </Badge>
                    ) : null}
                    <CollapsibleChevron
                      size={14}
                      className="text-sidebar-foreground/70"
                    />
                  </span>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <SidebarGroupContent>
                    <SidebarMenu>
                      {group.items.map((item) => {
                        const Icon = sectionDetails[item.id].icon;
                        const isActive = active === item.id;
                        const isDirty = dirty.has(item.id);
                        const badgeId = `settings-nav-unsaved-${item.id}`;
                        return (
                          <SidebarMenuItem key={item.id}>
                            <SidebarMenuButton
                              isActive={isActive}
                              // Room for the widest translated badge, so a
                              // long label truncates instead of running under it.
                              className={isDirty ? "pr-24" : undefined}
                              render={
                                <Link
                                  to={`/settings/${item.path}`}
                                  aria-current={isActive ? "page" : undefined}
                                  aria-describedby={
                                    isDirty ? badgeId : undefined
                                  }
                                  onClick={(event) => {
                                    if (!onNavigate(item.id))
                                      event.preventDefault();
                                  }}
                                />
                              }
                            >
                              <Icon aria-hidden="true" />
                              <span>{t(item.labelKey)}</span>
                            </SidebarMenuButton>
                            {isDirty && (
                              <SidebarMenuBadge id={badgeId}>
                                {t("shell.unsavedBadge")}
                              </SidebarMenuBadge>
                            )}
                          </SidebarMenuItem>
                        );
                      })}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </CollapsibleContent>
              </Collapsible>
            </SidebarGroup>
          );
        })}
      </SidebarContent>
    </Sidebar>
  );
}
