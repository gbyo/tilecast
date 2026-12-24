import {
  matchRoutes,
  Navigate,
  useLocation,
  useRoutes,
  type RouteObject,
} from "react-router";
import { api } from "./api/client";
import { Toaster } from "./components/ui/toast";
import { StudioRoutesProvider } from "./navigation/studioRoutes";
import { useBreadcrumbs } from "./navigation/useBreadcrumbs";
import {
  formatStudioTitle,
  useDocumentTitle,
} from "./navigation/documentTitle";
import type { StudioNavigationMetadata } from "./navigation/studioNavigation";
import { NativeHostProvider } from "./native-host/NativeHostProvider";
import { NativeAuthLifecycle } from "./native-host/useNativeAuthLifecycle";
import { PRESENTATION_ROOT } from "./native-host/protocol";
import { NativePresentationHost } from "./native-presentation/NativePresentationHost";
import { NativeMediaIntakeRefresh } from "./native-host/NativeMediaIntakeRefresh";
import { NativePresentationNavigation } from "./native-presentation/NativePresentationNavigation";
import { LiveStreamPresentation } from "./components/LiveStreamPresentation";
import {
  settingsCapabilities,
  settingsItems,
} from "./settings/settingsNavigation";
import { AuthPage } from "./pages/AuthPage";
import { OnboardingPage } from "./pages/OnboardingPage";
import { DashboardShell, FoundationPage } from "./pages/Dashboard";
import {
  ScreensPairRoute,
  ScreensPage,
  ScreensWorkspacePage,
} from "./pages/ScreensPage";
import { FleetBulkPage } from "./pages/FleetBulkPage";
import { ContentReviewPage } from "./pages/ContentReviewPage";
import { ContentSubmissionInboxPage } from "./pages/ContentSubmissionInboxPage";
import { ScreenDetailWithPreviewPage } from "./pages/ScreenDetailWithPreviewPage";
import { ArchivedScreensPage } from "./pages/ArchivedScreensPage";
import { ContentPage } from "./pages/ContentPage";
import { PlaylistEditorPage } from "./components/playlist-editor/PlaylistEditor";
import { PlaylistLibraryPage } from "./pages/PlaylistLibraryPage";
import { ActivityIncidentPresentation } from "./pages/ActivityIncidentPresentation";
import { PairScreenPresentation } from "./pairing/PairScreenPresentation";
import { UpdateDeploymentPresentation } from "./settings/UpdateDeploymentPresentation";
import { MediaAssetPresentation } from "./pages/MediaAssetPresentation";
import { PlaylistDetailsPresentation } from "./native-presentation/PlaylistDetailsPresentation";
import {
  PlaylistHistoryPresentation,
  PlaylistItemPresentation,
} from "./native-presentation/PlaylistItemPresentation";
import {
  AddScreensPresentation,
  AirPlayPresentation,
} from "./native-presentation/ScreenWorkflowPresentations";
import {
  AddRepositoryPresentation,
  DeployPlayerUpdatePresentation,
  DisplayGroupPresentation,
  FontPresentation,
  MediaOrganizerCreatePresentation,
  MediaOrganizerManagePresentation,
  PlaylistCreatePresentation,
  RolePresentation,
  QuickPresentPresentation,
  PackageReviewPresentation,
  ReleaseSourcePresentation,
  ReleaseUploadPresentation,
} from "./native-presentation/WorkflowPresentations";
import { PlaylistPreviewPage } from "./pages/PlaylistPreviewPage";
import { SchedulesPage, ScheduleEditorPage } from "./pages/SchedulesPage";
import { DisplayGroupsPage } from "./screens/groups/DisplayGroupsPage";
import { DisplayGroupDetailPage } from "./screens/groups/DisplayGroupDetailPage";
import { SettingsIndexRedirect, SettingsPage } from "./pages/SettingsPage";
import { OAuthApprovalPage } from "./pages/OAuthApprovalPage";
import { AccountIndexRedirect, MyAccountPage } from "./pages/MyAccountPage";
import { PreferencesPage } from "./pages/PreferencesPage";
import { SecurityPage } from "./pages/SecurityPage";
import { LayoutsPage } from "./pages/LayoutsPage";
import { LayoutTemplatesPage } from "./pages/LayoutTemplatesPage";
import { LayoutEditorPage } from "./pages/LayoutEditorPage";
import { LayoutPreviewPage } from "./pages/LayoutPreviewPage";
import { PlaylistPickerPresentation } from "./components/content-picker/PlaylistPickerPresentation";
import { ActionMenuPresentation } from "./components/studio/ActionMenuPresentation";
import { ContentPickerPresentation } from "./components/content-picker/ContentPicker";
import { DataSourcePickerPresentation } from "./content/DataSourcePicker";
import { WidgetsPage } from "./pages/WidgetsPage";
import { WidgetEditorPage } from "./pages/WidgetEditorPage";
import { DataSourceEditorPage, DataSourcesPage } from "./pages/DataSourcesPage";
import { ActivityPage } from "./pages/ActivityPage";
import { PluginsPage } from "./pages/PluginsPage";
import { PluginStoreDetailPage } from "./pages/PluginStoreDetailPage";
import { PackageHostedPage } from "./plugins/packageHost";
import { PluginStorePage } from "./pages/PluginStorePage";
import { PluginsLayout } from "./plugins/PluginsLayout";
import {
  assertStudioRouteCollisions,
  pluginRouteObjects,
  pluginStandaloneRouteObjects,
} from "./plugin-host/routes";
import { CampaignsPage } from "./pages/CampaignsPage";

