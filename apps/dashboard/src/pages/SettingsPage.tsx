import { useEffect, useMemo, useState, type ComponentType } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useLocation } from "react-router";
import { Trans, useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { api, ApiError } from "../api/client";
import { settingsKeys, settingsQueries } from "../data/settings";
import { apiErrorMessage } from "../i18n";
import type { SettingDefinition } from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { signalColors } from "@tilecast/design-tokens/values";
import { SettingsIndex, SettingsShell } from "../settings/SettingsShell";
import { useMediaQuery } from "../hooks/use-media-query";
import { SettingsSection } from "../settings/SettingsSection";
import { SettingsActionBar } from "../settings/SettingsActionBar";
import { BrandingAssets } from "../settings/BrandingAssets";
import { FontLibraryPanel } from "../settings/fonts/FontLibraryPanel";
import { normalizeSettingValues } from "../settings/settingValues";
import {
  sectionFromPath,
  visibleSettingsNavigation,
  type SettingsSectionId,
} from "../settings/settingsNavigation";
import { useCapabilities, type Capabilities } from "../auth/capabilities";
import { useMyAccess } from "../content/mediaPermissions";
import { RolesPage } from "./RolesPage";
import { useNavigationWarning } from "../settings/useNavigationWarning";
import {
  ImportExportPanel,
  PlayerUpdatesPanel,
} from "../settings/SettingsOperations";
import { UsersPage } from "./UsersPage";
import { DependencyExplorerPage } from "./DependencyExplorerPage";
import { BackupPanel } from "../settings/BackupPanel";
import { NotificationsPanel } from "../settings/NotificationsPanel";
import { IntegrationTokensPanel } from "../settings/IntegrationTokensPanel";
import { LocationsPanel } from "../settings/LocationsPanel";
import { ActivityRetentionPanel } from "../settings/ActivityRetentionPanel";
import { PresentationNetworksPanel } from "../settings/PresentationNetworksPanel";
import { SystemDiagnostics } from "../settings/system/SystemDiagnostics";
import { SystemEmail } from "../settings/system/SystemEmail";
import { SystemNetwork } from "../settings/system/SystemNetwork";
import { SystemOverview } from "../settings/system/SystemOverview";
import { SystemPerformance } from "../settings/system/SystemPerformance";
import { SystemStorage } from "../settings/system/SystemStorage";
import { SystemUpdates } from "../settings/system/SystemUpdates";

export { PlayerPolicyEditor } from "../settings/PlayerPolicyEditor";
export {
  canDeployPlayerUpdates,
  playerUpdateStateLabel,
} from "../settings/SettingsOperations";

/** Opens the first section the account can see: General for most roles. */
export function SettingsIndexRedirect() {
  const { canAny } = useCapabilities();
  const first = visibleSettingsNavigation(canAny)[0]?.items[0];
  return <Navigate to={`/settings/${first?.path ?? "general"}`} replace />;
}

/**
 * One section of Settings, or /settings itself. The index is this same page,
 * so unsaved drafts survive a trip through the section list. A window with
 * room for the section column has no use for the list and opens a section.
 */
export function SettingsPage() {
  const { t } = useTranslation(["settings", "common"]);
  const auth = useAuth();
  const location = useLocation();
  const active = sectionFromPath(location.pathname);
  const atIndex = /^\/settings\/?$/.test(location.pathname);
  const showsList = useMediaQuery("(max-width: 850px)");
  const capabilities = useCapabilities();
  const client = useQueryClient();
  const settings = useQuery(settingsQueries.organization());
  const [baseline, setBaseline] = useState<Record<string, unknown>>();
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [revision, setRevision] = useState(0);
  const [saved, setSaved] = useState<string>();
  const [retentionDirty, setRetentionDirty] = useState(false);
  useEffect(() => {
    if (settings.data && !baseline) {
      const normalized = normalizeSettingValues(
        settings.data.values,
        settings.data.definitions ?? [],
      );
      setBaseline(normalized);
      setDraft(normalized);
      setRevision(settings.data.revision);
    }
  }, [settings.data, baseline]);
  const organizationDefinitions = (settings.data?.definitions ?? []).filter(
    (definition) => definition.scope !== "preference",
  );
  const organizationDirty = useMemo(
    () => dirtySections(organizationDefinitions, baseline ?? {}, draft),
    [organizationDefinitions, baseline, draft],
  );
  const dirty = new Set(organizationDirty);
  // The Activity retention panel keeps its own draft, so it has to tell
  // Settings when leaving would discard an edit.
  if (retentionDirty) dirty.add("retention");
  const currentDefinitions = definitionsFor(active, organizationDefinitions);
  const currentValues = draft;
  const currentBaseline = baseline;
  const organizationDirtyHere = organizationDirty.has(active);
  // This page stays mounted between sections, so a move clears what belonged
  // to the last one. Without drafts it also takes the current document, which
  // another panel may have changed.
  const [path, setPath] = useState(location.pathname);
  if (path !== location.pathname) {
    setPath(location.pathname);
    setSaved(undefined);
    setRetentionDirty(false);
    if (settings.data && organizationDirty.size === 0) {
      const normalized = normalizeSettingValues(
        settings.data.values,
        settings.data.definitions ?? [],
      );
      setBaseline(normalized);
      setDraft(normalized);
      setRevision(settings.data.revision);
    }
  }
  const navigationWarning = useNavigationWarning({
    dirty: dirty.size > 0,
    // Organization drafts survive a move between sections. The retention
    // panel keeps its own, which leaving that section discards.
    shouldBlock: (_current, next) =>
      !next.pathname.startsWith("/settings") ||
      (retentionDirty && sectionFromPath(next.pathname) !== "retention"),
    title: t("page.leaveWarning"),
  });
  // The saved document is written to the cache in the call's onSuccess.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  const saveOrganization = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      api.updateSettings(revision, values, auth.status?.csrfToken ?? ""),
  });
  const [savedSection, setSavedSection] = useState(active);
  const failedHere = saveOrganization.isError && savedSection === active;
  const save = () => {
    setSaved(undefined);
    setSavedSection(active);
    const keys = new Set(
      currentDefinitions.map((definition) => definition.key),
    );
    // PATCH only the edits. Inherited defaults and unchanged overrides may
    // exceed a deployment limit that was lowered since they were read.
    const payload = Object.fromEntries(
      currentDefinitions
        .filter(
          ({ key, default: fallback }) =>
            !same(baseline?.[key] ?? fallback, draft[key] ?? fallback),
        )
        .map(({ key }) => [key, draft[key]]),
    );
    const normalizedPayload = normalizeSettingValues(
      payload,
      organizationDefinitions,
    );
    const oldBaseline = baseline ?? {};
    const oldDraft = draft;
    saveOrganization.mutate(normalizedPayload, {
      onSuccess: (data) => {
        client.setQueryData(settingsKeys.organization, data);
        const next = { ...data.values };
        for (const definition of organizationDefinitions) {
          if (
            !keys.has(definition.key) &&
            !same(oldDraft[definition.key], oldBaseline[definition.key])
          )
            next[definition.key] = oldDraft[definition.key];
        }
        setBaseline(data.values);
        setDraft(next);
        setRevision(data.revision);
        setSaved(t("page.saved"));
      },
    });
  };
  const cancel = () => {
    setSaved(undefined);
    if (!currentBaseline) return;
    setDraft({ ...draft, ...pick(currentBaseline, currentDefinitions) });
  };
  const reload = () => {
    setBaseline(undefined);
    setSaved(undefined);
    void settings.refetch();
  };
  if (atIndex)
    return showsList ? (
      <>
        {navigationWarning}
        <SettingsIndex dirty={dirty} />
      </>
    ) : (
      <SettingsIndexRedirect />
    );
  if (settings.isLoading)
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner aria-hidden="true" /> {t("page.loading")}
      </p>
    );
  // A failed document load owns the page: the editable shell must only
  // render on successfully loaded configuration, never on empty defaults.
  // Stale data still renders the shell alongside its own refresh path.
  if (settings.isError && !settings.data)
    return (
      <Alert variant="destructive">
        <AlertTitle>{t("page.loadError")}</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          <span>{apiErrorMessage(settings.error)}</span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void settings.refetch()}
            disabled={settings.isFetching}
          >
            {settings.isFetching
              ? t("common:actions.refreshing")
              : t("common:actions.retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  return (
    <>
      {navigationWarning}
      <SettingsShell active={active} dirty={dirty}>
        <Destination
          active={active}
          capabilities={capabilities}
          definitions={currentDefinitions}
          values={currentValues}
          onChange={(key, value) => {
            setSaved(undefined);
            setDraft({ ...draft, [key]: value });
          }}
          onRetentionDirtyChange={setRetentionDirty}
        />
        <SettingsActionBar
          dirty={organizationDirtyHere}
          saving={saveOrganization.isPending}
          success={saved}
          error={
            failedHere ? errorMessage(saveOrganization.error, t) : undefined
          }
          onCancel={cancel}
          onSave={save}
          onReload={
            failedHere && isConflict(saveOrganization.error)
              ? reload
              : undefined
          }
        />
      </SettingsShell>
    </>
  );
}

