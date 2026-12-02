import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { installationQueries } from "../../data/installation";
import { ConfigurationList } from "./ConfigurationList";
import {
  ConnectionNotice,
  FactList,
  FactListSkeleton,
  StatusText,
  SystemSection,
  useInstallationStatus,
} from "./shared";

/**
 * How browsers and Players reach this installation. It is read-only: a
 * change of address, HTTPS, or remote access needs the transactional
 * network changes of a later version, which this page will host.
 */
export function SystemNetwork() {
  const { t } = useTranslation("system");
  const status = useInstallationStatus();
  const configuration = useQuery(installationQueries.configuration());
  const data = status.data;
  const publicUrl =
    data?.deployment?.publicUrl ??
    configuration.data?.settings.find(
      (setting) => setting.key === "TILECAST_PUBLIC_URL",
    )?.value;
  const https = publicUrl?.startsWith("https://") ?? false;
  return (
    <div className="grid gap-8 pt-2">
      <ConnectionNotice status={data} error={status.error} />
      <SystemSection
        title={t("network.addressTitle")}
        description={t("network.addressHint")}
      >
        {!publicUrl ? (
          status.isPending || configuration.isPending ? (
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
              ...(data?.deployment
                ? [
                    {
                      label: t("network.listening"),
                      value: data.deployment.bindings
                        .map((binding) =>
                          binding.address.includes(":")
                            ? `[${binding.address}]:${binding.port}`
                            : `${binding.address}:${binding.port}`,
                        )
                        .join(", "),
                      hint: t("network.listeningHint"),
                    },
                  ]
                : []),
            ]}
          />
        )}
      </SystemSection>
      <SystemSection
        title={t("network.settingsTitle")}
        description={
          data?.method === "managed"
            ? t("network.managedReadOnly")
            : t("network.containerReadOnly")
        }
      >
        <ConfigurationList section="network" />
      </SystemSection>
    </div>
  );
}
