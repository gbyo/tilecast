import { useNativeNavigationChrome } from "@/native-host/useNativeNavigationChrome";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarClock,
  ChevronRight,
  FileSliders,
  Image,
  Layers3,
  ListVideo,
  Monitor,
  MonitorCheck,
  Puzzle,
  Settings,
  Upload,
  UserRound,
} from "lucide-react";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { shouldHandleStudioShortcut } from "../navigation/studioShortcuts";
import { playlistQueries } from "../data/playlists";
import { layoutQueries } from "../data/layouts";
import { scheduleQueries } from "../data/schedules";
import {
  matchRoutes,
  useLocation,
  useNavigate,
  type RouteObject,
} from "react-router";
import {
  requirementMet,
  useCapabilities,
  type Capabilities,
  type CapabilityRequirement,
} from "../auth/capabilities";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api } from "../api/client";
import type { PluginSummary, Screen, ScreenStatus, User } from "../api/types";
import { hasStudioRoute, pluginsQueryKey } from "../plugins/pluginCatalog";
import { useNotifications } from "../notifications/useNotifications";
import { studioRouteHandle, useStudioRoutes } from "../navigation/studioRoutes";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "./ui/command";
import { Kbd } from "./ui/kbd";
import { SiteHeader } from "./studio/SiteHeader";
import { TopbarUserMenu } from "./studio/NavUser";
import { MediaUploadDialog } from "./content-picker/MediaUploadDialog";
import { useBreadcrumbs } from "../navigation/useBreadcrumbs";
import {
  formatStudioTitle,
  useDocumentTitle,
} from "../navigation/documentTitle";

// Command categories are translation keys into palette.groups. Display names
// are resolved with t() at render in groupCommandResults.
type CommandGroupName =
  | "quickActions"
  | "screens"
  | "content"
  | "presentations"
  | "scheduling"
  | "administration"
  | "navigation";

type CommandAction = "upload-media";

type CommandResult = {
  id: string;
  label: string;
  description: string;
  to?: string;
  action?: CommandAction;
  category: CommandGroupName;
  Icon: ComponentType<{ size?: number; "aria-hidden"?: boolean | "true" }>;
  score: number;
};

/** What the palette may offer: the signed-in account's capabilities. */
type CommandPermissions = Pick<Capabilities, "can" | "canAny">;

/** Every capability, for callers (and tests) that do not narrow results. */
const unrestricted: CommandPermissions = {
  can: () => true,
  canAny: () => true,
};

type CommandProvider = {
  id: string;
  results: () => (Omit<CommandResult, "score"> & { keywords?: string[] })[];
};

const statusLabelKeys: Record<
  ScreenStatus,
  | "palette.screenStatus.online"
  | "palette.screenStatus.recent"
  | "palette.screenStatus.stale"
  | "palette.screenStatus.offline"
  | "palette.screenStatus.disabled"
  | "palette.screenStatus.revoked"
  | "palette.screenStatus.awaiting_player"
> = {
  online: "palette.screenStatus.online",
  recent: "palette.screenStatus.recent",
  stale: "palette.screenStatus.stale",
  offline: "palette.screenStatus.offline",
  disabled: "palette.screenStatus.disabled",
  revoked: "palette.screenStatus.revoked",
  awaiting_player: "palette.screenStatus.awaiting_player",
};

const commandGroupOrder: CommandGroupName[] = [
  "quickActions",
  "screens",
  "content",
  "presentations",
  "scheduling",
  "administration",
  "navigation",
];

const defaultRouteIds = new Set([
  "route:/",
  "route:/screens",
  "route:/assets",
  "route:/playlists",
  "route:/layouts",
  "route:/schedules",
]);

function platformShortcut() {
  if (typeof navigator === "undefined") return "⌘K";
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? "⌘K" : "Ctrl K";
}

