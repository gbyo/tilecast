import { useEffect, useRef, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router";
import { ExternalLink, Settings2 } from "lucide-react";
import type {
  ManagedNetworkTransaction,
  ManagedNetworkView,
} from "../../api/domains/installation";
import { useCapabilities } from "../../auth/capabilities";
import { useOnboardingState } from "../../pages/onboardingState";
import { installationQueries } from "../../data/installation";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { formatDateTime } from "../../lib/dateTime";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Button, buttonVariants } from "../../components/ui/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../components/ui/tabs";
import { ConfigurationList } from "./ConfigurationList";
import { AddToTilecast } from "./AddToTilecast";
import { CopyBlock, NetworkWizard } from "./network/NetworkWizard";
import { PendingChange } from "./network/PendingChange";
import { CloudflareStatus } from "./network/CloudflareStatus";
import { operationActive } from "./network/cloudflare";
import { NETWORK_PATH } from "./network/model";
import { edgeInstallCommand } from "../../lib/edgeInstallCommand";
import {
  ConnectionNotice,
  FactList,
  FactListSkeleton,
  OwnerOnly,
  StatusText,
  SystemSection,
  type Tone,
  useInstallationStatus,
} from "./shared";

/**
 * How browsers and Players reach this installation. On Tilecast Managed,
 * Owners change it here: the Supervisor applies each change as a
 * transaction that is verified, confirmed from the new address when it
 * moves Studio, and rolled back otherwise. Tilecast Container shows its
 * configuration read-only.
 */
export function SystemNetwork() {
  const status = useInstallationStatus();
  // Only a connected Managed installation asks the Supervisor. Until the
  // method is known, nothing is requested.
  if (status.data?.method === "managed") return <ManagedNetwork />;
  if (status.data || status.error) return <ContainerNetwork />;
  return <FactListSkeleton rows={4} />;
}

function ContainerNetwork() {
  const { t } = useTranslation("system");
  const status = useInstallationStatus();
  const configuration = useQuery(installationQueries.configuration());
  const publicUrl = configuration.data?.settings.find(
    (setting) => setting.key === "TILECAST_PUBLIC_URL",
  )?.value;
  const https = publicUrl?.startsWith("https://") ?? false;
  return (
    <div className="grid gap-8 pt-2">
      <ConnectionNotice status={status.data} error={status.error} />
      <SystemSection
        title={t("network.addressTitle")}
        description={t("network.addressHint")}
        action={<AddToTilecast address={publicUrl} />}
      >
        {!publicUrl ? (
          configuration.isPending ? (
            <FactListSkeleton rows={2} />
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("connection.failed")}
            </p>
          )
        ) : (
          <FactList
            facts={[
              { label: t("network.address"), value: publicUrl },
              {
                label: t("network.https"),
                value: (
                  <StatusText tone={https ? "success" : "neutral"}>
                    {https ? t("network.httpsOn") : t("network.httpsOff")}
                  </StatusText>
                ),
                hint: https ? undefined : t("network.httpsOffHint"),
              },
            ]}
          />
        )}
      </SystemSection>
      <SystemSection
        title={t("network.settingsTitle")}
        description={t("network.containerReadOnly")}
      >
        <ConfigurationList section="network" />
      </SystemSection>
    </div>
  );
}

const discoveryTone: Record<ManagedNetworkView["discovery"]["state"], Tone> = {
  disabled: "neutral",
  starting: "info",
  advertising: "success",
  unavailable: "warning",
  failed: "danger",
  "not-advertised": "warning",
};

const certificateTone: Record<
  NonNullable<ManagedNetworkView["certificate"]>["state"],
  Tone
> = {
  valid: "success",
  expiring: "warning",
  invalid: "danger",
  unreachable: "danger",
};

type ProposedAddress = {
  origin: string;
  lastResultId?: string;
};

