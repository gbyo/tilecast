import { useCallback, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { MoreHorizontal, RefreshCw, Rocket, Upload } from "lucide-react";
import { api } from "../../api/client";
import type {
  PlayerRelease,
  PlayerReleaseList,
  Screen,
  ScreenGroup,
  UpdateDeployment,
  AuthStatus,
} from "../../api/types";
import { useAuth } from "../../auth/AuthProvider";
import { apiErrorMessage } from "../../i18n";
import { screenQueries } from "../../data/screens";
import { playerUpdateQueries } from "../../data/playerUpdates";
import { FleetUpdateOverview } from "./FleetUpdateOverview";
import {
  releaseUpdateTab,
  screenUpdateTab,
  type UpdateFamilyTab,
} from "../../playerPlatform";
import {
  presentationPath,
  useOpenNativePresentation,
  useOpenNativeWorkflow,
} from "../../native-presentation/openNativePresentation";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "../../components/ui/dropdown-menu";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "../../components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Spinner } from "../../components/ui/spinner";
import { toast } from "../../components/ui/toast";
import { DeploymentList } from "./DeploymentList";
import { DeployUpdateSheet } from "./DeployUpdateSheet";
import { ReleaseLibrary } from "./ReleaseLibrary";
import { ReleaseSourceDialog } from "./ReleaseSourceDialog";
import { ReleaseUploadDialog } from "./ReleaseUploadDialog";
import { LoadingRows, UpdateDeploymentDetail } from "./UpdateDeploymentDetail";
import {
  deploymentNeedsAttention,
  families,
  familyLabel,
  relativeTime,
} from "./model";
import {
  screenUpdateMeaning,
  type ScreenFilter,
} from "../playerUpdateStates";
import { hasCapability } from "../../auth/capabilities";
type FamilyFilter = UpdateFamilyTab | "all";

export function PlayerUpdatesPanel(props: {
  owner: boolean;
  manageable: boolean;
}) {
  const [params] = useSearchParams();
  const value = params.get("platform");
  const family: FamilyFilter =
    value === "linux" ||
    value === "edge" ||
    value === "windows" ||
    value === "android"
      ? value
      : "all";
  // A URL change (including back/forward) discards every transient overlay and
  // draft. No target or artifact selection can cross a family boundary.
  return <PlayerUpdatesWorkspace key={family} family={family} {...props} />;
}
function PlayerUpdatesWorkspace({
  family,
  owner,
  manageable,
}: {
  family: FamilyFilter;
  owner: boolean;
  manageable: boolean;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const locationState: unknown = location.state;
  const selected =
    locationState &&
    typeof locationState === "object" &&
    "updateScreenIds" in locationState
      ? locationState.updateScreenIds
      : undefined;
  const selectedIds = Array.isArray(selected)
    ? new Set(selected.filter((id): id is string => typeof id === "string"))
    : undefined;
  const view =
    params.get("view") === "releases"
      ? "releases"
      : params.get("view") === "deployments"
        ? "deployments"
        : "overview";
  const auth = useAuth();
  const client = useQueryClient();
  const [draft, setDraft] = useState<{
    releaseId?: string;
    screenIds?: string[];
  }>();
  const [source, setSource] = useState(false);
  const [upload, setUpload] = useState<UpdateFamilyTab>();
  const [deploymentId, setDeploymentId] = useState<string>();
  const [deploymentFocus, setDeploymentFocus] = useState<ScreenFilter>("all");
  const openNative = useOpenNativePresentation();
  const openNativeWorkflow = useOpenNativeWorkflow();
  const openDeploy = (releaseId?: string, screenIds?: string[]) => {
    // Multi-screen review can contain hundreds of IDs; keep that draft local
    // instead of encoding an unbounded URL into the native bridge.
    if (screenIds && screenIds.length > 1) {
      setDraft({ releaseId, screenIds });
      return;
    }
    openNativeWorkflow(
      {
        path: presentationPath(
          "player-deploy",
          family,
          ...(releaseId ? [releaseId] : []),
          ...(screenIds ?? []),
        ),
        title: t("updates.panel.deployAction"),
        size: "full",
      },
      () => setDraft({ releaseId, screenIds }),
    );
  };
  const openSource = () => {
    openNativeWorkflow(
      {
        path: presentationPath("player-release-source"),
        title: t("updates.console.configureSource"),
        size: "compact",
      },
      () => setSource(true),
    );
  };
  const openUpload = (uploadFamily: UpdateFamilyTab) => {
    openNativeWorkflow(
      {
        path: presentationPath("player-release-upload", uploadFamily),
        title: t("updates.panel.uploadTitle", {
          platform: familyLabel(uploadFamily, t),
        }),
        size: "full",
      },
      () => setUpload(uploadFamily),
    );
  };
  const releases = useQuery(playerUpdateQueries.releases());
  const recommendations = useQuery({
    ...playerUpdateQueries.recommendations(),
    enabled: view === "overview" && !!releases.data,
  });
  const deployments = useQuery({
    queryKey: ["update-deployments"],
    queryFn: api.updateDeployments,
    refetchInterval: (q) =>
      q.state.data?.items.some(
        (d) => d.status === "active" || d.status === "paused",
      )
        ? 3_000
        : 15_000,
  });
  const screens = useQuery({
    ...screenQueries.list(),
    refetchInterval: 10_000,
  });
  const groups = useQuery({
    queryKey: ["screen-groups"],
    queryFn: () => api.screenGroups(),
  });
  const sync = useMutation({
    mutationFn: () => api.checkPlayerReleases(auth.status?.csrfToken ?? ""),
    onSuccess: async () => {
      toast.add({ title: t("updates.console.synced"), type: "success" });
      await client.invalidateQueries({ queryKey: ["player-releases"] });
      return client.invalidateQueries({
        queryKey: ["player-update-recommendations"],
      });
    },
  });
  function changeView(value: string) {
    const next = new URLSearchParams(params);
    if (value === "overview") next.delete("view");
    else next.set("view", value);
    setParams(next, { state: locationState });
  }
  const closeSource = useCallback(() => setSource(false), []);
  const releaseItems = (releases.data?.items ?? []).filter(
    (r) => family === "all" || releaseUpdateTab(r) === family,
  );
  const deploymentItems = (deployments.data?.items ?? []).filter(
    (d) => family === "all" || releaseUpdateTab(d) === family,
  );
  const familyScreens = (screens.data?.items ?? []).filter(
    (s) =>
      screenUpdateTab(s) !== undefined &&
      (family === "all" || screenUpdateTab(s) === family) &&
      (!selectedIds || selectedIds.has(s.id)),
  );
  const attentionElsewhere =
    family === "all"
      ? []
      : (deployments.data?.items ?? []).filter(
          (item) =>
            releaseUpdateTab(item) !== family && deploymentNeedsAttention(item),
        );
  async function showDeployment(
    id: string,
    name: string,
    focus: ScreenFilter = "all",
  ) {
    if (
      await openNative({
        path: `${presentationPath("update-deployment", id)}${focus === "attention" ? "?focus=attention" : ""}`,
        title: name,
        size: "full",
      })
    )
      return;
    setDeploymentFocus(focus);
    setDeploymentId(id);
  }
  const inventoryError = screens.error ?? groups.error;
  function changeFamily(value: string) {
    if (!value || value === family) return;
    const next = new URLSearchParams(params);
    if (value === "all") next.delete("platform");
    else next.set("platform", value);
    setParams(next, { state: locationState });
  }
  return (
    <div className="grid min-w-0 gap-6">
      {manageable && inventoryError && (
        <InventoryAlert
          error={inventoryError}
          onRetry={() => {
            void screens.refetch();
            void groups.refetch();
          }}
        />
      )}
      {attentionElsewhere.length > 0 && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
          <span>
            {t("updates.console.attentionElsewhere", {
              count: attentionElsewhere.length,
            })}
          </span>
          {families
            .filter((value) =>
              attentionElsewhere.some((item) => releaseUpdateTab(item) === value),
            )
            .map((value) => (
              <Button
                key={value}
                variant="outline"
                size="sm"
                onClick={() => changeFamily(value)}
              >
                {familyLabel(value, t)}
              </Button>
            ))}
        </div>
      )}
      <PlayerUpdatesTabs
        view={view}
        overview={
          <>
            {releases.data?.lastCheckedAt && (
              <p className="text-sm text-muted-foreground">
                {t("updates.console.checked", {
                  time: relativeTime(releases.data.lastCheckedAt, t),
                })}
              </p>
            )}
            {selectedIds && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-muted-foreground">
                  {t("updates.console.selectedCount", {
                    count: familyScreens.length,
                  })}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    void navigate(location.pathname + location.search, {
                      replace: true,
                      state: null,
                    })
                  }
                >
                  {t("updates.panel.clearSelection")}
                </Button>
              </div>
            )}
            {(releases.error || recommendations.error || screens.error) && (
              <InventoryAlert
                error={releases.error ?? recommendations.error ?? screens.error}
                onRetry={() => {
                  void releases.refetch();
                  void recommendations.refetch();
                  void screens.refetch();
                }}
              />
            )}
            {releases.data && !releases.data.manifestKeyConfigured && (
              <Alert variant="destructive">
                <AlertDescription>
                  {t("updates.console.trustedKeyMissing")}
                </AlertDescription>
              </Alert>
            )}
            {releases.data && recommendations.data && screens.data ? (
              <FleetUpdateOverview
                key={family}
                screens={familyScreens}
                releases={releaseItems}
                recommendations={recommendations.data.items}
                manageable={
                  manageable &&
                  !recommendations.isError &&
                  !screens.isError &&
                  !releases.isError
                }
                owner={owner}
                onReview={openDeploy}
                onOpenDeployment={(id) =>
                  void showDeployment(id, t("updates.deploymentTitle"))
                }
              />
            ) : !releases.isError &&
              !recommendations.isError &&
              !screens.isError ? (
              <LoadingRows />
            ) : null}
          </>
        }
        actions={
          <PlayerUpdateActions
            manageable={manageable}
            owner={owner}
            family={family}
            overview={view === "overview"}
            inventoryReady={!!screens.data && !!groups.data}
            syncPending={sync.isPending}
            onDeploy={() => openDeploy()}
            onSync={() => sync.mutate()}
            onUpload={openUpload}
            onConfigure={openSource}
          />
        }
        familySwitch={
          <PlayerFamilySwitch
            family={family}
            fleetCount={familyScreens.length}
            onChange={changeFamily}
          />
        }
        deploymentsPending={deployments.isPending}
        deploymentsError={deployments.error}
        deploymentsReady={!!deployments.data}
        deploymentItems={deploymentItems}
        releasesPending={releases.isPending}
        releasesError={releases.error}
        catalog={releases.data}
        releaseItems={releaseItems}
        owner={owner}
        manageable={manageable}
        syncFeedback={
          (sync.error || releases.data?.providerError) && (
            <Alert variant="destructive">
              <AlertTitle>{t("updates.panel.syncErrorTitle")}</AlertTitle>
              <AlertDescription>
                {sync.error
                  ? apiErrorMessage(sync.error)
                  : releases.data?.providerError}
                {owner && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={sync.isPending}
                    onClick={() => sync.mutate()}
                  >
                    {t("common:actions.retry")}
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )
        }
        onViewChange={changeView}
        onRetryDeployments={() => void deployments.refetch()}
        onRetryReleases={() => void releases.refetch()}
        onOpenDeployment={(item, focus) =>
          void showDeployment(item.id, item.versionName, focus)
        }
        onDeploy={openDeploy}
        onConfigure={openSource}
      />
      <PlayerUpdateOverlays
        draft={draft}
        source={source}
        upload={upload}
        deploymentId={deploymentId}
        deploymentFocus={deploymentFocus}
        owner={owner}
        manageable={manageable}
        releaseItems={releaseItems}
        catalog={releases.data}
        screens={screens.data?.items ?? []}
        groups={groups.data?.items ?? []}
        onCloseDraft={() => setDraft(undefined)}
        onCreated={(id) => {
          setDraft(undefined);
          changeView("deployments");
          void client.invalidateQueries({ queryKey: ["update-deployments"] });
          void showDeployment(id, t("updates.deploymentTitle"));
        }}
        onCloseSource={closeSource}
        onCloseUpload={() => setUpload(undefined)}
        onImported={() => {
          setUpload(undefined);
          changeView("releases");
        }}
        onCloseDeployment={() => setDeploymentId(undefined)}
      />
    </div>
  );
}