const search = (
  label: string,
  description: string,
  to: string,
  keywords?: string[],
) => ({ label, description, to, keywords });

// Navigation destinations are route metadata: the browser sidebar and native
// hosts both render them, and a destination leads to its route's own path.
const destination = (metadata: StudioNavigationMetadata) => metadata;

const settingsSearch: Partial<
  Record<
    string,
    {
      descriptionKey: "palette.settingsSearch.dependencyGraph";
      keywords: string[];
    }
  >
> = {
  "dependency-graph": {
    descriptionKey: "palette.settingsSearch.dependencyGraph",
    // Search aliases stay in English in every language: they are matching
    // tokens, not displayed text, and the locale files hold strings only.
    keywords: [
      "dependency graph",
      "content map",
      "used by",
      "relationships",
      "impact",
      "system tools",
    ],
  },
};

/**
 * Routes a native host can present in its own sheet, below the reserved
 * /__native/modal root. Adding one needs no app change: the host knows only
 * the root. They have no navigation or search metadata, and outside a
 * native presentation page the root redirects to the start page.
 */
const presentationRoutes: RouteObject[] = [
  { path: "add-screen", element: <PairScreenPresentation guided /> },
  { path: "pair-screen", element: <PairScreenPresentation /> },
  { path: "pair-screen/:requestId", element: <PairScreenPresentation /> },
  { path: "live-stream/:screenId", element: <LiveStreamPresentation /> },
  { path: "layout-preview/:id", element: <LayoutPreviewPage /> },
  { path: "playlist-preview/:id", element: <PlaylistPreviewPage /> },
  { path: "asset/:id", element: <MediaAssetPresentation /> },
  { path: "playlist-create", element: <PlaylistCreatePresentation /> },
  { path: "playlist-picker", element: <PlaylistPickerPresentation /> },
  { path: "action-menu", element: <ActionMenuPresentation /> },
  { path: "content-picker", element: <ContentPickerPresentation /> },
  { path: "data-source-picker", element: <DataSourcePickerPresentation /> },
  { path: "playlist-history/:id", element: <PlaylistHistoryPresentation /> },
  { path: "playlist-item/:id/:itemId", element: <PlaylistItemPresentation /> },
  {
    path: "playlist-details/:id/:tab?",
    element: <PlaylistDetailsPresentation />,
  },
  {
    path: "package-review/:mode/:id",
    element: <PackageReviewPresentation />,
  },
  {
    path: "quick-present/:targetType/:id",
    element: <QuickPresentPresentation />,
  },
  { path: "display-group-create", element: <DisplayGroupPresentation /> },
  { path: "display-group-edit/:id", element: <DisplayGroupPresentation /> },
  {
    path: "display-group-add-screens/:id",
    element: <AddScreensPresentation />,
  },
  { path: "airplay/:targetType/:id", element: <AirPlayPresentation /> },
  { path: "plugin-repository-add", element: <AddRepositoryPresentation /> },
  { path: "font-google", element: <FontPresentation /> },
  { path: "font-upload", element: <FontPresentation upload /> },
  {
    path: "media-organizer-create/:kind",
    element: <MediaOrganizerCreatePresentation />,
  },
  {
    path: "media-organizer-manage",
    element: <MediaOrganizerManagePresentation />,
  },
  { path: "role/:mode/:key?", element: <RolePresentation /> },
  {
    path: "player-deploy/:family/:releaseId?/:screenId?",
    element: <DeployPlayerUpdatePresentation />,
  },
  { path: "player-release-source", element: <ReleaseSourcePresentation /> },
  {
    path: "player-release-upload/:family",
    element: <ReleaseUploadPresentation />,
  },
  {
    path: "update-deployment/:id",
    element: <UpdateDeploymentPresentation />,
  },
  {
    path: "activity-incident/:id",
    element: <ActivityIncidentPresentation />,
  },
];