const standaloneSettingsDestinations: Partial<
  Record<SettingsSectionId, ComponentType>
> = {
  users: UsersPage,
  roles: RolesPage,
  "dependency-graph": DependencyExplorerPage,
  system: SystemOverview,
  "system-network": SystemNetwork,
  "system-updates": SystemUpdates,
  "system-storage": SystemStorage,
  "system-performance": SystemPerformance,
  "system-email": SystemEmail,
  "system-diagnostics": SystemDiagnostics,
};

type DestinationProps = {
  active: SettingsSectionId;
  capabilities: Capabilities;
  definitions: SettingDefinition[];
  values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
  onRetentionDirtyChange: (dirty: boolean) => void;
};

function Destination(props: DestinationProps) {
  const { active, capabilities } = props;
  const { can } = capabilities;
  // Locations and Presentation Network definitions are organization
  // structure: changing them changes what other accounts reach, so they need
  // their own capability and access to every screen.
  const myAccess = useMyAccess();
  const wholeFleet = myAccess.data?.screens.mode === "all";
  const Standalone = standaloneSettingsDestinations[active];
  if (Standalone) return <Standalone />;
  if (active === "locations")
    return (
      <LocationsPanel
        canManage={can("screen.locations.manage") && wholeFleet}
      />
    );
  if (active === "fonts")
    return <FontLibraryPanel canManage={can("settings.manage")} />;
  if (active === "integrations")
    return <IntegrationTokensPanel owner={can("integrations.manage")} />;
  if (active === "import-export")
    return <ImportExportPanel owner={can("system.backups")} />;
  if (active === "player-updates")
    return (
      <PlayerUpdatesPanel
        owner={can("player.releases")}
        manageable={can("screen.manage")}
      />
    );
  if (active === "presentation-networks")
    return (
      <PresentationNetworksPanel
        canManage={can("screen.networks.manage") && wholeFleet}
      />
    );
  return <OrganizationDestination {...props} />;
}

