import { Link, useLocation } from "react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { User } from "@/api/types";
import { Brand } from "@/components/Brand";
import { TilecastMark } from "@/components/TilecastLogo";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  resolveActiveDestination,
  useStudioNavigation,
} from "@/navigation/studioNavigation";
import { NavMain } from "./NavMain";
import { NavSecondary } from "./NavSecondary";
import { NavUser } from "./NavUser";

export function AppSidebar({
  user,
  onSignOut,
  signOutDisabled,
  collapseMode = "offcanvas",
}: {
  user: User;
  onSignOut: () => void;
  signOutDisabled?: boolean;
  collapseMode?: "offcanvas" | "icon";
}) {
  const { t } = useTranslation(["navigation", "common"]);
  // The browser sidebar renders the same resolved model that native hosts
  // receive as their navigation catalog.
  const navigation = useStudioNavigation();
  const { pathname, key } = useLocation();
  const { setOpenMobile, isMobile, open } = useSidebar();
  // Close the mobile sheet after a navigation actually commits, including
  // account links and browser history navigation.
  useEffect(() => {
    setOpenMobile(false);
  }, [key, setOpenMobile]);
  const activeId = resolveActiveDestination(
    pathname,
    navigation.destinations,
  )?.id;
  const main = navigation.groups.filter((group) => group.placement === "main");
  const secondary = navigation.groups
    .filter((group) => group.placement === "secondary")
    .flatMap((group) => group.items);

  return (
    <Sidebar variant="inset" collapsible={collapseMode}>
      <SidebarHeader className="px-2 pt-3">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              className="px-2 group-data-[collapsible=icon]:h-12! group-data-[collapsible=icon]:justify-center"
              render={<Link to="/" aria-label={t("brand.home")} />}
            >
              {!isMobile && !open && collapseMode === "icon" ? (
                <TilecastMark className="size-6! shrink-0" />
              ) : (
                <Brand />
              )}
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent
        className="gap-0 py-2"
        role="navigation"
        aria-label={t("header.toggleNavigation")}
      >
        <NavMain groups={main} activeId={activeId} />
        <NavSecondary
          className="mt-auto"
          items={secondary}
          activeId={activeId}
        />
      </SidebarContent>
      <SidebarFooter className="p-2">
        <NavUser user={user} onSignOut={onSignOut} disabled={signOutDisabled} />
      </SidebarFooter>
    </Sidebar>
  );
}
