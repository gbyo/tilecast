import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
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
import { copyText } from "../lib/clipboard";
import { useNativePresentation } from "../native-presentation/presentationContext";
import { screenPlayerLabel } from "../playerPlatform";

const releaseLibrary = "/settings/player/updates?platform=edge&view=releases";
const edgeDocs = "https://tilecast.org/edge/";

type ReportedPlayer = Pick<
  Screen,
  | "deviceManufacturer"
  | "deviceModel"
  | "platform"
  | "playerFamily"
  | "playerArchitecture"
>;

function installCommands(base: string, migrate: boolean) {
  try {
    const url = new URL(base);
    if (
      url.href !== url.origin + "/" ||
      !["https:", "http:"].includes(url.protocol)
    ) {
      return [];
    }
    // Quote the configured origin even though the server limits its syntax.
    const address = url.origin.replaceAll("'", "'\\''");
    const script = `'${address}/install-edge.sh'`;
    if (url.protocol === "https:") {
      const args = migrate ? " -s -- --migrate" : "";
      return [`curl --proto '=https' -fsS ${script} | sudo bash${args}`];
    }
    return [
      `curl -fsS -o install-edge.sh ${script}`,
      `sudo bash ./install-edge.sh --server '${address}'${migrate ? " --migrate" : ""}`,
    ];
  } catch {
    return [];
  }
}

function EdgeReleaseAvailability({
  matches,
  supportedArch,
  pending,
  failed,
  onRetry,
}: {
  matches?: { architecture: string; versionName: string }[];
  supportedArch: boolean;
  pending: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const { can } = useCapabilities();
  const native = useNativePresentation();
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
      {matches &&
        supportedArch &&
        (matches.length > 0 ? (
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
        ))}
    </div>
  );
}

function EdgeInstallCommandList({
  commands,
  migrate,
}: {
  commands: string[];
  migrate: boolean;
}) {
  const { t } = useTranslation(["screens", "common"]);
  return commands.length > 0 ? (
    <div className="space-y-2">
      <p className="text-muted-foreground">
        {t(migrate ? "edgeInstall.runMigration" : "edgeInstall.runInstall")}
      </p>
      {commands.length === 2 && <p>{t("edgeInstall.inspectHttp")}</p>}
      {commands.map((command) => (
        <div
          key={command}
          className="flex min-w-0 flex-wrap items-center gap-2"
        >
          <pre className="max-w-full min-w-0 flex-1 basis-56 overflow-auto rounded-md bg-muted px-2 py-1.5 text-xs">
            <code>{command}</code>
          </pre>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={t("edgeInstall.copyCommand")}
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
            {t("edgeInstall.copyCommand")}
          </Button>
        </div>
      ))}
      <p className="text-muted-foreground">
        {t(migrate ? "edgeInstall.settlement" : "edgeInstall.pairNext")}
      </p>
    </div>
  ) : (
    <p>{t("edgeInstall.invalidUrl")}</p>
  );
}

export function EdgeInstallInstructions({
  screen,
  standalone = false,
}: {
  screen?: ReportedPlayer;
  standalone?: boolean;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const availability = useQuery({
    queryKey: ["edge-install-availability"],
    queryFn: api.edgeInstallAvailability,
  });
  const architecture = screen?.playerArchitecture;
  const supportedArch =
    !architecture || ["x86_64", "aarch64"].includes(architecture);
  const matches = availability.data?.releases.filter(
    (release) => !architecture || release.architecture === architecture,
  );
  const commands =
    matches?.length && availability.data
      ? installCommands(availability.data.serverUrl, !!screen)
      : [];

  return (
    <div
      className={`min-w-0 space-y-3 text-sm ${standalone ? "" : "px-3 pb-3"}`}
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
              architecture: architecture || t("shared.notReported"),
            })}
          </p>
          <p className="text-muted-foreground">
            {supportedArch
              ? t("edgeInstall.compatibilityUnknown")
              : t("edgeInstall.unsupportedArchitecture")}
          </p>
        </div>
      )}
      <EdgeReleaseAvailability
        matches={matches}
        supportedArch={supportedArch}
        pending={availability.isPending}
        failed={availability.isError}
        onRetry={() => void availability.refetch()}
      />
      {matches?.length ? (
        <EdgeInstallCommandList commands={commands} migrate={!!screen} />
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
        {open && <EdgeInstallInstructions screen={screen} />}
      </CollapsibleContent>
    </Collapsible>
  );
}