function OrganizationDestination({
  active,
  capabilities,
  definitions,
  values,
  onChange,
  onRetentionDirtyChange,
}: DestinationProps) {
  const { t } = useTranslation(["settings", "common"]);
  const { can } = capabilities;
  // Organization settings are one document; settings.manage edits it. The
  // panels below each follow the capability for what they change.
  const manageable = can("settings.manage");
  if (active === "backups")
    return (
      <div className="grid gap-4">
        <BackupPanel owner={can("system.backups")} />
        <SettingsSection
          section={active}
          definitions={definitions}
          values={values}
          editable={can("system.backups") && manageable}
          onChange={onChange}
        />
      </div>
    );
  if (active === "retention")
    return (
      <div className="grid gap-4">
        <SettingsSection
          section={active}
          definitions={definitions}
          values={values}
          editable={manageable}
          onChange={onChange}
        />
        <ActivityRetentionPanel
          editable={can("activity.manage")}
          onDirtyChange={onRetentionDirtyChange}
        />
      </div>
    );
  if (active === "notifications")
    return (
      <div className="grid gap-4">
        <SettingsSection
          section={active}
          definitions={definitions}
          values={values}
          editable={manageable}
          onChange={onChange}
        />
        <NotificationsPanel manageable={manageable} />
      </div>
    );
  if (active === "content-review")
    return (
      <>
        <SettingsSection
          section={active}
          definitions={definitions}
          values={values}
          editable={manageable}
          onChange={onChange}
        />
        <div className="grid">
          <section className="border-b border-border py-6 pr-0 pb-2 pl-0 last:border-b-0">
            <header className="mb-2">
              <h3 className="text-sm font-semibold">
                {t("page.reviewQueue.title")}
              </h3>
              <p className="mt-1.5 max-w-[760px] text-sm text-muted-foreground">
                {t("page.reviewQueue.description")}
              </p>
            </header>
          </section>
        </div>
      </>
    );
  const visibleDefinitions =
    active === "branding"
      ? definitions.filter(
          (definition) =>
            ![
              "branding.logo_asset_id",
              "branding.icon_asset_id",
              "branding.primary_color",
              "branding.player_background_color",
              "branding.player_text_color",
            ].includes(definition.key),
        )
      : definitions;
  return (
    <SettingsSection
      section={active}
      definitions={visibleDefinitions}
      values={values}
      editable={manageable}
      onChange={onChange}
      before={
        <SettingsSectionNotice
          active={active}
          values={values}
          editable={manageable}
          onChange={onChange}
        />
      }
    />
  );
}
function SettingsSectionNotice({
  active,
  values,
  editable,
  onChange,
}: Pick<DestinationProps, "active" | "values" | "onChange"> & {
  editable: boolean;
}) {
  const { t } = useTranslation(["settings", "common"]);
  // Automatic NWS alert handling is the Emergency Alerts plugin, not a default.
  // What is left here is the policy for a Takeover a person starts by hand.
  if (active === "takeover")
    return (
      <Alert>
        <AlertTitle>{t("page.takeoverAlert.title")}</AlertTitle>
        <AlertDescription>
          <Trans
            i18nKey="page.takeoverAlert.description"
            ns="settings"
            components={{
              alertsLink: <Link to="/plugins/emergency-alerts" />,
            }}
          />
        </AlertDescription>
      </Alert>
    );
  if (active === "branding")
    return (
      <>
        <BrandingAssets
          values={values}
          editable={editable}
          onChange={onChange}
        />
        <BrandingPreview values={values} />
      </>
    );
  if (active === "accessibility")
    return (
      <Alert>
        <AlertTitle>{t("page.accessibilityAlert.title")}</AlertTitle>
        <AlertDescription>
          {t("page.accessibilityAlert.description")}
        </AlertDescription>
      </Alert>
    );
  if (active === "security") return <MFAPolicyNotice values={values} />;
  if (
    active === "power" &&
    values["power.active_hours_enabled"] === true &&
    values["power.active_hours_start"] === values["power.active_hours_end"]
  )
    return (
      <Alert>
        <AlertDescription role="alert">
          {t("page.powerAlert.description")}
        </AlertDescription>
      </Alert>
    );
  return null;
}
/**
 * Requiring a second factor changes what happens at other people's next
 * sign-in, so the consequence is stated before the control rather than
 * discovered afterwards.
 */
