import { Suspense, useEffect, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { useQuery } from "@tanstack/react-query";
import { Outlet, useLocation, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { useStudioViewport } from "../navigation/useStudioViewport";
import { RouteAccessGate } from "../navigation/RouteAccessGate";
import { accountQueries } from "@/data/account";
import type { User } from "@/api/types";
import { useAuth } from "@/auth/AuthProvider";
import { authReturnTo, isPhoneSetupPath } from "@/auth/returnTo";
import { AppSidebar } from "@/components/studio/AppSidebar";
import { ThemeProvider } from "@/components/studio/ThemeProvider";
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import { RouteErrorBoundary } from "@/components/RouteErrorBoundary";
import { DemoModeBanner } from "@/components/DemoModeBanner";
import { StudioTopbar } from "@/components/StudioTopbar";
import { EditorHeaderProvider } from "@/components/studio/EditorHeaderSlots";
import { WidgetSnapshotQueue } from "@/components/content/widget-editor/WidgetSnapshotQueue";
import { MosaicPrompt } from "@/mosaic/MosaicPrompt";
import {
  StudioNavigationProvider,
  useStudioNavigation,
} from "@/navigation/studioNavigation";
import { useNativeNavigation } from "@/native-host/useNativeNavigation";
import { useNativeHost } from "@/native-host/NativeHostProvider";
import { useNativeFullPageCapture } from "@/native-host/useNativeFullPageCapture";
import { useCurrentResource } from "@/navigation/useBreadcrumbs";
import {
  isImmersiveEditorRoute,
  useStudioRoutes,
} from "@/navigation/studioRoutes";
import {
  LANGUAGE_PREFERENCE_KEY,
  applyLanguagePreference,
  isLanguagePreference,
} from "@/i18n";
import { ContextualGuidance } from "../guidance/ContextualGuidance";
import { OperationsDashboard } from "./OperationsDashboard";
import { EnrollmentWizard } from "./EnrollmentWizard";

const sidebarOpenKey = "tilecast.sidebar.open";
const sidebarModeKey = "tilecast.sidebar.mode";
type SidebarMode = "expanded" | "compact" | "hidden";
const legacySidebarCompactKey = "tilecast.sidebar.compact";
const appearanceKey = "tilecast.appearance";

function readSidebarMode(): SidebarMode {
  try {
    const mode = window.localStorage.getItem(sidebarModeKey);
    if (mode === "expanded" || mode === "compact" || mode === "hidden")
      return mode;
    const saved = window.localStorage.getItem(sidebarOpenKey);
    if (saved === "false") return "hidden";
    if (saved === "true") return "expanded";
    return window.localStorage.getItem(legacySidebarCompactKey) === "true"
      ? "compact"
      : "expanded";
  } catch {
    return "expanded";
  }
}

function readAppearance() {
  try {
    const value = window.localStorage.getItem(appearanceKey);
    return value === "light" || value === "dark" || value === "system"
      ? value
      : "system";
  } catch {
    return "system";
  }
}

/**
 * Studio's appearance, density, and motion from the account's saved
 * preferences, falling back to the appearance cached in this browser. Every
 * signed-in Studio surface uses it, so a native presentation looks like the
 * page that opened it.
 */
export function studioTheme(values: Record<string, unknown> | undefined) {
  const appearance =
    typeof values?.["preference.appearance"] === "string"
      ? String(values["preference.appearance"])
      : readAppearance();
  const density =
    typeof values?.["preference.density"] === "string"
      ? String(values["preference.density"])
      : "comfortable";
  return {
    appearance,
    density,
    reducedMotion: Boolean(values?.["preference.reduced_motion"]),
  };
}

export function DashboardShell() {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarMode, setSidebarMode] = useState(readSidebarMode);
  // Enrollment is latched because confirming the first factor clears the session
  // flag before the wizard finishes offering recovery codes and passkeys.
  const [enrolling, setEnrolling] = useState(false);
  const enrollmentFinished = useRef(false);
  const preferences = useQuery({
    ...accountQueries.preferences(),
    enabled: Boolean(auth.status?.authenticated),
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(sidebarModeKey, sidebarMode);
    } catch {
      // The built-in sidebar still works when browser storage is unavailable.
    }
  }, [sidebarMode]);
  const serverAppearance =
    typeof preferences.data?.values?.["preference.appearance"] === "string"
      ? String(preferences.data.values["preference.appearance"])
      : null;
  useEffect(() => {
    // Keep the first-paint bootstrap value in sync with the resolved server
    // preference so reloads do not briefly flash a stale local appearance.
    if (!serverAppearance) return;
    try {
      if (window.localStorage.getItem(appearanceKey) !== serverAppearance) {
        window.localStorage.setItem(appearanceKey, serverAppearance);
      }
    } catch {
      // Preference state remains available from the server when storage is disabled.
    }
  }, [serverAppearance]);
  const serverLanguage = preferences.data?.values?.[LANGUAGE_PREFERENCE_KEY];
  useEffect(() => {
    // The cached value chose the starting language; the account's saved
    // preference is authoritative once it arrives.
    if (isLanguagePreference(serverLanguage)) {
      applyLanguagePreference(serverLanguage);
    }
  }, [serverLanguage]);
  useEffect(() => {
    if (!auth.isLoading && !auth.status?.authenticated) {
      const returnTo = authReturnTo({
        pathname: location.pathname,
        search: location.search,
        hash: location.hash,
      });
      void navigate(
        auth.status?.setupRequired
          ? "/setup"
          : `/login?returnTo=${encodeURIComponent(returnTo)}${isPhoneSetupPath(location.pathname) ? location.hash : ""}`,
        { replace: true },
      );
    }
  }, [
    auth.isLoading,
    auth.status,
    navigate,
    location.pathname,
    location.search,
    location.hash,
  ]);
  useEffect(() => {
    if (auth.status?.mfaEnrollmentRequired && !enrollmentFinished.current) {
      setEnrolling(true);
    }
  }, [auth.status?.mfaEnrollmentRequired]);

  if (auth.isLoading)
    return (
      <div className="mx-auto max-w-5xl p-6">
        <StudioPageLoading />
      </div>
    );
  if (!auth.status?.authenticated) return null;
  if (enrolling) {
    return (
      <EnrollmentWizard
        onFinish={() => {
          enrollmentFinished.current = true;
          setEnrolling(false);
        }}
      />
    );
  }

  const user = auth.status.user;
  if (!user) return null;

  return (
    <ThemeProvider {...studioTheme(preferences.data?.values)}>
      <StudioNavigationProvider>
        <StudioChrome
          user={user}
          sidebarMode={sidebarMode}
          onSidebarModeChange={setSidebarMode}
        />
      </StudioNavigationProvider>
    </ThemeProvider>
  );
}

