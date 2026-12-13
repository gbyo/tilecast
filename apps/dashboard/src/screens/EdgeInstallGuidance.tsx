import { useQuery } from "@tanstack/react-query";
import type { SetupDevice } from "../api/domains/system";
import { PlayerPreparation } from "../pairing/PlayerPreparation";
import { ChevronDown, Copy } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { api } from "../api/client";
import type { Screen } from "../api/types";
import { useCapabilities } from "../auth/capabilities";
import { Button } from "../components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/ui/collapsible";
import {
  NativeSelect,
  NativeSelectOption,
} from "../components/ui/native-select";
import { copyText } from "../lib/clipboard";
import { edgeInstallCommand } from "../lib/edgeInstallCommand";
import { useNativePresentation } from "../native-presentation/presentationContext";
import { screenPlayerLabel } from "../playerPlatform";

const releaseLibrary = "/settings/player/updates?platform=edge&view=releases";
const edgeDocs = "https://tilecast.org/edge/";
const supportedArchitectures = ["x86_64", "aarch64"];

type ReportedPlayer = Pick<
  Screen,
  | "id"
  | "deviceManufacturer"
  | "deviceModel"
  | "platform"
  | "playerFamily"
  | "playerArchitecture"
>;

// Keep these LAN-only HTTP ranges and names aligned with install-edge.sh.
// The script allows HTTP for signed assets, not for authenticating itself.
function localHttpHost(host: string): boolean {
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".localhost")
  )
    return true;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  const [first, second = -1] = host.split(".").map(Number);
  return (
    first === 10 ||
    first === 127 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  );
}

function installOrigin(base: string) {
  try {
    const url = new URL(base);
    if (url.href !== url.origin + "/" || url.port === "0") {
      return undefined;
    }
    if (
      url.protocol === "https:" ||
      (url.protocol === "http:" && localHttpHost(url.hostname))
    )
      return url;
  } catch {
    return undefined;
  }
  return undefined;
}

/** The machine's CPU is unknown until it reports, so setup fetches both. */
function edgeSetupDevices(architecture: string): SetupDevice[] {
  const all = ["x86_64", "aarch64"] as const;
  return all
    .filter((value) => !architecture || value === architecture)
    .map((value) => ({ playerFamily: "edge", architecture: value }));
}