export function fuzzyScore(query: string, candidate: string) {
  const needle = query.trim().toLocaleLowerCase();
  const haystack = candidate.toLocaleLowerCase();
  if (!needle) return 1;
  const exactIndex = haystack.indexOf(needle);
  if (exactIndex >= 0)
    return 200 - exactIndex - (haystack.length - needle.length);

  let candidateIndex = 0;
  let gaps = 0;
  for (const character of needle) {
    const match = haystack.indexOf(character, candidateIndex);
    if (match < 0) return -1;
    gaps += match - candidateIndex;
    candidateIndex = match + 1;
  }
  return 100 - gaps - (haystack.length - needle.length);
}

function resultIcon(to: string) {
  if (to.startsWith("/screens") || to.startsWith("/groups")) return Monitor;
  if (to.startsWith("/assets")) return Image;
  if (to.startsWith("/playlists")) return ListVideo;
  if (to.startsWith("/layouts")) return Layers3;
  if (to.startsWith("/schedules")) return CalendarClock;
  if (
    to.startsWith("/settings") ||
    to.startsWith("/preferences") ||
    to.startsWith("/account")
  )
    return to.startsWith("/account") ? UserRound : Settings;
  return FileSliders;
}

function routeGroup(to: string): CommandGroupName {
  if (to.startsWith("/screens") || to.startsWith("/groups")) return "screens";
  if (
    to.startsWith("/assets") ||
    to.startsWith("/widgets") ||
    to.startsWith("/data-sources")
  )
    return "content";
  if (to.startsWith("/playlists") || to.startsWith("/layouts"))
    return "presentations";
  if (to.startsWith("/schedules")) return "scheduling";
  if (
    to.startsWith("/settings") ||
    to.startsWith("/preferences") ||
    to.startsWith("/account") ||
    to.startsWith("/approvals") ||
    to.startsWith("/activity")
  )
    return "administration";
  return "navigation";
}

function collectRouteResults(
  routes: readonly RouteObject[],
  t: NavigationT,
  permissions: CommandPermissions,
) {
  const results: (Omit<CommandResult, "score"> & { keywords?: string[] })[] =
    [];
  const seen = new Set<string>();
  // A route is found only when the account can open it: the same stacked
  // requirement the sidebar and the route guard read.
  const visit = (route: RouteObject, inherited: CapabilityRequirement) => {
    const handle = studioRouteHandle(route);
    const requirement: CapabilityRequirement = handle.capabilities
      ? [...inherited, handle.capabilities]
      : inherited;
    const item = handle.search;
    const canDiscoverRoute = requirementMet(requirement, permissions);
    if (item && canDiscoverRoute && !seen.has(item.to)) {
      seen.add(item.to);
      results.push({
        id: `route:${item.to}`,
        label: item.label,
        description:
          item.descriptionKey === "palette.settingsSearch.sectionFallback"
            ? t(item.descriptionKey, {
                label: item.descriptionValues?.label ?? item.label,
              })
            : item.descriptionKey
              ? t(item.descriptionKey)
              : item.description,
        to: item.to,
        category: routeGroup(item.to),
        Icon: resultIcon(item.to),
        keywords: item.keywords,
      });
    }
    route.children?.forEach((child) => visit(child, requirement));
  };
  routes.forEach((route) => visit(route, []));
  return results;
}

type NavigationT = TFunction<"navigation", undefined>;

// Search aliases stay in English in every language: they are matching tokens,
// not displayed text, and the locale files hold strings only.
// i18n-ignore: command-palette search aliases below
const actionKeywords = {
  pairScreen: [
    "add screen",
    "pair screen",
    "pair a screen",
    "new device",
    "player",
  ],
  uploadMedia: ["content", "asset", "file"],
  createPlaylist: ["new presentation"],
  createLayout: ["new presentation", "canvas"],
  createSchedule: ["new deployment", "publish"],
} as const;

