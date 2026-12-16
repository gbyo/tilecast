import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import {
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "../../components/ui/field";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group";
import { Spinner } from "../../components/ui/spinner";
import { installationQueries } from "../../data/installation";
import { isLoopbackAddress } from "../../data/screens";
import { apiErrorMessage } from "../../i18n";
import { LastResult } from "../../settings/system/SystemNetwork";
import {
  CopyBlock,
  NetworkWizard,
} from "../../settings/system/network/NetworkWizard";
import { CloudflareStatus } from "../../settings/system/network/CloudflareStatus";
import { operationActive } from "../../settings/system/network/cloudflare";
import { PendingChange } from "../../settings/system/network/PendingChange";

type NetworkView = NonNullable<
  ReturnType<typeof useNetworkView>["network"]["data"]
>;

/** Confirming a change from a new address continues setup there. */
const SETUP_NETWORK_PATH = "/welcome?step=network";

function useNetworkView(managed: boolean) {
  const network = useQuery({
    ...installationQueries.network(),
    enabled: managed,
  });
  const configuration = useQuery({
    ...installationQueries.configuration(),
    enabled: !managed,
  });
  return { network, configuration };
}

function ContainerAddress({ address }: { address?: string }) {
  const { t } = useTranslation("system");
  let value;
  if (address && isLoopbackAddress(address))
    value = (
      <Alert>
        <AlertDescription>{t("onboarding.network.hostOnly")}</AlertDescription>
      </Alert>
    );
  else if (address)
    value = <CopyBlock value={address} label={t("network.address")} />;
  else value = <p>{t("connection.failed")}</p>;
  return (
    <div className="grid min-w-0 gap-2">
      <p className="text-sm font-medium">{t("network.address")}</p>
      {value}
      <p className="text-sm text-muted-foreground">
        {t("network.containerReadOnly")}
      </p>
    </div>
  );
}

function ManagedAddresses({ view }: { view: NetworkView }) {
  const { t } = useTranslation("system");
  return (
    <dl className="divide-y divide-border rounded-xl bg-muted/40 px-4 text-sm">
      <div className="grid gap-1 py-3 sm:grid-cols-[10rem_1fr]">
        <dt className="text-muted-foreground">{t("network.studioAddress")}</dt>
        <dd className="font-medium break-words">{view.studioOrigin}</dd>
      </div>
      <div className="grid gap-1 py-3 sm:grid-cols-[10rem_1fr]">
        <dt className="text-muted-foreground">{t("network.remoteAccess")}</dt>
        <dd className="font-medium">
          {t(`network.modes.${view.network.remote.mode}`)}
        </dd>
      </div>
      {view.playerOrigins.map((origin) => (
        <div
          key={origin.kind}
          className="grid gap-1 py-3 sm:grid-cols-[10rem_minmax(0,1fr)]"
        >
          <dt className="text-muted-foreground">
            {t(`network.playerKinds.${origin.kind}`)}
          </dt>
          <dd className="min-w-0">
            <CopyBlock
              value={origin.url}
              label={t(`network.playerKinds.${origin.kind}`)}
            />
          </dd>
        </div>
      ))}
    </dl>
  );
}

type Reach = "local" | "remote";

/** The one question first-run setup asks about the network. */
function ReachQuestion({
  value,
  onChange,
}: {
  value: Reach;
  onChange: (value: Reach) => void;
}) {
  const { t } = useTranslation("system");
  return (
    <FieldSet>
      <FieldLegend variant="label">
        {t("onboarding.network.question")}
      </FieldLegend>
      <RadioGroup
        value={value}
        onValueChange={(next) => onChange(next as Reach)}
        className="grid gap-2"
      >
        {(["local", "remote"] as const).map((reach) => (
          <FieldLabel
            key={reach}
            htmlFor={`onboarding-reach-${reach}`}
            className="flex w-full cursor-pointer items-start gap-3 rounded-lg border p-3 has-data-checked:border-primary has-data-checked:bg-primary/5"
          >
            <RadioGroupItem
              value={reach}
              id={`onboarding-reach-${reach}`}
              className="mt-0.5"
            />
            <span className="grid gap-0.5">
              <span className="text-sm font-medium">
                {t(`onboarding.network.reach.${reach}.title`)}
              </span>
              <FieldDescription>
                {t(`onboarding.network.reach.${reach}.description`)}
              </FieldDescription>
            </span>
          </FieldLabel>
        ))}
      </RadioGroup>
    </FieldSet>
  );
}

/**
 * How Tilecast is reached. On a fresh Managed installation the answer is
 * one question: staff on this network only, which needs nothing more, or
 * also away from the site, which runs the guided network setup here. A
 * change in progress shows its progress and confirmation in this step.
 */
function ManagedNetworkChoice({
  view,
  onBack,
  onContinue,
}: {
  view: NetworkView;
  onBack: () => void;
  onContinue: () => void;
}) {
  const { t } = useTranslation(["system", "common"]);
  const remoteOn = view.network.remote.mode !== "none";
  const [reach, setReach] = useState<Reach>(remoteOn ? "remote" : "local");
  const transaction = view.transaction;
  // A running automatic Cloudflare setup owns the network until it ends.
  const operation = view.cloudflare?.operation;
  const busy =
    Boolean(transaction) ||
    operationActive(operation) ||
    operation?.phase === "cleanup-required";
  // Remote access that is already on is changed in Settings, not here.
  const asking = !remoteOn && !busy;
  const configuring = asking && reach === "remote";
  return (
    <div className="grid gap-5">
      <CloudflareStatus view={view} />
      {transaction ? (
        <PendingChange
          view={view}
          transaction={transaction}
          returnPath={SETUP_NETWORK_PATH}
        />
      ) : null}
      {!transaction && view.lastResult ? (
        <LastResult result={view.lastResult} />
      ) : null}
      <ManagedAddresses view={view} />
      {asking ? <ReachQuestion value={reach} onChange={setReach} /> : null}
      {configuring ? (
        <NetworkWizard
          view={view}
          guided
          onClose={() => setReach("local")}
          // The change then shows as the pending transaction above.
          onStarted={() => undefined}
          onApplying={() => undefined}
        />
      ) : null}
      {configuring ? null : (
        <p className="text-sm text-muted-foreground">
          {t("onboarding.network.choices")}
        </p>
      )}
      {configuring ? null : (
        <div className="flex flex-wrap justify-between gap-2">
          <Button variant="outline" onClick={onBack}>
            {t("common:actions.back")}
          </Button>
          <Button disabled={busy} onClick={onContinue}>
            {t("onboarding.network.keep")}
          </Button>
        </div>
      )}
    </div>
  );
}

export function NetworkStep({
  managed,
  onBack,
  onContinue,
}: {
  managed: boolean;
  onBack: () => void;
  onContinue: () => void;
}) {
  const { t } = useTranslation(["system", "common"]);
  const { network, configuration } = useNetworkView(managed);
  const address = configuration.data?.settings.find(
    (setting) => setting.key === "TILECAST_PUBLIC_URL",
  )?.value;
  const query = managed ? network : configuration;
  const view = network.isError ? undefined : network.data;
  if (managed && view)
    return (
      <ManagedNetworkChoice
        view={view}
        onBack={onBack}
        onContinue={onContinue}
      />
    );
  return (
    <div className="grid gap-5">
      {query.isError && (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
          <Button
            className="mt-2 w-fit"
            variant="outline"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {t("common:actions.retry")}
          </Button>
        </Alert>
      )}
      {!managed && configuration.data ? (
        <ContainerAddress address={address} />
      ) : null}
      {query.isPending ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-hidden="true" />
          {t("onboarding.network.loading")}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="outline" onClick={onBack}>
          {t("common:actions.back")}
        </Button>
        <Button onClick={onContinue}>{t("onboarding.network.keep")}</Button>
      </div>
    </div>
  );
}
