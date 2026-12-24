import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import type { ConfigurationSetting } from "../../api/domains/installation";
import { useCapabilities } from "../../auth/capabilities";
import { installationQueries } from "../../data/installation";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { formatBytes } from "../../lib/formatBytes";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { FactList, FactListSkeleton, type Fact } from "./shared";

/** Settings keys that Studio has a name for. */
const keys = [
  "TILECAST_PUBLIC_URL",
  "TILECAST_LOCAL_PLAYER_URL",
  "TILECAST_MAINTENANCE_MODE",
  "TILECAST_HTTP_ADDR",
  "TILECAST_COOKIE_SECURE",
  "TILECAST_MDNS_ENABLED",
  "TILECAST_WEBAUTHN_RP_ID",
  "TILECAST_WEBAUTHN_ORIGINS",
  "TILECAST_SMTP_HOST",
  "TILECAST_SMTP_PORT",
  "TILECAST_SMTP_USERNAME",
  "TILECAST_SMTP_TLS",
  "TILECAST_SMTP_ALLOW_INSECURE",
  "TILECAST_SMTP_ALLOW_PLAINTEXT_AUTH",
  "TILECAST_SMTP_PASSWORD",
  "TILECAST_MEDIA_ROOT",
  "TILECAST_BACKUP_ROOT",
  "TILECAST_UPDATE_ROOT",
  "TILECAST_PACKAGES_ROOT",
  "TILECAST_MAX_UPLOAD_BYTES",
  "TILECAST_MEDIA_RESERVED_FREE_BYTES",
  "TILECAST_BACKUP_RESERVED_FREE_BYTES",
  "TILECAST_KEEP_ORIGINALS",
  "TILECAST_UPDATE_RETENTION_DAYS",
  "TILECAST_MEDIA_WORKERS",
  "TILECAST_VIDEO_MAX_WIDTH",
  "TILECAST_VIDEO_MAX_HEIGHT",
  "TILECAST_VIDEO_MAX_FRAME_RATE",
  "TILECAST_MAX_SCHEDULES",
  "TILECAST_MAX_SCHEDULE_TARGETS",
  "TILECAST_SCHEDULE_PREFETCH_DAYS",
  "TILECAST_ENV",
  "TILECAST_LOG_LEVEL",
  "TILECAST_SESSION_TTL",
  "TILECAST_FONT_CATALOG_ENABLED",
  "TILECAST_MOSAIC_DISABLED",
  "TILECAST_DATABASE_URL",
  "TILECAST_PRESENTATION_NETWORK_KEY",
  "TILECAST_SUPERVISOR_TOKEN",
  "TILECAST_SECRETS_KEY_FILE",
] as const;
type Key = (typeof keys)[number];

function knownKey(key: string): Key | undefined {
  return keys.find((candidate) => candidate === key);
}

/** The settings of one System section, with who owns each value. */
export function ConfigurationList({
  section,
  only,
}: {
  section: ConfigurationSetting["section"];
  only?: readonly string[];
}) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const query = useQuery(installationQueries.configuration());
  const { isOwner } = useCapabilities();
  const status = useQuery(installationQueries.status());
  if (query.error)
    return (
      <Alert variant="destructive">
        <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
      </Alert>
    );
  if (!query.data) return <FactListSkeleton rows={3} />;
  const wanted = only ? new Set(only) : undefined;
  const settings = query.data.settings.filter(
    (setting) =>
      setting.section === section && (!wanted || wanted.has(setting.key)),
  );

  const display = (setting: ConfigurationSetting): string => {
    if (setting.secret)
      return setting.configured
        ? t("configuration.secretStored")
        : t("configuration.secretMissing");
    const value = setting.value ?? "";
    if (value === "") return t("configuration.notSet");
    if (value === "true") return t("configuration.on");
    if (value === "false") return t("configuration.off");
    if (setting.key.endsWith("_BYTES") && /^\d+$/.test(value))
      return formatBytes(Number(value), locale);
    return value;
  };

  const owner = (setting: ConfigurationSetting): string => {
    if (
      setting.editableThrough &&
      isOwner &&
      !status.error &&
      status.data?.connection?.state === "connected"
    )
      return t("configuration.owners.editable");
    if (setting.owner === "installation")
      return t("configuration.owners.installation");
    if (setting.owner === "external")
      return setting.matchesDefault
        ? t("configuration.owners.externalDefault")
        : t("configuration.owners.external");
    return t("configuration.owners.default");
  };

  const facts: Fact[] = settings.map((setting) => {
    const key = knownKey(setting.key);
    return {
      label: key ? t(`configuration.keys.${key}`) : setting.key,
      value: display(setting),
      hint: owner(setting),
    };
  });
  if (facts.length === 0) return null;
  return <FactList facts={facts} />;
}