function collectActionResults(t: NavigationT, permissions: CommandPermissions) {
  const results: (Omit<CommandResult, "score"> & { keywords?: string[] })[] =
    [];
  if (permissions.can("screen.pair")) {
    results.push({
      id: "action:pair-screen",
      label: t("palette.actions.pairScreen.label"),
      description: t("palette.actions.pairScreen.description"),
      to: "/screens/add",
      category: "quickActions",
      Icon: MonitorCheck,
      keywords: [...actionKeywords.pairScreen],
    });
  }
  if (permissions.can("media.upload")) {
    results.push({
      id: "action:upload-media",
      label: t("palette.actions.uploadMedia.label"),
      description: t("palette.actions.uploadMedia.description"),
      action: "upload-media",
      category: "quickActions",
      Icon: Upload,
      keywords: [...actionKeywords.uploadMedia],
    });
  }
  if (permissions.can("playlist.edit")) {
    results.push({
      id: "action:create-playlist",
      label: t("palette.actions.createPlaylist.label"),
      description: t("palette.actions.createPlaylist.description"),
      to: "/playlists?create=1",
      category: "quickActions",
      Icon: ListVideo,
      keywords: [...actionKeywords.createPlaylist],
    });
  }
  if (permissions.can("layout.edit")) {
    results.push({
      id: "action:create-layout",
      label: t("palette.actions.createLayout.label"),
      description: t("palette.actions.createLayout.description"),
      to: "/layouts?create=1",
      category: "quickActions",
      Icon: Layers3,
      keywords: [...actionKeywords.createLayout],
    });
  }
  if (permissions.can("schedule.edit")) {
    results.push({
      id: "action:create-schedule",
      label: t("palette.actions.createSchedule.label"),
      description: t("palette.actions.createSchedule.description"),
      to: "/schedules/new",
      category: "quickActions",
      Icon: CalendarClock,
      keywords: [...actionKeywords.createSchedule],
    });
  }
  return results;
}

/**
 * Plugins come from the server catalog rather than static routes. An installed
 * plugin is an ordinary destination; an uninstalled one is offered as a
 * discovery result that opens its store page, never its management page.
 */
function collectPluginResults(t: NavigationT, plugins: PluginSummary[]) {
  return plugins.map((plugin) => ({
    id: `plugin:${plugin.id}`,
    label: plugin.name,
    description: plugin.installed
      ? t("palette.plugin")
      : t("palette.pluginNotInstalled"),
    to:
      plugin.installed && hasStudioRoute(plugin.managementPath)
        ? plugin.managementPath
        : plugin.installed
          ? "/plugins"
          : `/plugins/store/${encodeURIComponent(plugin.id)}`,
    category: "navigation" as const,
    Icon: Puzzle,
    keywords: [plugin.category, plugin.description, ...plugin.capabilities],
  }));
}

export function buildCommandResults(
  routes: readonly RouteObject[],
  screens: Screen[],
  query: string,
  permissions: CommandPermissions = unrestricted,
  plugins: PluginSummary[] = [],
  t: NavigationT,
  resources: Omit<CommandResult, "score">[] = [],
) {
  const providers: CommandProvider[] = [
    { id: "actions", results: () => collectActionResults(t, permissions) },
    { id: "resources", results: () => resources },
    {
      id: "routes",
      results: () => collectRouteResults(routes, t, permissions),
    },
    {
      id: "plugins",
      results: () =>
        permissions.can("plugins.use") ? collectPluginResults(t, plugins) : [],
    },
    {
      id: "screens",
      results: () =>
        screens.map((screen) => ({
          id: `screen:${screen.id}`,
          label: screen.name,
          description: `${t(statusLabelKeys[screen.status])}${screen.location ? ` · ${screen.location}` : ""}`,
          to: `/screens/${screen.id}`,
          category: "screens" as const,
          Icon: Monitor,
          keywords: [
            screen.location,
            screen.platform,
            "screen",
            "player",
          ].filter(Boolean),
        })),
    },
  ];

  const normalizedQuery = query.trim();
  const results = providers
    .flatMap((provider) => provider.results())
    .map((result) => ({
      ...result,
      score:
        normalizedQuery &&
        result.label.toLocaleLowerCase() === normalizedQuery.toLocaleLowerCase()
          ? 1000
          : Math.max(
              fuzzyScore(normalizedQuery, result.label) * 2,
              fuzzyScore(
                normalizedQuery,
                [
                  result.label,
                  result.description,
                  ...(result.keywords ?? []),
                ].join(" "),
              ),
            ),
    }))
    .filter((result) => result.score >= 0)
    .sort(
      (left, right) =>
        right.score - left.score ||
        commandGroupOrder.indexOf(left.category) -
          commandGroupOrder.indexOf(right.category),
    ) as CommandResult[];

  if (!normalizedQuery) {
    return results.filter(
      (result) =>
        result.category === "quickActions" || defaultRouteIds.has(result.id),
    );
  }

  return results.slice(0, 20);
}