const applicationRoutes: RouteObject[] = [
  {
    path: PRESENTATION_ROOT,
    element: <NativePresentationHost routes={presentationRoutes} />,
    children: presentationRoutes,
  },
  {
    path: "/setup",
    element: <AuthPage mode="setup" />,
    handle: {
      breadcrumb: "Set up Tilecast",
      breadcrumbKey: { ns: "auth", key: "setup.title" },
    },
  },
  {
    path: "/login",
    element: <AuthPage mode="login" />,
    handle: {
      breadcrumb: "Sign in",
      breadcrumbKey: { ns: "auth", key: "login.title" },
    },
  },
  {
    path: "/welcome",
    element: <OnboardingPage />,
    handle: {
      breadcrumb: "Getting started",
      breadcrumbKey: { ns: "system", key: "onboarding.eyebrow" },
    },
  },
  { path: "/playlists/:id/preview", element: <PlaylistPreviewPage /> },
  { path: "/layouts/:id/preview", element: <LayoutPreviewPage /> },
  {
    path: "/",
    element: <DashboardShell />,
    children: [
      {
        index: true,
        element: <FoundationPage />,
        handle: {
          capabilities: ["screen.read"],
          navigation: destination({
            id: "overview",
            group: "home",
            labelKey: "overview",
            icon: "home",
            order: 0,
            mobilePlacement: "primary",
            end: true,
          }),
          breadcrumb: "Overview",
          breadcrumbKey: { ns: "navigation", key: "overview" },
          search: search(
            "Overview",
            "Installation health and current player status",
            "/",
            ["dashboard", "home"],
          ),
        },
      },
      {
        path: "screens",
        handle: {
          capabilities: ["screen.read"],
          navigation: destination({
            id: "screens",
            group: "screens",
            labelKey: "items.fleet",
            icon: "screens",
            order: 10,
            mobilePlacement: "primary",
            // The archive has its own page and no sidebar entry.
            excludeActiveOn: ["/screens/archive"],
          }),
          breadcrumb: "Screens",
          breadcrumbKey: { ns: "screens", key: "page.title" },
          search: search(
            "Screens",
            "Pair and monitor signage players",
            "/screens",
            ["players", "devices", "fleet"],
          ),
        },
        children: [
          {
            element: <ScreensWorkspacePage />,
            children: [
              {
                index: true,
                element: <ScreensPage />,
                handle: { fullPageCapture: true },
              },
              {
                path: "archive",
                element: <ArchivedScreensPage />,
                handle: {
                  breadcrumb: "Archive",
                  breadcrumbKey: { ns: "screens", key: "page.archiveTab" },
                  search: search(
                    "Screen archive",
                    "Review players whose pairings were revoked",
                    "/screens/archive",
                    ["revoked", "archived", "players", "devices"],
                  ),
                },
              },
              {
                path: "add",
                element: <ScreensPairRoute guided />,
                handle: {
                  breadcrumb: "Add screen",
                  breadcrumbKey: { ns: "screens", key: "setup.title" },
                  capabilities: ["screen.pair"],
                },
              },
              {
                path: "setup",
                element: <ScreensPairRoute phoneSetup />,
                handle: {
                  breadcrumb: "Pair screen",
                  breadcrumbKey: { ns: "screens", key: "page.pairScreen" },
                  capabilities: ["screen.pair"],
                },
              },
              {
                path: "pair",
                element: <ScreensPairRoute />,
                handle: {
                  breadcrumb: "Pair screen",
                  breadcrumbKey: { ns: "screens", key: "page.pairScreen" },
                  capabilities: ["screen.pair"],
                },
              },
              {
                path: "pair/:code",
                element: <ScreensPairRoute />,
                handle: {
                  breadcrumb: "Pair screen",
                  breadcrumbKey: { ns: "screens", key: "page.pairScreen" },
                  capabilities: ["screen.pair"],
                },
              },
              {
                path: "pair/request/:requestId",
                element: <ScreensPairRoute />,
                handle: {
                  breadcrumb: "Pair screen",
                  breadcrumbKey: { ns: "screens", key: "page.pairScreen" },
                  capabilities: ["screen.pair"],
                },
              },
            ],
          },
          {
            path: "bulk",
            element: <FleetBulkPage />,
            handle: {
              breadcrumb: "Bulk changes",
              breadcrumbKey: { ns: "screens", key: "bulk.title" },
              capabilities: ["screen.manage"],
              search: search(
                "Bulk changes",
                "Apply one change to many screens with a preview",
                "/screens/bulk",
                ["fleet", "bulk", "assign"],
              ),
            },
          },
          {
            path: ":id",
            element: <ScreenDetailWithPreviewPage />,
            handle: {
              breadcrumb: "Screen",
              resource: "screen",
              fullPageCapture: true,
            },
          },
        ],
      },
      {
        path: "groups",
        handle: {
          capabilities: ["screen.read"],
          navigation: destination({
            id: "groups",
            group: "screens",
            labelKey: "items.displayGroups",
            icon: "groups",
            order: 20,
          }),
          breadcrumb: "Display Groups",
          breadcrumbKey: { ns: "navigation", key: "items.displayGroups" },
          search: search(
            "Display Groups",
            "Keep multiple screens playing in lockstep",
            "/groups",
            ["screen groups", "synchronized playback", "mirror", "span"],
          ),
        },
        children: [
          { index: true, element: <DisplayGroupsPage /> },
          {
            path: ":id",
            element: <DisplayGroupDetailPage />,
            handle: { breadcrumb: "Display Group", resource: "screen-group" },
          },
        ],
      },
      {
        path: "assets",
        element: <ContentPage />,
        handle: {
          capabilities: ["media.read"],
          navigation: destination({
            id: "media",
            group: "content",
            labelKey: "items.media",
            icon: "media",
            order: 10,
            mobilePlacement: "primary",
          }),
          breadcrumb: "Media",
          breadcrumbKey: { ns: "navigation", key: "items.media" },
          search: search(
            "Content: Media",
            "Browse uploaded images, videos, and website content",
            "/assets",
            ["content", "uploads", "library", "media"],
          ),
        },
      },
      { path: "content", element: <Navigate to="/assets" replace /> },
      {
        path: "presentations",
        element: <Navigate to="/playlists" replace />,
      },
      {
        path: "widgets",
        handle: {
          capabilities: ["widget.read"],
          navigation: destination({
            id: "widgets",
            group: "content",
            labelKey: "items.widgets",
            icon: "widgets",
            order: 20,
          }),
          breadcrumb: "Widgets",
          breadcrumbKey: { ns: "navigation", key: "items.widgets" },
          search: search(
            "Content: Widgets",
            "Manage reusable dynamic signage content",
            "/widgets",
            ["content"],
          ),
        },
        children: [
          { index: true, element: <WidgetsPage /> },
          {
            path: "new",
            element: <WidgetEditorPage />,
            handle: {
              breadcrumb: "Create widget",
              breadcrumbKey: {
                ns: "content",
                key: "picker.dialog.createWidget",
              },
              capabilities: ["widget.edit"],
            },
          },
          {
            path: "new/:provider",
            element: <WidgetEditorPage />,
            handle: {
              breadcrumb: "Create widget",
              breadcrumbKey: {
                ns: "content",
                key: "picker.dialog.createWidget",
              },
              immersiveEditor: true,
              capabilities: ["widget.edit"],
            },
          },
          {
            path: ":id",
            element: <WidgetEditorPage />,
            handle: {
              breadcrumb: "Widget",
              resource: "widget",
              immersiveEditor: true,
            },
          },
        ],
      },
      {
        path: "data-sources",
        handle: {
          capabilities: ["datasource.read"],
          navigation: destination({
            id: "data-sources",
            group: "content",
            labelKey: "items.dataSources",
            icon: "data",
            order: 30,
          }),
          breadcrumb: "Data Sources",
          breadcrumbKey: { ns: "navigation", key: "items.dataSources" },
          search: search(
            "Content: Data",
            "Manage reusable data connections",
            "/data-sources",
            ["feeds", "integrations", "content", "data sources"],
          ),
        },
        children: [
          { index: true, element: <DataSourcesPage /> },
          {
            path: "new",
            element: <DataSourceEditorPage />,
            handle: {
              breadcrumb: "Create data source",
              capabilities: ["datasource.edit"],
            },
          },
          {
            path: "new/:provider",
            element: <DataSourceEditorPage />,
            handle: {
              breadcrumb: "Create data source",
              immersiveEditor: true,
              capabilities: ["datasource.edit"],
            },
          },
          {
            path: ":id",
            element: <DataSourceEditorPage />,
            handle: {
              breadcrumb: "Data source",
              resource: "data-source",
              immersiveEditor: true,
            },
          },
        ],
      },
      {
        path: "content-review",
        handle: {
          capabilities: [
            "content.review",
            "playlist.edit",
            "layout.edit",
            "campaign.edit",
          ],
          breadcrumb: "Content review",
          breadcrumbKey: { ns: "review", key: "contentReview.title" },
          search: search(
            "Content review",
            "Approve content before it reaches a screen",
            "/content-review",
            ["approval", "review", "publish"],
          ),
        },
        children: [
          { index: true, element: <ContentReviewPage /> },
          {
            path: "submissions",
            element: <ContentSubmissionInboxPage />,
            handle: { breadcrumb: "Submissions" },
          },
        ],
      },
      {
        path: "playlists",
        handle: {
          capabilities: ["playlist.read"],
          navigation: destination({
            id: "playlists",
            group: "presentations",
            labelKey: "items.playlists",
            icon: "playlists",
            order: 10,
          }),
          breadcrumb: "Playlists",
          breadcrumbKey: { ns: "navigation", key: "items.playlists" },
          search: search(
            "Presentations: Playlists",
            "Build ordered fullscreen playback",
            "/playlists",
            ["presentations"],
          ),
        },
        children: [
          { index: true, element: <PlaylistLibraryPage /> },
          {
            path: ":id",
            element: <PlaylistEditorPage />,
            handle: { breadcrumb: "Playlist", resource: "playlist" },
          },
        ],
      },
      {
        path: "layouts",
        handle: {
          capabilities: ["layout.read"],
          navigation: destination({
            id: "layouts",
            group: "presentations",
            labelKey: "items.layouts",
            icon: "layouts",
            order: 20,
          }),
          breadcrumb: "Layouts",
          breadcrumbKey: { ns: "navigation", key: "items.layouts" },
          search: search(
            "Presentations: Layouts",
            "Arrange content on a presentation canvas",
            "/layouts",
            ["presentations"],
          ),
        },
        children: [
          { index: true, element: <LayoutsPage /> },
          {
            path: "templates",
            element: <LayoutTemplatesPage />,
            handle: {
              capabilities: ["layout.edit"],
              breadcrumb: "Templates",
              breadcrumbKey: { ns: "layouts", key: "templates.title" },
              search: search(
                "Presentations: Layout templates",
                "Start a Layout from a finished design",
                "/layouts/templates",
                ["presentations", "template", "menu", "notice", "sign"],
              ),
            },
          },
          {
            path: ":id",
            element: <LayoutEditorPage />,
            handle: {
              breadcrumb: "Layout",
              resource: "layout",
              immersiveEditor: true,
            },
          },
        ],
      },
      {
        path: "campaigns",
        handle: {
          capabilities: ["campaign.read"],
          navigation: destination({
            id: "campaigns",
            group: "presentations",
            labelKey: "items.campaigns",
            icon: "campaigns",
            order: 30,
          }),
          breadcrumb: "Campaigns",
          breadcrumbKey: { ns: "navigation", key: "items.campaigns" },
          search: search(
            "Presentations: Campaigns",
            "Coordinate reviewed releases across screens and groups",
            "/campaigns",
            ["presentations", "release", "publish", "deployment"],
          ),
        },
        children: [
          { index: true, element: <CampaignsPage /> },
          {
            path: ":id",
            element: <CampaignsPage />,
            handle: { breadcrumb: "Campaign", resource: "campaign" },
          },
        ],
      },
      {
        path: "schedules",
        handle: {
          capabilities: ["schedule.read"],
          navigation: destination({
            id: "schedules",
            group: "operations",
            labelKey: "items.schedules",
            icon: "schedules",
            order: 10,
          }),
          breadcrumb: "Schedules",
          breadcrumbKey: { ns: "navigation", key: "items.schedules" },
          search: search(
            "Schedules",
            "Deploy content to screens at the right time",
            "/schedules",
          ),
        },
        children: [
          { index: true, element: <SchedulesPage /> },
          {
            path: "new",
            element: <ScheduleEditorPage />,
            handle: {
              breadcrumb: "Create schedule",
              breadcrumbKey: { ns: "schedules", key: "editor.header.create" },
              immersiveEditor: true,
              capabilities: ["schedule.edit"],
            },
          },
          {
            path: ":id",
            element: <ScheduleEditorPage />,
            handle: {
              breadcrumb: "Schedule",
              resource: "schedule",
              immersiveEditor: true,
            },
          },
        ],
      },
      {
        path: "plugins",
        handle: {
          capabilities: ["plugins.use"],
          navigation: destination({
            id: "plugins",
            group: "operations",
            labelKey: "items.plugins",
            icon: "plugins",
            order: 20,
          }),
          breadcrumb: "Plugins",
          breadcrumbKey: { ns: "navigation", key: "items.plugins" },
          search: search(
            "Plugins",
            "Add and manage optional Tilecast features",
            "/plugins",
            ["add plugin", "integrations", "player features"],
          ),
        },
        children: [
          {
            // The Installed and Explore workspace. Plugin management pages
            // below stay outside the tabbed layout.
            element: <PluginsLayout />,
            children: [
              { index: true, element: <PluginsPage /> },
              {
                path: "store",
                element: <PluginStorePage />,
                handle: {
                  breadcrumb: "Explore",
                  breadcrumbKey: { ns: "plugins", key: "tabs.explore" },
                  search: search(
                    "Plugins: Explore",
                    "Browse optional Tilecast plugins and integrations",
                    "/plugins/store",
                    ["add plugin", "plugin store", "integrations"],
                  ),
                },
              },
              {
                path: "store/:id",
                element: <PluginStoreDetailPage />,
                handle: {
                  breadcrumb: "Plugin",
                  // The detail page caches the full store entry; the
                  // breadcrumb caches the plugin it names under its own key.
                  resource: {
                    queryKey: (id: string) =>
                      ["plugin-store-entry-name", id] as const,
                    load: (id: string) =>
                      api
                        .pluginStoreEntry(id)
                        .then(
                          (entry) =>
                            entry.plugin ?? entry.marketplace ?? entry.custom,
                        ),
                  },
                },
              },
            ],
          },
          // An installed package's host-owned settings and connections
          // (manifest version 5), outside the tabbed layout like a plugin's
          // own pages.
          {
            path: "store/:id/settings",
            element: <PackageHostedPage page="settings" />,
            handle: { breadcrumb: "Settings" },
          },
          {
            path: "store/:id/connections",
            element: <PackageHostedPage page="connections" />,
            handle: { breadcrumb: "Connections" },
          },
          {
            path: "store/:id/connections/new",
            element: <PackageHostedPage page="connection" />,
            handle: { breadcrumb: "New connection" },
          },
          {
            path: "store/:id/connections/:connectionId",
            element: <PackageHostedPage page="connection" />,
            handle: { breadcrumb: "Connection" },
          },
          {
            path: "store/:id/feeds",
            element: <PackageHostedPage page="feeds" />,
            handle: { breadcrumb: "Feeds" },
          },
          {
            path: "store/:id/feeds/:datasetId",
            element: <PackageHostedPage page="feed" />,
            handle: { breadcrumb: "Records" },
          },
          // Dependency Graph is a system tool, not a plugin. The old address
          // keeps working for bookmarks for at least one release.
          {
            path: "dependency-graph",
            element: <Navigate to="/settings/dependency-graph" replace />,
          },
          // Routes contributed by plugins/*/studio, discovered at build time.
          ...pluginRouteObjects(),
        ],
      },
      { path: "users", element: <Navigate to="/settings/users" replace /> },
      // Plugin-owned routes inside the authenticated chrome, discovered at
      // build time.
      ...pluginStandaloneRouteObjects({ topLevel: false }),
      {
        path: "activity",
        element: <ActivityPage />,
        handle: {
          capabilities: ["activity.read"],
          navigation: destination({
            id: "activity",
            group: "secondary",
            labelKey: "items.activity",
            icon: "activity",
            order: 100,
          }),
          breadcrumb: "Activity",
          breadcrumbKey: { ns: "navigation", key: "items.activity" },
          fullPageCapture: true,
          search: search(
            "Activity",
            "Review recent system and playback events",
            "/activity",
            ["monitor", "events"],
          ),
        },
      },
      {
        path: "account",
        element: <MyAccountPage />,
        handle: {
          breadcrumb: "My Account",
          breadcrumbRedirects: true,
          breadcrumbKey: { ns: "account", key: "myAccount.title" },
          search: search(
            "My Account",
            "Manage your profile and preferences",
            "/account/preferences",
            ["preferences", "theme", "appearance", "density", "language"],
          ),
        },
        children: [
          { index: true, element: <AccountIndexRedirect /> },
          {
            path: "preferences",
            element: <PreferencesPage />,
            handle: {
              breadcrumb: "Preferences",
              breadcrumbKey: {
                ns: "account",
                key: "myAccount.sections.preferences.title",
              },
            },
          },
          {
            path: "security",
            element: <SecurityPage />,
            handle: {
              breadcrumb: "Sign-in security",
              breadcrumbKey: {
                ns: "account",
                key: "myAccount.sections.security.title",
              },
              search: search(
                "Sign-in security",
                "Manage authenticators, passkeys, recovery codes, and account tokens",
                "/account/security",
                [
                  "security",
                  "mfa",
                  "2fa",
                  "passkey",
                  "authenticator",
                  "recovery",
                  "oauth",
                  "personal access token",
                  "pat",
                ],
              ),
            },
          },
        ],
      },
      {
        path: "oauth/approve",
        element: <OAuthApprovalPage />,
        handle: {
          breadcrumb: "Authorize access",
          search: search(
            "Authorize access",
            "Approve a loopback operator such as the Tilecast CLI",
            "/oauth/approve",
            ["oauth", "cli", "authorize", "grant", "token"],
          ),
        },
      },
      {
        path: "preferences",
        element: <Navigate to="/account/preferences" replace />,
      },
      {
        path: "security",
        element: <Navigate to="/account/security" replace />,
      },
      {
        path: "settings",
        handle: {
          capabilities: settingsCapabilities,
          navigation: destination({
            id: "settings",
            group: "secondary",
            labelKey: "items.settings",
            icon: "settings",
            order: 900,
          }),
          breadcrumb: "Settings",
          breadcrumbKey: { ns: "navigation", key: "items.settings" },
          search: search(
            "Settings",
            "Configure this Tilecast installation",
            "/settings/general",
          ),
        },
        children: [
          { index: true, element: <SettingsPage /> },
          ...settingsItems.map((item) => {
            const entry = settingsSearch[item.id];
            return {
              path: item.path,
              element: <SettingsPage />,
              handle: {
                breadcrumb: item.label,
                breadcrumbKey: { ns: "settings", key: item.labelKey },
                capabilities: item.capabilities,
                fullPageCapture: item.fullPageCapture,
                search: {
                  ...search(
                    item.label,
                    `${item.label} settings`,
                    `/settings/${item.path}`,
                    ["settings", ...(entry?.keywords ?? [])],
                  ),
                  descriptionKey:
                    entry?.descriptionKey ??
                    "palette.settingsSearch.sectionFallback",
                  descriptionValues: entry ? undefined : { label: item.label },
                },
              },
            };
          }),
          {
            path: "preferences",
            element: <Navigate to="/account/preferences" replace />,
          },
          { path: "*", element: <SettingsIndexRedirect /> },
        ],
      },
    ],
  },
  // Plugin-owned top-level routes with their own shell, discovered at
  // build time.
  ...pluginStandaloneRouteObjects({ topLevel: true }),
  { path: "*", element: <Navigate to="/" replace /> },
];

