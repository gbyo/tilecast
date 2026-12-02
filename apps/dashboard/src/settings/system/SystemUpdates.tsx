import { useTranslation } from "react-i18next";
import {
  ConnectionNotice,
  FactList,
  FactListSkeleton,
  PageLink,
  SystemSection,
  useInstallationStatus,
} from "./shared";
import { useReleaseFacts } from "./SystemOverview";

/**
 * The installed Tilecast Server release. There is no update button: an
 * update needs a verified release, a backup, and a rollback path, which
 * arrive in a later version. Player updates are a different feature.
 */
export function SystemUpdates() {
  const { t } = useTranslation("system");
  const status = useInstallationStatus();
  const facts = useReleaseFacts(status.data);
  const managed = status.data?.method === "managed";
  return (
    <div className="grid gap-8 pt-2">
      <ConnectionNotice status={status.data} error={status.error} />
      <SystemSection
        title={t("updates.installedTitle")}
        description={t("updates.installedHint")}
      >
        {status.data ? (
          <FactList
            facts={[
              ...facts,
              ...(status.data.server.commit
                ? [
                    {
                      label: t("updates.build"),
                      value: `${status.data.server.commit.slice(0, 12)} · ${status.data.server.buildDate}`,
                    },
                  ]
                : []),
            ]}
          />
        ) : (
          <FactListSkeleton rows={4} />
        )}
      </SystemSection>
      <SystemSection title={t("updates.howTitle")}>
        <p className="max-w-prose text-sm text-muted-foreground">
          {managed ? t("updates.managedHow") : t("updates.containerHow")}
        </p>
      </SystemSection>
      <SystemSection
        title={t("updates.playersTitle")}
        description={t("updates.playersHint")}
        action={
          <PageLink to="/settings/player/updates">
            {t("updates.openPlayerUpdates")}
          </PageLink>
        }
      >
        {null}
      </SystemSection>
    </div>
  );
}