function groupCommandResults(t: NavigationT, results: CommandResult[]) {
  return commandGroupOrder
    .map((name) => ({
      name: t(`palette.groups.${name}` as const),
      results: results.filter((result) => result.category === name),
    }))
    .filter((group) => group.results.length > 0);
}

function CommandPalette({
  open,
  onClose,
  onUpload,
  routes,
  screens,
  currentLabel,
}: {
  open: boolean;
  onClose: () => void;
  onUpload: () => void;
  routes: readonly RouteObject[];
  screens: Screen[];
  currentLabel?: string;
}) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { t } = useTranslation(["navigation", "common"]);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [recent, setRecent] = useState<CommandResult[]>([]);
  const capabilities = useCapabilities();
  useEffect(() => {
    const timer = window.setTimeout(
      () => setSearch(open ? query.trim() : ""),
      200,
    );
    return () => window.clearTimeout(timer);
  }, [open, query]);
  const searching = open && search.length > 0 && search === query.trim();
  const playlists = useQuery({
    ...playlistQueries.list(search),
    enabled: searching && capabilities.can("playlist.read"),
  });
  const layouts = useQuery({
    ...layoutQueries.list(search),
    enabled: searching && capabilities.can("layout.read"),
  });
  const schedules = useQuery({
    ...scheduleQueries.list(search),
    enabled: searching && capabilities.can("schedule.read"),
  });
  const assets = useQuery({
    queryKey: ["palette-media", search],
    queryFn: () => api.assets(new URLSearchParams({ search })),
    enabled: searching && capabilities.can("media.read"),
  });
  const resources: Omit<CommandResult, "score">[] = searching
    ? [
        ...(capabilities.can("playlist.read")
          ? (playlists.data?.items ?? []).map((item) => ({
              id: `playlist:${item.id}`,
              label: item.name,
              description: t("items.playlists"),
              to: `/playlists/${item.id}`,
              category: "presentations" as const,
              Icon: ListVideo,
            }))
          : []),
        ...(capabilities.can("layout.read")
          ? (layouts.data?.items ?? []).map((item) => ({
              id: `layout:${item.id}`,
              label: item.name,
              description: t("items.layouts"),
              to: `/layouts/${item.id}`,
              category: "presentations" as const,
              Icon: Layers3,
            }))
          : []),
        ...(capabilities.can("schedule.read")
          ? (schedules.data?.items ?? []).map((item) => ({
              id: `schedule:${item.id}`,
              label: item.name,
              description: t("items.schedules"),
              to: `/schedules/${item.id}`,
              category: "scheduling" as const,
              Icon: CalendarClock,
            }))
          : []),
        ...(capabilities.can("media.read")
          ? (assets.data?.items ?? []).map((item) => ({
              id: `asset:${item.id}`,
              label: item.name,
              description: t("items.media"),
              to: `/assets?search=${encodeURIComponent(item.name)}`,
              category: "content" as const,
              Icon: Image,
            }))
          : []),
      ]
    : [];
  const searchingResources =
    Boolean(query.trim()) &&
    (!searching ||
      [playlists, layouts, schedules, assets].some(
        (result) => result.fetchStatus === "fetching",
      ));
  // Read only while searching; the catalog is shared with the Plugins page.
  const plugins = useQuery({
    queryKey: pluginsQueryKey,
    queryFn: api.plugins,
    enabled: open && capabilities.can("plugins.use"),
  });
  const results = buildCommandResults(
    routes,
    screens,
    query,
    capabilities,
    plugins.data?.items ?? [],
    t,
    resources,
  );
  const recentRoutes = recent.filter((item) => {
    if (!item.to || item.to === pathname) return false;
    const matches = matchRoutes([...routes], item.to);
    return (
      matches !== null &&
      matches.every((match) => {
        const requirement = studioRouteHandle(match.route).capabilities;
        return !requirement || requirementMet([requirement], capabilities);
      })
    );
  });
  const groups = groupCommandResults(
    t,
    query.trim()
      ? results
      : results.filter(
          (result) => !recentRoutes.some((item) => item.to === result.to),
        ),
  );
  if (query.trim())
    groups.sort(
      (left, right) =>
        (right.results[0]?.score ?? 0) - (left.results[0]?.score ?? 0),
    );

  // Record committed visits, not attempted navigation that a dirty editor
  // may block. Keep the list in memory and recheck route access on display.
  useEffect(() => {
    if (!currentLabel) return;
    const matches = matchRoutes([...routes], pathname);
    if (!matches?.some((match) => studioRouteHandle(match.route).resource))
      return;
    setRecent((items) =>
      [
        {
          id: `visit:${pathname}`,
          label: currentLabel,
          description: "",
          to: pathname,
          category: routeGroup(pathname),
          Icon: resultIcon(pathname),
          score: 0,
        },
        ...items.filter((item) => item.to !== pathname),
      ].slice(0, 5),
    );
  }, [pathname, currentLabel, routes]);

  // Each opening starts with an empty search; adjusted while rendering.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setQuery("");
  }

  const inputRef = useRef<HTMLInputElement>(null);

  const select = (result: CommandResult) => {
    onClose();
    if (result.action === "upload-media") {
      onUpload();
      return;
    }
    if (result.to) void navigate(result.to);
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      initialFocus={inputRef}
      title={t("palette.title")}
      description={t("palette.description")}
      className="command-palette-dialog max-w-[42rem]"
    >
      <Command
        className="min-h-0 p-1"
        label={t("palette.label")}
        loop
        shouldFilter={false}
      >
        <CommandInput
          ref={inputRef}
          autoFocus
          value={query}
          onValueChange={setQuery}
          placeholder={t("palette.placeholder")}
          aria-label={t("palette.label")}
        />
        <CommandList
          label={t("palette.resultsLabel")}
          className="max-h-[min(65dvh,28rem)]"
        >
          <CommandEmpty>
            {searchingResources
              ? t("common:a11y.loading")
              : query.trim()
                ? t("palette.noResults", { query: query.trim() })
                : t("palette.noDestinations")}
          </CommandEmpty>
          {!query.trim() && recentRoutes.length > 0 && (
            <CommandGroup heading={t("palette.recent")}>
              {recentRoutes.map((result) => (
                <CommandItem
                  key={result.id}
                  value={`recent:${result.id}`}
                  onSelect={() => select(result)}
                >
                  <result.Icon aria-hidden="true" />
                  <span className="truncate">{result.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {groups.map((group) => (
            <CommandGroup heading={group.name} key={group.name}>
              {group.results.map((result) => (
                <CommandItem
                  key={result.id}
                  value={result.id}
                  onSelect={() => select(result)}
                  className="min-h-11"
                >
                  <result.Icon aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {result.label}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {result.description}
                    </span>
                  </span>
                  <ChevronRight aria-hidden="true" />
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-2 text-xs text-muted-foreground max-sm:hidden">
          <span>
            {/* i18n-ignore: arrow-key glyphs, not language text */}
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> {t("palette.hints.move")}
          </span>
          <span>
            {/* i18n-ignore: key name, not language text */}
            <Kbd>Enter</Kbd> {t("palette.hints.open")}
          </span>
          <span>
            {/* i18n-ignore: key name, not language text */}
            <Kbd>Esc</Kbd> {t("palette.hints.close")}
          </span>
          {/* i18n-ignore: keyboard shortcut glyphs, not language text */}
          <span className="ml-auto">{platformShortcut()}</span>
        </div>
      </Command>
    </CommandDialog>
  );
}

export function StudioTopbar({
  user,
  csrfToken = "",
  editor = false,
  demoMode = false,
  nativeNavigation = false,
  sidebarMode,
  onSidebarModeChange,
  onSignOut,
  signOutDisabled,
}: {
  user?: User;
  csrfToken?: string;
  editor?: boolean;
  demoMode?: boolean;
  /**
   * A native host provides navigation: no sidebar trigger, and the account
   * menu moves from the sidebar footer into the topbar.
   */
  nativeNavigation?: boolean;
  sidebarMode?: "expanded" | "compact" | "hidden";
  onSidebarModeChange?: (mode: "expanded" | "compact" | "hidden") => void;
  onSignOut?: () => void;
  signOutDisabled?: boolean;
}) {
  const routes = useStudioRoutes();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const breadcrumbs = useBreadcrumbs(routes, location.pathname);
  useDocumentTitle(formatStudioTitle(breadcrumbs.at(-1)?.label));
  // A native host draws the trail as a navigation bar with a back button.
  const trailIsNative = useNativeNavigationChrome(
    breadcrumbs,
    Boolean(nativeNavigation),
  );
  const capabilities = useCapabilities();
  // Screen search reads the fleet, which a role without screen access cannot.
  const screens = useQuery({
    queryKey: ["screens"],
    queryFn: api.screens,
    staleTime: 10_000,
    enabled: paletteOpen && capabilities.can("screen.read"),
  });
  const notifications = useNotifications(user);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (shouldHandleStudioShortcut(event, "k")) {
        event.preventDefault();
        setPaletteOpen(true);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  // Popover dismisses itself on Escape, an outside press, and a route change.
  useEffect(() => {
    setPaletteOpen(false);
  }, [location.pathname]);

  return (
    <>
      <SiteHeader
        breadcrumbs={trailIsNative ? [] : breadcrumbs}
        notifications={notifications}
        onSearch={() => setPaletteOpen(true)}
        editor={editor}
        demoMode={demoMode}
        navigationTrigger={!nativeNavigation}
        nativeHost={nativeNavigation}
        sidebarMode={sidebarMode}
        onSidebarModeChange={onSidebarModeChange}
        accountMenu={
          (nativeNavigation || sidebarMode === "hidden") &&
          user &&
          onSignOut ? (
            <TopbarUserMenu
              user={user}
              onSignOut={onSignOut}
              disabled={signOutDisabled}
            />
          ) : undefined
        }
      />
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onUpload={() => setUploadOpen(true)}
        routes={routes}
        screens={
          capabilities.can("screen.read") ? (screens.data?.items ?? []) : []
        }
        currentLabel={breadcrumbs.at(-1)?.label}
      />
      <MediaUploadDialog
        open={uploadOpen}
        csrf={csrfToken}
        onAsset={() => {
          void queryClient.invalidateQueries({ queryKey: ["assets"] });
        }}
        onClose={() => setUploadOpen(false)}
      />
    </>
  );
}
