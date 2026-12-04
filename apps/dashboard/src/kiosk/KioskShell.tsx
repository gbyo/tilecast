import { useEffect, useMemo, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  Navigate,
  useNavigate,
  useRoutes,
  type RouteObject,
} from "react-router";
import { ApiError, setKioskRequestRewrite } from "../api/client";
import { Brand } from "../components/Brand";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../components/ui/empty";
import { Spinner } from "../components/ui/spinner";
import { studioPlugins } from "../plugin-host/discovery";
import {
  StudioSessionProvider,
  type StudioSession,
} from "../plugin-host/session";
import { kioskDeviceClient, kioskSessionKey, type KioskView } from "./api";

/** How often the shell asks whether the kiosk is still enrolled. */
const sessionInterval = 60_000;

/**
 * The page an enrolled kiosk shows, at /kiosk. It renders the plugin's kiosk
 * page with a kiosk session instead of a signed-in person, and sends the
 * page's requests for plugin routes to the kiosk routes. A revoked, expired,
 * or moved kiosk goes back to enrollment.
 */
export function KioskShell() {
  const session = useQuery({
    queryKey: kioskSessionKey,
    queryFn: kioskDeviceClient.session,
    retry: false,
    refetchInterval: sessionInterval,
    refetchIntervalInBackground: true,
  });
  if (session.isPending)
    return (
      <Centered>
        <Spinner />
      </Centered>
    );
  if (session.error instanceof ApiError && session.error.status === 401)
    return <Navigate to="/kiosk/enroll" replace />;
  if (!session.data) return <Unavailable />;
  return <KioskPage key={`${session.data.id}:${session.data.csrfToken}`} view={session.data} />;
}

/** The children of the plugin's standalone route for this kiosk page. */
function kioskRoutes(view: KioskView): RouteObject[] | undefined {
  const plugin = studioPlugins().find((item) => item.id === view.pluginId);
  return plugin?.definition.standaloneRoutes?.find(
    (route) => route.kiosk && route.path === view.route,
  )?.children;
}

function KioskPage({ view }: { view: KioskView }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const routes = useMemo(() => kioskRoutes(view), [view]);
  const [pluginQueryClient] = useState(() => new QueryClient());
  // Plugin requests must reach the kiosk routes before the page's first
  // query runs, so the page renders only once the rewrite is in place.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const manifest = studioPlugins().find((item) => item.id === view.pluginId)?.manifest;
    const basePaths = manifest?.api?.basePaths ?? [];
    const remove = setKioskRequestRewrite((path) =>
      basePaths.some((base) => path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}?`))
        ? `/kiosk${path}`
        : path,
    );
    setReady(true);
    return () => {
      remove();
      setReady(false);
    };
  }, [view.pluginId]);
  const session = useMemo<StudioSession>(
    () => ({
      csrfToken: view.csrfToken,
      canManage: false,
      capabilities: view.capabilities,
      can: (capability) => view.capabilities.includes(capability),
      authenticated: true,
      setupRequired: false,
      isLoading: false,
      isSubmitting: false,
      logout: async () => {
        await kioskDeviceClient.signOut(view.csrfToken);
        queryClient.removeQueries({ queryKey: kioskSessionKey });
        void navigate("/kiosk/enroll", { replace: true });
      },
      kiosk: {
        id: view.id,
        name: view.name,
        pageId: view.pageId,
        ...(view.instanceId ? { instanceId: view.instanceId } : {}),
      },
    }),
    [navigate, queryClient, view],
  );
  const element = useRoutes(routes ?? []);
  if (!routes) return <Unavailable />;
  if (!ready) return null;
  return (
    <QueryClientProvider client={pluginQueryClient}>
      <StudioSessionProvider session={session}>{element}</StudioSessionProvider>
    </QueryClientProvider>
  );
}

function Unavailable() {
  const { t } = useTranslation("plugins");
  return (
    <Centered>
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{t("kiosks.shell.unavailableTitle")}</EmptyTitle>
          <EmptyDescription>
            {t("kiosks.shell.unavailableDescription")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </Centered>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted p-6">
      <Brand compact />
      {children}
    </main>
  );
}
