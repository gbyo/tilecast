import { useEffect, useId } from "react";
import { useForm } from "react-hook-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  updateManagedTuning,
  type ManagedTuningSettings,
  type ManagedTuningView,
} from "../../api/domains/installation";
import { useCapabilities } from "../../auth/capabilities";
import {
  installationKeys,
  installationQueries,
  jobBusy,
  jobFinished,
} from "../../data/installation";
import { apiErrorMessage } from "../../i18n";
import { Button } from "../../components/ui/button";
import { Alert, AlertDescription } from "../../components/ui/alert";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "../../components/ui/native-select";
import { ConfigurationList } from "./ConfigurationList";
import { WatchedJob } from "./MaintenanceJob";
import { FactListSkeleton, OwnerOnly, useInstallationStatus } from "./shared";
import { useMaintenanceOperation } from "./useOperation";

const MiB = 1024 * 1024;
type Section = "storage" | "performance" | "general" | "scheduling";
type TuningKey = keyof ManagedTuningSettings;
type NumericTuningKey = Exclude<TuningKey, "logLevel" | "fontCatalog">;
const fields = {
  mediaWorkers: { min: 1, max: 32, unit: 1 },
  maxUploadBytes: { min: MiB, max: 2 ** 40, unit: MiB },
  mediaReservedBytes: { min: 1, max: 2 ** 40, unit: MiB },
  updateRetentionDays: { min: 1, max: 3650, unit: 1 },
  videoMaxWidth: { min: 16, max: 16384, unit: 1 },
  videoMaxHeight: { min: 16, max: 16384, unit: 1 },
  videoMaxFrameRate: { min: 1, max: 240, unit: 1 },
  maxSchedules: { min: 1, max: 10000, unit: 1 },
  maxScheduleTargets: { min: 1, max: 1000, unit: 1 },
  prefetchDays: { min: 1, max: 365, unit: 1 },
} satisfies Record<
  NumericTuningKey,
  { min: number; max: number; unit: number }
>;
const logLevels = ["debug", "info", "warn", "error"] as const;
const catalogStates = ["enabled", "disabled"] as const;
const sectionFields: Record<Section, TuningKey[]> = {
  storage: ["maxUploadBytes", "mediaReservedBytes", "updateRetentionDays"],
  performance: [
    "mediaWorkers",
    "videoMaxWidth",
    "videoMaxHeight",
    "videoMaxFrameRate",
  ],
  general: ["logLevel", "fontCatalog"],
  scheduling: ["maxSchedules", "maxScheduleTargets", "prefetchDays"],
};
const remaining: Record<Section, string[]> = {
  storage: [
    "TILECAST_MEDIA_ROOT",
    "TILECAST_BACKUP_ROOT",
    "TILECAST_UPDATE_ROOT",
    "TILECAST_PACKAGES_ROOT",
    "TILECAST_BACKUP_RESERVED_FREE_BYTES",
    "TILECAST_KEEP_ORIGINALS",
  ],
  performance: [],
  general: ["TILECAST_ENV", "TILECAST_SESSION_TTL", "TILECAST_MOSAIC_DISABLED"],
  scheduling: [],
};
const fallbackKeys: Partial<Record<Section, string[]>> = {
  performance: [
    "TILECAST_MEDIA_WORKERS",
    "TILECAST_VIDEO_MAX_WIDTH",
    "TILECAST_VIDEO_MAX_HEIGHT",
    "TILECAST_VIDEO_MAX_FRAME_RATE",
  ],
  scheduling: [
    "TILECAST_MAX_SCHEDULES",
    "TILECAST_MAX_SCHEDULE_TARGETS",
    "TILECAST_SCHEDULE_PREFETCH_DAYS",
  ],
  general: [
    "TILECAST_LOG_LEVEL",
    "TILECAST_FONT_CATALOG_ENABLED",
    ...remaining.general,
  ],
};

function displayValues(settings: ManagedTuningSettings): ManagedTuningSettings {
  return {
    ...settings,
    maxUploadBytes: settings.maxUploadBytes / MiB,
    mediaReservedBytes: settings.mediaReservedBytes / MiB,
  };
}