function ProposedAddressNotice({
  proposed,
  transaction,
}: {
  proposed: ProposedAddress | undefined;
  transaction: ManagedNetworkTransaction | undefined;
}) {
  const { t } = useTranslation("system");
  return (
    <>
      {proposed &&
      proposed.origin !== window.location.origin &&
      transaction?.phase !== "awaiting-confirmation" ? (
        <Alert role="status">
          <AlertTitle>{t("network.pending.applyingTitle")}</AlertTitle>
          <AlertDescription className="grid gap-2">
            <p className="break-all">{proposed.origin}</p>
            <a
              className={buttonVariants({ className: "w-fit" })}
              href={proposed.origin + NETWORK_PATH}
              target="_blank"
              rel="noopener"
            >
              <ExternalLink aria-hidden="true" />
              {t("network.pending.open")}
            </a>
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

function NetworkNotices({
  view,
  error,
  proposed,
}: {
  view: ManagedNetworkView | undefined;
  error: unknown;
  proposed: ProposedAddress | undefined;
}) {
  const transaction = view?.transaction;
  return (
    <>
      {error && !view ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
        </Alert>
      ) : null}
      <ProposedAddressNotice proposed={proposed} transaction={transaction} />
      {view ? <CloudflareStatus view={view} /> : null}
      {view && transaction ? (
        <PendingChange view={view} transaction={transaction} />
      ) : null}
      {view && !transaction && view.lastResult ? (
        <LastResult result={view.lastResult} />
      ) : null}
    </>
  );
}

function NetworkEditAction({
  available,
  isOwner,
  onEdit,
  buttonRef,
}: {
  available: boolean;
  isOwner: boolean;
  onEdit: () => void;
  buttonRef: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation("system");
  if (!available) return null;
  if (!isOwner) return <OwnerOnly />;
  return (
    <Button variant="outline" size="sm" onClick={onEdit} ref={buttonRef}>
      <Settings2 aria-hidden="true" />
      {t("network.change")}
    </Button>
  );
}

function useNetworkEditing(
  isOwner: boolean,
  view: ManagedNetworkView | undefined,
) {
  const [params, setParams] = useSearchParams();
  const state: unknown = useLocation().state;
  const [editing, setEditing] = useState(false);
  const [remote, setRemote] = useState(false);
  // ?setup=1 opens the guided setup and ?setup=remote opens it to add
  // remote access. An SSH tunnel to the recovery port opens
  // ?setup=cloudflare.
  const setup = params.get("setup");
  const requested =
    (setup === "1" || setup === "remote" || setup === "cloudflare") &&
    isOwner &&
    !!view &&
    !view.transaction;
  if (requested && !editing) {
    setEditing(true);
    setRemote(setup !== "1");
  }
  useEffect(() => {
    if (!requested) return;
    const next = new URLSearchParams(params);
    next.delete("setup");
    setParams(next, { replace: true, state });
  }, [requested, params, setParams, state]);
  return [editing, setEditing, remote] as const;
}

function useProposedAddress(lastResult: ManagedNetworkTransaction | undefined) {
  const [proposed, setProposed] = useState<ProposedAddress>();
  // A newer result for the proposed address replaces the proposal.
  if (
    proposed &&
    lastResult?.candidateOrigin === proposed.origin &&
    lastResult.id !== proposed.lastResultId
  )
    setProposed(undefined);
  return [proposed, setProposed] as const;
}

function ManagedNetwork() {
  const { t } = useTranslation("system");
  const { isOwner } = useCapabilities();
  const status = useInstallationStatus();
  const network = useQuery(installationQueries.network());
  // Guided setup in progress is recorded on the Server, so this link also
  // appears when the network change was confirmed in another tab.
  const setup = useOnboardingState(isOwner);
  const inSetup = setup.state === "active" || setup.state === "pending";
  const [editing, setEditing, remote] = useNetworkEditing(
    isOwner,
    network.data,
  );
  const [proposed, setProposed] = useProposedAddress(network.data?.lastResult);
  const view = network.data;
  const transaction = view?.transaction;
  const lastResult = view?.lastResult;
  // A running automatic setup owns the network until it finishes.
  const busy =
    Boolean(transaction) ||
    operationActive(view?.cloudflare?.operation) ||
    view?.cloudflare?.operation?.phase === "cleanup-required";
  // Cancelling the wizard brings back the control that opened it. Focus
  // returns there instead of to the start of the page.
  const returnFocus = useRef(false);
  const editButton = (node: HTMLButtonElement | null) => {
    if (node && returnFocus.current) {
      returnFocus.current = false;
      node.focus();
    }
  };

  return (
    <div className="grid gap-8 pt-2">
      <ConnectionNotice status={status.data} error={status.error} />
      {isOwner && inSetup && !editing && view && !busy ? (
        <Link
          to="/welcome?step=network"
          replace
          className={buttonVariants({ className: "w-fit" })}
        >
          {t("onboarding.card.continue")}
        </Link>
      ) : null}
      <NetworkNotices view={view} error={network.error} proposed={proposed} />
      <SystemSection
        title={t("network.overviewTitle")}
        description={t("network.overviewHint")}
        action={
          <NetworkEditAction
            available={Boolean(view && !editing && !busy)}
            isOwner={isOwner}
            onEdit={() => setEditing(true)}
            buttonRef={editButton}
          />
        }
      >
        {view ? <Overview view={view} /> : <FactListSkeleton rows={5} />}
        {view && !busy && !editing && (
          <AddToTilecast address={view.studioOrigin} />
        )}
      </SystemSection>
      {view && editing && !busy ? (
        <NetworkWizard
          view={view}
          remote={remote}
          onClose={() => {
            returnFocus.current = true;
            setEditing(false);
            setProposed(undefined);
          }}
          onApplying={(origin) =>
            setProposed({ origin, lastResultId: lastResult?.id })
          }
          onStarted={() => setEditing(false)}
        />
      ) : null}
      {view ? <ConnectScreens view={view} /> : null}
      <SystemSection
        title={t("network.settingsTitle")}
        description={t("network.managedSettings")}
      >
        <ConfigurationList section="network" />
      </SystemSection>
    </div>
  );
}

function Overview({ view }: { view: ManagedNetworkView }) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const mode = view.network.remote.mode;
  const certificate = view.certificate;
  const discovery = view.discovery;
  const discoveryProblem =
    discovery.state === "unavailable" ||
    discovery.state === "failed" ||
    discovery.state === "not-advertised";
  return (
    <FactList
      facts={[
        {
          label: t("network.studioAddress"),
          value: view.studioOrigin,
          hint:
            mode === "none"
              ? t("network.studioLocalHint")
              : t("network.studioRemoteHint"),
        },
        {
          label: t("network.remoteAccess"),
          value: t(`network.modes.${mode}`),
          hint: view.legacy ? t("network.legacy") : undefined,
        },
        ...view.playerOrigins.map((origin) => ({
          label: t(`network.playerKinds.${origin.kind}`),
          value: origin.url,
          hint: t(`network.playerHints.${origin.kind}`),
        })),
        {
          label: t("network.https"),
          value: certificate ? (
            <StatusText tone={certificateTone[certificate.state]}>
              {t(`network.certificate.${certificate.state}`, {
                date: certificate.notAfter
                  ? formatDateTime(certificate.notAfter, locale)
                  : "",
              })}
            </StatusText>
          ) : (
            <StatusText tone="neutral">{t("network.httpsLocal")}</StatusText>
          ),
          hint:
            certificate && certificate.state !== "valid"
              ? certificate.detail
              : undefined,
        },
        {
          label: t("network.discovery"),
          value: (
            <StatusText tone={discoveryTone[discovery.state]}>
              {discovery.state === "advertising" && discovery.name
                ? t("network.discoveryStates.advertisingAs", {
                    name: discovery.name,
                  })
                : t(`network.discoveryStates.${discovery.state}`)}
            </StatusText>
          ),
          hint: discoveryProblem ? t("network.discoveryFallback") : undefined,
        },
        {
          label: t("network.recovery"),
          value: view.recoveryUrl,
          hint: t("network.recoveryHint"),
        },
      ]}
    />
  );
}

const resultCodes = [
  "confirmation_expired",
  "cancelled",
  "interrupted",
  "preflight_failed",
] as const;

export function LastResult({ result }: { result: ManagedNetworkTransaction }) {
  const { t } = useTranslation("system");
  const [dismissed, setDismissed] = useState(false);
  if (dismissed || result.phase === "committed") return null;
  const code = resultCodes.find((item) => item === result.code);
  return (
    <Alert>
      <AlertTitle>
        {result.phase === "rejected"
          ? t("network.lastResult.rejected")
          : t("network.lastResult.rolledBack")}
      </AlertTitle>
      <AlertDescription className="grid gap-2">
        <p>
          {code
            ? t(`network.lastResult.codes.${code}`)
            : (result.message ?? t("network.lastResult.codes.other"))}
        </p>
        <Button
          variant="ghost"
          size="sm"
          className="w-fit"
          onClick={() => setDismissed(true)}
        >
          {t("common.dismiss")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** Addresses and installer commands for local and remote screens. */
function ConnectScreens({ view }: { view: ManagedNetworkView }) {
  const { t } = useTranslation(["system", "screens"]);
  const origins = view.playerOrigins;
  const first = origins[0];
  if (!first) return null;
  const mixed = origins.length > 1;
  return (
    <SystemSection
      title={t("network.connectTitle")}
      description={t("network.connectHint")}
    >
      <Tabs defaultValue={first.kind}>
        {mixed ? (
          <TabsList>
            {origins.map((origin) => (
              <TabsTrigger key={origin.kind} value={origin.kind}>
                {t(`network.connectKinds.${origin.kind}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        ) : null}
        {origins.map((origin) => {
          const local = mixed && origin.kind === "local";
          const remote = origins.find(
            (candidate) => candidate.kind === "remote",
          );
          // Fetch the bootstrap over authenticated HTTPS even for local HTTP
          // Players. The configured local origin is embedded by the Server.
          const command = edgeInstallCommand(
            local && remote ? remote.url : origin.url,
            { local },
          );
          return (
            <TabsContent
              key={origin.kind}
              value={origin.kind}
              className="grid gap-3 pt-2"
            >
              <p className="text-sm text-muted-foreground">
                {t(`network.connectDescriptions.${origin.kind}`)}
              </p>
              <div className="grid gap-1">
                <span className="text-xs font-medium">
                  {t("network.connectAddress")}
                </span>
                <CopyBlock
                  value={origin.url}
                  label={t("network.connectAddress")}
                />
              </div>
              <div className="grid gap-1">
                <span className="text-xs font-medium">
                  {t("network.connectLinux")}
                </span>
                {command ? (
                  <CopyBlock
                    value={command}
                    label={t("network.connectLinux")}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {t("screens:edgeInstall.inspectHttp")}
                  </p>
                )}
                <a
                  href="https://tilecast.org/edge/install/"
                  target="_blank"
                  rel="noreferrer"
                  className={buttonVariants({
                    variant: "link",
                    className: "w-fit",
                  })}
                >
                  {t("screens:setup.installationGuide")}{" "}
                  <ExternalLink aria-hidden="true" />
                </a>
              </div>
            </TabsContent>
          );
        })}
      </Tabs>
    </SystemSection>
  );
}