function MFAPolicyNotice({ values }: { values: Record<string, unknown> }) {
  const { t } = useTranslation(["settings", "common"]);
  const auth = useAuth();
  const value = values["security.mfa_required_scope"];
  const scope = typeof value === "string" ? value : "none";
  return (
    <>
      {scope !== "none" && (
        <Alert>
          <AlertTitle>
            {scope === "all"
              ? t("page.mfa.allRequired")
              : t("page.mfa.adminsRequired")}
          </AlertTitle>
          <AlertDescription>{t("page.mfa.consequence")}</AlertDescription>
        </Alert>
      )}
      {auth.status?.passkeysAvailable === false && (
        <Alert>
          <AlertTitle>{t("page.mfa.passkeysUnavailable")}</AlertTitle>
          <AlertDescription>
            {t("page.mfa.passkeysFallback", {
              reason: auth.status.passkeysUnavailableReason,
            })}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

function BrandingPreview({ values }: { values: Record<string, unknown> }) {
  const { t } = useTranslation(["settings", "common"]);
  return (
    <div className="grid grid-cols-[minmax(280px,1fr)_minmax(200px,0.6fr)] items-end gap-6 px-0 pt-6 pb-1 max-[850px]:grid-cols-1">
      <div>
        <h3 className="m-0 mb-2 text-sm font-semibold">
          {t("page.preview.title")}
        </h3>
        <div
          className="m-0 grid min-h-[170px] place-content-center gap-2 border border-border p-6 text-center"
          style={{
            background: signalColors.playerBackground,
            color: signalColors.playerText,
          }}
        >
          <strong>
            {text(
              values["branding.no_content_title"],
              t("page.preview.noContentTitle"),
            )}
          </strong>
          <span>
            {text(
              values["branding.no_content_message"],
              t("page.preview.noContentMessage"),
            )}
          </span>
          <small>{text(values["branding.footer_text"], "Tilecast")}</small>
        </div>
      </div>
      <p className="m-0 text-[13px] text-muted-foreground">
        {t("page.preview.takeoverNote")}
      </p>
    </div>
  );
}
function definitionsFor(
  section: SettingsSectionId,
  definitions: SettingDefinition[],
) {
  const category = section === "reliability" ? "reliability" : section;
  return definitions.filter(
    (definition) =>
      definition.category === category ||
      (section === "websites" && definition.category === "websites"),
  );
}
function dirtySections(
  definitions: SettingDefinition[],
  baseline: Record<string, unknown>,
  draft: Record<string, unknown>,
) {
  const result = new Set<SettingsSectionId>();
  for (const section of [
    "general",
    "branding",
    "playback",
    "media",
    "websites",
    "scheduling",
    "reliability",
    "power",
    "accessibility",
    "takeover",
    "retention",
    "backups",
    "notifications",
    "content-review",
    "snapshots",
    "security",
  ] as SettingsSectionId[])
    if (sectionDirty(definitionsFor(section, definitions), baseline, draft))
      result.add(section);
  return result;
}
function sectionDirty(
  definitions: SettingDefinition[],
  baseline: Record<string, unknown>,
  draft: Record<string, unknown>,
) {
  return definitions.some(
    (definition) =>
      !same(
        baseline[definition.key] ?? definition.default,
        draft[definition.key] ?? definition.default,
      ),
  );
}
function pick(
  values: Record<string, unknown>,
  definitions: SettingDefinition[],
) {
  return Object.fromEntries(
    definitions.map((definition) => [
      definition.key,
      values[definition.key] ?? definition.default,
    ]),
  );
}
function same(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function text(value: unknown, fallback: string) {
  return typeof value === "string" ? value : fallback;
}
function isConflict(error: Error | null | undefined) {
  return (
    error instanceof ApiError && error.code === "settings_revision_conflict"
  );
}
function errorMessage(
  error: Error | null | undefined,
  t: (key: "page.conflict") => string,
) {
  if (!error) return undefined;
  return isConflict(error) ? t("page.conflict") : apiErrorMessage(error);
}
