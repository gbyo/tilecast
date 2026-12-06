import { useLocation } from "react-router";
import { useCapabilities, type Capability } from "../auth/capabilities";
import { GuidanceNotice, type GuidanceNoticeId } from "./GuidanceNotice";

const tips: Record<
  string,
  { id: GuidanceNoticeId; capability: Capability; href: string }
> = {
  "/groups": {
    id: "tipGroups",
    capability: "screen.manage",
    href: "https://tilecast.org/screens/display-groups/",
  },
  "/schedules": {
    id: "tipSchedules",
    capability: "schedule.edit",
    href: "https://tilecast.org/schedules/",
  },
  "/data-sources": {
    id: "tipData",
    capability: "datasource.edit",
    href: "https://tilecast.org/data-sources/",
  },
  "/plugins": {
    id: "tipPlugins",
    capability: "plugins.manage",
    href: "https://tilecast.org/operations/plugins/",
  },
  "/layouts": {
    id: "tipLayouts",
    capability: "layout.edit",
    href: "https://tilecast.org/layouts/",
  },
  "/settings/player/power": {
    id: "tipPower",
    capability: "settings.manage",
    href: "https://tilecast.org/players/active-hours-power/",
  },
  "/settings/roles": {
    id: "tipRoles",
    capability: "roles.manage",
    href: "https://tilecast.org/administration/roles-and-content-access/",
  },
  "/plugins/emergency-alerts": {
    id: "tipAlerts",
    capability: "plugins.use",
    href: "https://tilecast.org/operations/plugins/",
  },
};

export function ContextualGuidance() {
  const { pathname } = useLocation();
  const { can } = useCapabilities();
  const tip = tips[pathname.replace(/\/$/, "")];
  if (!tip || !can(tip.capability)) return null;
  return (
    <div className="mb-4 empty:hidden">
      <GuidanceNotice id={tip.id} href={tip.href} dismissible />
    </div>
  );
}
