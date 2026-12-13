import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { installationQueries } from "../../data/installation";
import { isLoopbackAddress } from "../../data/screens";
import { apiErrorMessage } from "../../i18n";
import { CopyBlock } from "../../settings/system/network/NetworkWizard";

type NetworkView = NonNullable<
  ReturnType<typeof useNetworkView>["network"]["data"]
>;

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

function remoteLabel(view: NetworkView | undefined) {
  if (view?.transaction) return "onboarding.steps.network";
  if (view && view.network.remote.mode !== "none") return "network.change";
  return "onboarding.network.remote";
}

/**
 * An optional look at how Tilecast is reached. Local network only needs
 * nothing more; remote access opens the guided network setup, which links
 * back to this step from its own page.
 */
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
  const navigate = useNavigate();
  const { network, configuration } = useNetworkView(managed);
  const address = configuration.data?.settings.find(
    (setting) => setting.key === "TILECAST_PUBLIC_URL",
  )?.value;
  const query = managed ? network : configuration;
  const view = network.isError ? undefined : network.data;
  let summary = null;
  if (!managed && configuration.data)
    summary = <ContainerAddress address={address} />;
  else if (managed && view) summary = <ManagedAddresses view={view} />;
  else if (query.isPending)
    summary = (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner aria-hidden="true" />
        {t("onboarding.network.loading")}
      </p>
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
      {summary}
      {managed && (
        <p className="text-sm text-muted-foreground">
          {t("onboarding.network.choices")}
        </p>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="outline" onClick={onBack}>
          {t("common:actions.back")}
        </Button>
        <div className="flex flex-wrap gap-2">
          {managed && (
            <Button
              className="h-auto min-h-8 whitespace-normal"
              variant="outline"
              disabled={!view}
              onClick={() =>
                void navigate(
                  view?.transaction
                    ? "/settings/system/network"
                    : "/settings/system/network?setup=remote",
                )
              }
            >
              {t(remoteLabel(view))}
            </Button>
          )}
          <Button onClick={onContinue}>{t("onboarding.network.keep")}</Button>
        </div>
      </div>
    </div>
  );
}