function EdgeReleaseAvailability({
  matches,
  supportedArch,
  pending,
  failed,
  firstRun,
  architecture,
  onRetry,
}: {
  matches?: { architecture: string; versionName: string }[];
  supportedArch: boolean;
  pending: boolean;
  failed: boolean;
  /** First-run setup points to the install guide, not the release library. */
  firstRun: boolean;
  /** Empty until a screen reports or the person confirms one. */
  architecture: string;
  onRetry: () => void;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const { can } = useCapabilities();
  const native = useNativePresentation();
  // The installer asks for the build of the display's own CPU, so every
  // build the display might need is fetched, even when another is cached.
  const missing = edgeSetupDevices(architecture).filter(
    (device) =>
      !matches?.some((match) => match.architecture === device.architecture),
  );
  return (
    <div aria-live="polite" className="space-y-2">
      {pending && <p>{t("edgeInstall.loading")}</p>}
      {failed && (
        <div className="flex flex-wrap items-center gap-2">
          <p>{t("edgeInstall.error")}</p>
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>
            {t("common:actions.retry")}
          </Button>
        </div>
      )}
      {matches && supportedArch && matches.length > 0 ? (
        <p>
          {t("edgeInstall.available", {
            releases: matches
              .map(
                ({ architecture, versionName }) =>
                  `${architecture} · ${versionName}`,
              )
              .join(", "),
          })}
        </p>
      ) : null}
      {matches && supportedArch && missing.length > 0 ? (
        <PlayerPreparation
          key={missing.map((device) => device.architecture).join()}
          devices={missing}
          fallback={
            matches.length > 0 ? null : firstRun ? (
              <p className="text-muted-foreground">
                {t("edgeInstall.noReleaseGuide")}
              </p>
            ) : (
              <div className="space-y-1">
                <p>{t("edgeInstall.noRelease")}</p>
                {can("player.releases") ? (
                  <Link
                    to={releaseLibrary}
                    className="text-primary underline underline-offset-2"
                    onClick={(event) => {
                      if (!native) return;
                      event.preventDefault();
                      native.navigate(releaseLibrary);
                    }}
                  >
                    {t("edgeInstall.releaseLibrary")}
                  </Link>
                ) : (
                  <p className="text-muted-foreground">
                    {t("edgeInstall.askAdministrator")}
                  </p>
                )}
              </div>
            )
          }
        />
      ) : null}
    </div>
  );
}

function EdgeInstallCommand({
  serverUrl,
  migrate,
}: {
  serverUrl: string;
  migrate: boolean;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const url = installOrigin(serverUrl);
  if (!url) return <p>{t("edgeInstall.invalidUrl")}</p>;
  if (url.protocol === "http:") {
    return (
      <div className="space-y-2">
        <p>{t("edgeInstall.inspectHttp")}</p>
        <p className="text-muted-foreground">
          {t(migrate ? "edgeInstall.settlement" : "edgeInstall.pairNext")}
        </p>
      </div>
    );
  }
  const command = edgeInstallCommand(url.origin, { migrate });
  if (!command) return <p>{t("edgeInstall.invalidUrl")}</p>;
  return (
    <div className="space-y-2">
      <p className="text-muted-foreground">
        {t(migrate ? "edgeInstall.runMigration" : "edgeInstall.runInstall")}
      </p>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 rounded-lg border bg-muted/40 p-2.5">
        <pre
          dir="ltr"
          role="region"
          tabIndex={0}
          aria-label={t("edgeInstall.command")}
          className="max-h-24 min-w-0 max-w-full overflow-auto whitespace-pre-wrap wrap-anywhere rounded-sm text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <code>{command}</code>
        </pre>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-auto min-h-7 max-w-full justify-self-end whitespace-normal max-sm:w-8 max-sm:px-0 any-pointer-coarse:min-w-11"
          aria-label={t("edgeInstall.copyCommand")}
          title={t("edgeInstall.copyCommand")}
          onClick={() =>
            void copyText(command, {
              success: t("common:clipboard.copied", {
                label: t("edgeInstall.command"),
              }),
              failure: t("common:clipboard.copyFailed", {
                label: t("edgeInstall.command"),
              }),
            })
          }
        >
          <Copy aria-hidden="true" />
          <span className="hidden sm:inline">
            {t("edgeInstall.copyCommand")}
          </span>
        </Button>
      </div>
      <p className="text-muted-foreground">
        {t(migrate ? "edgeInstall.settlement" : "edgeInstall.pairNext")}
      </p>
    </div>
  );
}

export function EdgeInstallInstructions({
  screen,
  standalone = false,
  firstRun = false,
}: {
  screen?: ReportedPlayer;
  standalone?: boolean;
  firstRun?: boolean;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const availability = useQuery({
    queryKey: ["edge-install-availability"],
    queryFn: api.edgeInstallAvailability,
  });
  const [confirmedArchitecture, setConfirmedArchitecture] = useState("");
  const reportedArchitecture = screen?.playerArchitecture;
  const architecture = reportedArchitecture || confirmedArchitecture;
  // The legacy heartbeat does not reliably identify the distribution or CPU.
  // In migration mode, no reported/confirmed architecture is not a match.
  const needsArchitecture = !!screen && !architecture;
  const supportedArch =
    !architecture || supportedArchitectures.includes(architecture);
  const releases = availability.data?.releases.filter(
    (release) => !architecture || release.architecture === architecture,
  );

  return (
    <div
      className={`min-w-0 text-sm ${standalone ? "space-y-2" : "space-y-3 px-3 pb-3"}`}
    >
      {!standalone && (
        <p className="text-muted-foreground">{t("edgeInstall.requirements")}</p>
      )}
      {screen && (
        <div className="space-y-1">
          <p>
            {t("edgeInstall.reported", {
              player: screenPlayerLabel(screen, t),
              hardware:
                `${screen.deviceManufacturer} ${screen.deviceModel}`.trim() ||
                t("shared.notReported"),
              architecture: reportedArchitecture || t("shared.notReported"),
            })}
          </p>
          {!reportedArchitecture && (
            <>
              <p>{t("edgeInstall.confirmArchitecture")}</p>
              <NativeSelect
                aria-label={t("edgeInstall.selectArchitecture")}
                value={confirmedArchitecture}
                onChange={(event) =>
                  setConfirmedArchitecture(event.target.value)
                }
              >
                <NativeSelectOption value="">
                  {t("edgeInstall.selectArchitecture")}
                </NativeSelectOption>
                {supportedArchitectures.map((value) => (
                  <NativeSelectOption key={value} value={value}>
                    {value}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </>
          )}
          <p className="text-muted-foreground">
            {supportedArch
              ? t("edgeInstall.compatibilityUnknown")
              : t("edgeInstall.unsupportedArchitecture")}
          </p>
        </div>
      )}
      <EdgeReleaseAvailability
        matches={releases}
        supportedArch={supportedArch}
        pending={availability.isPending}
        failed={availability.isError}
        firstRun={firstRun}
        architecture={architecture}
        onRetry={() => void availability.refetch()}
      />
      {supportedArch &&
      !needsArchitecture &&
      releases?.length &&
      availability.data ? (
        <EdgeInstallCommand
          serverUrl={availability.data.serverUrl}
          migrate={!!screen}
        />
      ) : null}
      <a
        className="inline-block text-primary underline underline-offset-2"
        href={edgeDocs + (screen ? "migrate/" : "install/")}
        target="_blank"
        rel="noreferrer"
      >
        {t("edgeInstall.guide")}
      </a>
    </div>
  );
}

export function EdgeInstallGuidance({ screen }: { screen?: ReportedPlayer }) {
  const { t } = useTranslation("screens");
  const [open, setOpen] = useState(false);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="min-w-0 rounded-lg border"
    >
      <CollapsibleTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            className="w-full justify-between"
          />
        }
      >
        {t(screen ? "edgeInstall.migrationTitle" : "edgeInstall.installTitle")}
        <ChevronDown aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        {open && <EdgeInstallInstructions key={screen?.id} screen={screen} />}
      </CollapsibleContent>
    </Collapsible>
  );
}