function TuningForm({
  view,
  section,
  editable,
  maintenance,
}: {
  view: ManagedTuningView;
  section: Section;
  editable: boolean;
  maintenance: boolean;
}) {
  const { t } = useTranslation("system");
  const id = useId();
  const client = useQueryClient();
  const form = useForm<ManagedTuningSettings>({
    defaultValues: displayValues(view.settings),
  });
  const operation = useMaintenanceOperation(
    updateManagedTuning,
    `tuning-${section}`,
  );
  const job = useQuery({
    ...installationQueries.job(operation.jobId ?? ""),
    enabled: Boolean(operation.jobId),
  });
  const finished = jobFinished(job.data);
  useEffect(() => {
    if (!finished) return;
    for (const queryKey of [
      installationKeys.tuning,
      installationKeys.configuration,
      installationKeys.resources,
      installationKeys.storage,
    ])
      void client.invalidateQueries({ queryKey });
  }, [client, finished, operation.jobId]);
  const busy =
    maintenance ||
    operation.pending ||
    jobBusy(operation.jobId, job.data, job.error);
  const submit = form.handleSubmit((draft) => {
    // The untouched section is sent exactly as read, not rounded or
    // reinterpreted. A stale generation cannot overwrite another change.
    const settings = { ...view.settings };
    for (const key of sectionFields[section]) {
      if (key === "logLevel") settings.logLevel = draft.logLevel;
      else if (key === "fontCatalog") settings.fontCatalog = draft.fontCatalog;
      else settings[key] = draft[key] * fields[key].unit;
    }
    operation.run({ revision: view.revision, settings });
  });
  return (
    <form
      noValidate
      className="grid max-w-xl gap-4"
      onSubmit={(event) => void submit(event)}
    >
      <FieldGroup>
        {sectionFields[section].map((key) => {
          const fieldError = form.formState.errors[key];
          const inputId = `${id}-${key}`;
          if (key === "logLevel" || key === "fontCatalog") {
            const options = key === "logLevel" ? logLevels : catalogStates;
            return (
              <Field key={key} data-invalid={Boolean(fieldError)}>
                <FieldLabel htmlFor={inputId}>
                  {t(`tuning.fields.${key}.label`)}
                </FieldLabel>
                <NativeSelect
                  id={inputId}
                  className="w-full"
                  disabled={!editable || busy}
                  aria-invalid={Boolean(fieldError)}
                  aria-describedby={`${inputId}-hint`}
                  {...form.register(key, { required: true })}
                >
                  {options.map((option) => (
                    <NativeSelectOption key={option} value={option}>
                      {t(`tuning.options.${option}`)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <FieldDescription id={`${inputId}-hint`}>
                  {t(`tuning.fields.${key}.hint`)}
                </FieldDescription>
                <FieldError>{fieldError?.message}</FieldError>
              </Field>
            );
          }
          const { min, max, unit } = fields[key];
          return (
            <Field key={key} data-invalid={Boolean(fieldError)}>
              <FieldLabel htmlFor={inputId}>
                {t(`tuning.fields.${key}.label`)}
              </FieldLabel>
              <Input
                id={inputId}
                type="number"
                inputMode={unit === 1 ? "numeric" : "decimal"}
                min={min / unit}
                max={max / unit}
                step={unit === 1 ? 1 : "any"}
                disabled={!editable || busy}
                aria-invalid={Boolean(fieldError)}
                aria-describedby={`${inputId}-hint`}
                {...form.register(key, {
                  valueAsNumber: true,
                  validate: (value) => {
                    const normalized = value * unit;
                    return (
                      (Number.isSafeInteger(normalized) &&
                        normalized >= min &&
                        normalized <= max) ||
                      t("tuning.invalid", { min: min / unit, max: max / unit })
                    );
                  },
                })}
              />
              <FieldDescription id={`${inputId}-hint`}>
                {t(`tuning.fields.${key}.hint`)}
              </FieldDescription>
              <FieldError>{fieldError?.message}</FieldError>
            </Field>
          );
        })}
      </FieldGroup>
      {operation.error ? (
        <Alert variant="destructive">
          <AlertDescription>
            {apiErrorMessage(operation.error)}
          </AlertDescription>
        </Alert>
      ) : null}
      {editable ? (
        <div className="grid gap-2">
          <p className="text-sm text-muted-foreground">
            {t("tuning.restartHint")}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !form.formState.isDirty}>
              {t("tuning.apply")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy || !form.formState.isDirty}
              onClick={() => form.reset()}
            >
              {t("tuning.discard")}
            </Button>
          </div>
        </div>
      ) : (
        <OwnerOnly />
      )}
      {operation.jobId ? (
        <div className="rounded-xl bg-muted/40 p-4">
          <WatchedJob id={operation.jobId} />
        </div>
      ) : null}
    </form>
  );
}

/** Container and older Supervisors keep their read-only configuration. */
export function TuningControls({ section }: { section: Section }) {
  const status = useInstallationStatus();
  const { isOwner } = useCapabilities();
  const supported =
    !status.error &&
    status.data?.method === "managed" &&
    status.data.connection?.state === "connected" &&
    status.data.operations.includes("tuning-settings");
  const query = useQuery({
    ...installationQueries.tuning(),
    enabled: Boolean(supported),
  });
  const configurationSection =
    section === "scheduling" ? "performance" : section;
  if (!supported)
    return (
      <ConfigurationList
        section={configurationSection}
        only={fallbackKeys[section]}
      />
    );
  return (
    <div className="grid gap-5">
      {query.error ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
        </Alert>
      ) : query.data ? (
        <TuningForm
          key={query.data.revision}
          view={query.data}
          section={section}
          editable={isOwner}
          maintenance={Boolean(status.data?.maintenance)}
        />
      ) : (
        <FactListSkeleton rows={sectionFields[section].length} />
      )}
      {remaining[section].length ? (
        <ConfigurationList
          section={configurationSection}
          only={remaining[section]}
        />
      ) : null}
    </div>
  );
}