function PlayerUpdateActions({
  manageable,
  owner,
  inventoryReady,
  family,
  overview,
  syncPending,
  onDeploy,
  onSync,
  onUpload,
  onConfigure,
}: {
  manageable: boolean;
  owner: boolean;
  inventoryReady: boolean;
  family: FamilyFilter;
  overview: boolean;
  syncPending: boolean;
  onDeploy: () => void;
  onSync: () => void;
  onUpload: (family: UpdateFamilyTab) => void;
  onConfigure: () => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  return (
    <div className="flex flex-wrap items-center gap-2 pb-2">
      {manageable && (
        <Button
          variant={overview ? "outline" : "default"}
          disabled={!inventoryReady}
          onClick={onDeploy}
        >
          <Rocket aria-hidden="true" />
          {t("updates.panel.deployAction")}
        </Button>
      )}
      {owner && (
        <Button variant="outline" disabled={syncPending} onClick={onSync}>
          {syncPending ? <Spinner /> : <RefreshCw aria-hidden="true" />}
          {t("updates.console.sync")}
        </Button>
      )}
      {owner && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("updates.console.more")}
              />
            }
          >
            <MoreHorizontal aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {(family === "all" ? families : [family]).map((uploadFamily) => (
              <DropdownMenuItem
                key={uploadFamily}
                onClick={() => onUpload(uploadFamily)}
              >
                <Upload aria-hidden="true" />
                {family === "all"
                  ? t("updates.panel.uploadTitle", {
                      platform: familyLabel(uploadFamily, t),
                    })
                  : t("updates.panel.uploadRelease")}
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem onClick={onConfigure}>
              {t("updates.console.configureSource")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

function InventoryAlert({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  return (
    <Alert variant="destructive">
      <AlertDescription>
        {apiErrorMessage(error)}
        <Button variant="outline" size="sm" onClick={onRetry}>
          {t("common:actions.retry")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function PlayerFamilySwitch({
  family,
  fleetCount,
  onChange,
}: {
  family: FamilyFilter;
  fleetCount: number;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted/40 px-3 py-2">
      <p className="text-sm text-muted-foreground">
        {t("updates.console.fleetCount", { count: fleetCount })}
      </p>
      <Select
        items={["all" as const, ...families].map((value) => ({
          value,
          label:
            value === "all"
              ? t("updates.overview.allPlayers")
              : familyLabel(value, t),
        }))}
        value={family}
        onValueChange={(value) => onChange(value ?? "")}
      >
        <SelectTrigger
          aria-label={t("updates.console.playerFamily")}
          className="min-w-44"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          {["all" as const, ...families].map((value) => (
            <SelectItem key={value} value={value}>
              {value === "all"
                ? t("updates.overview.allPlayers")
                : familyLabel(value, t)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function PlayerUpdatesTabs({
  view,
  overview,
  actions,
  familySwitch,
  deploymentsPending,
  deploymentsError,
  deploymentsReady,
  deploymentItems,
  releasesPending,
  releasesError,
  catalog,
  releaseItems,
  owner,
  manageable,
  syncFeedback,
  onViewChange,
  onRetryDeployments,
  onRetryReleases,
  onOpenDeployment,
  onDeploy,
  onConfigure,
}: {
  view: "overview" | "deployments" | "releases";
  overview: ReactNode;
  actions: ReactNode;
  familySwitch: ReactNode;
  deploymentsPending: boolean;
  deploymentsError: unknown;
  deploymentsReady: boolean;
  deploymentItems: UpdateDeployment[];
  releasesPending: boolean;
  releasesError: unknown;
  catalog?: PlayerReleaseList;
  releaseItems: PlayerRelease[];
  owner: boolean;
  manageable: boolean;
  syncFeedback: ReactNode;
  onViewChange: (value: string) => void;
  onRetryDeployments: () => void;
  onRetryReleases: () => void;
  onOpenDeployment: (item: UpdateDeployment, focus?: ScreenFilter) => void;
  onDeploy: (id: string) => void;
  onConfigure: () => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  return (
    <Tabs
      value={view}
      onValueChange={(value) => onViewChange(String(value))}
      className="gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b">
        <TabsList
          variant="line"
          aria-label={t("updates.console.workspaceViews")}
        >
          <TabsTrigger value="overview">
            {t("updates.overview.title")}
          </TabsTrigger>
          <TabsTrigger value="deployments">
            {t("updates.console.deployments")}
          </TabsTrigger>
          <TabsTrigger value="releases">
            {t("updates.console.releases")}
          </TabsTrigger>
        </TabsList>
        {actions}
      </div>
      {syncFeedback}
      {familySwitch}
      <TabsContent value="overview" className="grid gap-4">
        {overview}
      </TabsContent>
      <TabsContent value="deployments">
        {deploymentsPending ? (
          <LoadingRows />
        ) : (
          <>
            {deploymentsError && (
              <Alert variant="destructive">
                <AlertDescription>
                  {t("updates.panel.historyLoadError")}{" "}
                  {apiErrorMessage(deploymentsError)}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={onRetryDeployments}
                  >
                    {t("common:actions.retry")}
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            {deploymentsReady && (
              <DeploymentList
                items={deploymentItems}
                onOpen={onOpenDeployment}
              />
            )}
          </>
        )}
      </TabsContent>
      <TabsContent value="releases">
        {releasesPending ? (
          <LoadingRows />
        ) : (
          <>
            {releasesError && (
              <Alert variant="destructive">
                <AlertDescription>
                  {apiErrorMessage(releasesError)}
                  <Button variant="outline" size="sm" onClick={onRetryReleases}>
                    {t("common:actions.retry")}
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            {catalog && (
              <ReleaseLibrary
                items={releaseItems}
                catalog={catalog}
                owner={owner}
                manageable={manageable}
                onDeploy={onDeploy}
                onConfigure={onConfigure}
              />
            )}
          </>
        )}
      </TabsContent>
    </Tabs>
  );
}

function PlayerUpdateOverlays({
  draft,
  source,
  upload,
  deploymentId,
  deploymentFocus,
  owner,
  manageable,
  releaseItems,
  catalog,
  screens,
  groups,
  onCloseDraft,
  onCreated,
  onCloseSource,
  onCloseUpload,
  onImported,
  onCloseDeployment,
}: {
  draft?: { releaseId?: string; screenIds?: string[] };
  source: boolean;
  upload?: UpdateFamilyTab;
  deploymentId?: string;
  deploymentFocus: ScreenFilter;
  owner: boolean;
  manageable: boolean;
  releaseItems: PlayerRelease[];
  catalog?: PlayerReleaseList;
  screens: Screen[];
  groups: ScreenGroup[];
  onCloseDraft: () => void;
  onCreated: (id: string) => void;
  onCloseSource: () => void;
  onCloseUpload: () => void;
  onImported: () => void;
  onCloseDeployment: () => void;
}) {
  return (
    <>
      {draft && manageable && (
        <DeployUpdateSheet
          releases={releaseItems}
          screens={screens}
          groups={groups}
          preselected={draft.releaseId}
          initialScreenIds={draft.screenIds}
          canPrepare={owner}
          onClose={onCloseDraft}
          onCreated={onCreated}
        />
      )}
      {source && owner && catalog && (
        <ReleaseSourceDialog
          github={catalog.githubAuth}
          onClose={onCloseSource}
        />
      )}
      {upload && owner && (
        <ReleaseUploadDialog
          family={upload}
          onClose={onCloseUpload}
          onImported={onImported}
        />
      )}
      {deploymentId && (
        <UpdateDeploymentDetail
          key={deploymentId}
          deploymentId={deploymentId}
          initialFilter={deploymentFocus}
          screens={screens}
          manageable={manageable}
          open
          onOpenChange={(open) => !open && onCloseDeployment()}
        />
      )}
    </>
  );
}

/** The account may roll Player updates out to screens. */
export function canDeployPlayerUpdates(status?: AuthStatus) {
  return hasCapability(status, "screen.manage");
}
export function playerUpdateStateLabel(state: string) {
  const meaning = screenUpdateMeaning(state);
  return meaning.detail
    ? `${meaning.label} — ${meaning.detail}`
    : meaning.label;
}