// Only these Studio workflows can open on the public site, including via pasted hashes.
export const studioRoutes: RouteObject[] = __PUBLIC_DEMO__
  ? [
      ...applicationRoutes.filter((route) =>
        route.path?.endsWith("/:id/preview"),
      ),
      {
        path: "/",
        element: <DashboardShell />,
        children: [
          { index: true, element: <Navigate to="/playlists" replace /> },
          ...applicationRoutes
            .find((route) => route.path === "/")!
            .children!.filter((route) =>
              [
                "screens",
                "groups",
                "assets",
                "playlists",
                "layouts",
                "schedules",
                "widgets",
                "data-sources",
              ].includes(route.path ?? ""),
            )
            .map((route): RouteObject =>
              route.path === "screens"
                ? {
                    path: "screens",
                    handle: route.handle,
                    children: [
                      { index: true, element: <ScreensPage /> },
                      {
                        path: ":id",
                        element: <ScreenDetailWithPreviewPage />,
                        handle: { breadcrumb: "Screen", resource: "screen" },
                      },
                    ],
                  }
                : route,
            ),
        ],
      },
      { path: "*", element: <Navigate to="/playlists" replace /> },
    ]
  : applicationRoutes;

// A plugin must never shadow a core Studio route. The check runs on the
// composed tree, so it covers standalone and management routes wherever
// they mount; a collision fails the shell loudly instead of silently
// overriding Studio.
assertStudioRouteCollisions(studioRoutes);

function StandaloneRouteTitle({ pathname }: { pathname: string }) {
  // Standalone plugin pages can be public. Do not fetch management resources
  // just to name a tab.
  const breadcrumbs = useBreadcrumbs(studioRoutes, pathname, false);
  useDocumentTitle(formatStudioTitle(breadcrumbs.at(-1)?.label));
  return null;
}

function RoutedApp() {
  const page = useRoutes(studioRoutes);
  const { pathname } = useLocation();
  const rootPath = matchRoutes(studioRoutes, pathname)?.[0]?.route.path;
  // Studio chrome and the standalone preview pages own their own titles.
  const standalone =
    rootPath !== "/" &&
    rootPath !== PRESENTATION_ROOT &&
    !rootPath?.endsWith("/:id/preview");
  return (
    <>
      {standalone && <StandaloneRouteTitle pathname={pathname} />}
      {page}
    </>
  );
}

export function App() {
  return (
    <NativeHostProvider>
      <NativeAuthLifecycle />
      <NativePresentationNavigation />
      <NativeMediaIntakeRefresh />
      <StudioRoutesProvider routes={studioRoutes}>
        <RoutedApp />
      </StudioRoutesProvider>
      <Toaster />
    </NativeHostProvider>
  );
}