/**
 * The authenticated Studio chrome. A native host that negotiated native
 * navigation replaces only the sidebar: the topbar, breadcrumbs, search,
 * notifications, editor headers, and every page stay here.
 */
function StudioChrome({
  user,
  sidebarMode,
  onSidebarModeChange,
}: {
  user: User;
  sidebarMode: SidebarMode;
  onSidebarModeChange: (mode: SidebarMode) => void;
}) {
  const auth = useAuth();
  const location = useLocation();
  const navigation = useStudioNavigation();
  const routes = useStudioRoutes();
  const nativeHost = useNativeHost();
  // The resource the page shows, for a host's Handoff, Quick Notes, and
  // on-device search. Read only when the host asks for it.
  const resource = useCurrentResource(
    routes,
    location.pathname,
    nativeHost.capabilities.resourceContext === true,
  );
  const hosted = useNativeNavigation(navigation, resource) !== "browser";
  // Immersive editors (Layouts, Widgets) are full-bleed workspaces with one
  // merged header; their routes say so in their handle.
  const editorRoute = isImmersiveEditorRoute(routes, location.pathname);
  const signOut = () => void auth.logout();
  const { t } = useTranslation("navigation");
  const viewport = useStudioViewport(editorRoute);
  useNativeFullPageCapture(routes, location.pathname, viewport);

  return (
    <SidebarProvider
      className="h-dvh min-h-0 overflow-hidden"
      open={sidebarMode === "expanded"}
      onOpenChange={(open) =>
        onSidebarModeChange(open ? "expanded" : "compact")
      }
      shortcutsEnabled={!hosted}
    >
      <a
        href="#studio-content"
        className="sr-only focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-[70] focus:rounded-md focus:bg-background focus:p-3 focus:ring-2 focus:ring-ring"
        onClick={(event) => {
          event.preventDefault();
          viewport.current?.focus();
        }}
      >
        {t("header.skipContent")}
      </a>
      {hosted ? null : (
        <AppSidebar
          user={user}
          collapseMode={sidebarMode === "hidden" ? "offcanvas" : "icon"}
          onSignOut={signOut}
          signOutDisabled={auth.isSubmitting}
        />
      )}
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <EditorHeaderProvider>
          {auth.status?.demoMode && !editorRoute ? <DemoModeBanner /> : null}
          <StudioTopbar
            user={user}
            csrfToken={auth.status?.csrfToken}
            editor={editorRoute}
            demoMode={Boolean(auth.status?.demoMode)}
            nativeNavigation={hosted}
            sidebarMode={sidebarMode}
            onSidebarModeChange={onSidebarModeChange}
            onSignOut={signOut}
            signOutDisabled={auth.isSubmitting}
          />
          <div
            id="studio-content"
            ref={viewport}
            tabIndex={-1}
            data-slot={editorRoute ? "studio-editor" : "studio-page"}
            className={
              editorRoute
                ? "min-h-0 flex-1 overflow-auto outline-none"
                : "min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 py-5 outline-none [scrollbar-gutter:stable] md:px-7 md:py-6"
            }
          >
            <RouteErrorBoundary
              // Settings sections are one page: it holds unsaved drafts that
              // a move between sections must not discard.
              key={
                location.pathname.startsWith("/settings")
                  ? "/settings"
                  : location.pathname
              }
              resetKey={location.pathname}
            >
              <RouteAccessGate>
                {!editorRoute && <ContextualGuidance />}
                <Suspense fallback={<StudioPageLoading />}>
                  <Outlet />
                </Suspense>
              </RouteAccessGate>
            </RouteErrorBoundary>
          </div>
          {/* Saved Widgets capture their thumbnails here, outside any one
              route, so leaving the editor never cancels a capture. */}
          <WidgetSnapshotQueue />
          <MosaicPrompt suppressed={editorRoute} />
        </EditorHeaderProvider>
      </SidebarInset>
    </SidebarProvider>
  );
}

export function FoundationPage() {
  return <OperationsDashboard />;
}

/** Shared neutral fallback for shell startup and lazy Studio destinations. */
function StudioPageLoading() {
  const { t } = useTranslation("common");
  return (
    <div
      role="status"
      aria-label={t("a11y.loading")}
      data-slot="studio-page-loading"
      className="grid min-w-0 gap-5"
    >
      <div className="grid gap-2">
        <Skeleton className="h-7 w-44 max-w-full" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <div className="grid gap-3">
        {Array.from({ length: 3 }, (_, index) => (
          <Skeleton key={index} className="h-20 w-full rounded-xl" />
        ))}
      </div>
    </div>
  );
}
