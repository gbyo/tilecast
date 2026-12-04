import { useEffect, useId, useRef, useState } from "react";
import { useForm, type UseFormReturn } from "react-hook-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/client";
import {
  updateManagedTuning,
  type InstallationStatus,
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
import {
  ConnectionNotice,
  FactListSkeleton,
  OwnerOnly,
  SystemSection,
  useInstallationStatus,
} from "./shared";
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

type TuningFormProps = {
  view: ManagedTuningView;
  section: Section;
  editable: boolean;
  maintenance: boolean;
  available: boolean;
};

function useTuningOperation(section: Section) {
  const client = useQueryClient();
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
    if (
      operation.error instanceof ApiError &&
      operation.error.code === "configuration_changed"
    ) {
      void client.invalidateQueries({ queryKey: installationKeys.tuning });
    }
  }, [client, operation.error]);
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
  return { operation, job };
}

function settingsForDraft(
  baseline: ManagedTuningSettings,
  draft: ManagedTuningSettings,
  dirtyFields: Partial<Record<TuningKey, boolean>>,
  section: Section,
): ManagedTuningSettings {
  const sections: Section[] =
    section === "performance" ? ["performance", "scheduling"] : [section];
  // Retain untouched values exactly as read, including legacy values.
  const settings = { ...baseline };
  for (const key of sections.flatMap((part) => sectionFields[part])) {
    if (!dirtyFields[key]) continue;
    if (key === "logLevel") settings.logLevel = draft.logLevel;
    else if (key === "fontCatalog") settings.fontCatalog = draft.fontCatalog;
    else settings[key] = draft[key] * fields[key].unit;
  }
  return settings;
}

function useTuningDraft({
  view,
  section,
  editable,
  maintenance,
  available,
}: TuningFormProps) {
  const form = useForm<ManagedTuningSettings>({
    defaultValues: displayValues(view.settings),
  });
  const [baseline, setBaseline] = useState(view);
  const submitted = useRef<ManagedTuningSettings | undefined>(undefined);
  const { isDirty, dirtyFields } = form.formState;
  const { reset } = form;
  const changedRevision = baseline.revision !== view.revision;
  const { operation, job } = useTuningOperation(section);
  const busy =
    !available ||
    maintenance ||
    operation.pending ||
    jobBusy(operation.jobId, job.data, job.error);
  useEffect(() => {
    if (busy || !changedRevision) return;
    const ownSave =
      job.data?.status === "succeeded" &&
      submitted.current &&
      (Object.keys(view.settings) as TuningKey[]).every(
        (key) => view.settings[key] === submitted.current?.[key],
      );
    if (!isDirty || ownSave) {
      reset(displayValues(view.settings));
      setBaseline(view);
      submitted.current = undefined;
    }
  }, [busy, changedRevision, isDirty, job.data?.status, reset, view]);
  const submit = form.handleSubmit((draft) => {
    if (!editable || busy || changedRevision) return;
    const settings = settingsForDraft(
      baseline.settings,
      draft,
      dirtyFields,
      section,
    );
    submitted.current = settings;
    operation.run({ revision: baseline.revision, settings });
  });
  const resetDraft = (keepDirtyValues: boolean) => {
    reset(displayValues(view.settings), { keepDirtyValues });
    setBaseline(view);
    submitted.current = undefined;
  };
  return {
    form,
    baseline,
    isDirty,
    changedRevision,
    busy,
    operation,
    submit,
    resetDraft,
  };
}

function TuningFields({
  section,
  form,
  baseline,
  disabled,
}: {
  section: Section;
  form: UseFormReturn<ManagedTuningSettings>;
  baseline: ManagedTuningSettings;
  disabled: boolean;
}) {
  const { t } = useTranslation("system");
  const id = useId();
  return (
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
                disabled={disabled}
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
              disabled={disabled}
              aria-invalid={Boolean(fieldError)}
              aria-describedby={`${inputId}-hint`}
              {...form.register(key, {
                valueAsNumber: true,
                validate: (value) => {
                  // A carried legacy value can be read and retained even
                  // if it falls outside the new edit bounds.
                  if (value === displayValues(baseline)[key]) return true;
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
  );
}

function TuningForm(props: TuningFormProps) {
  const { t } = useTranslation("system");
  const { section, editable } = props;
  const {
    form,
    baseline,
    isDirty,
    changedRevision,
    busy,
    operation,
    submit,
    resetDraft,
  } = useTuningDraft(props);
  const fieldProps = {
    form,
    baseline: baseline.settings,
    disabled: !editable || busy,
  };
  return (
    <form
      noValidate
      className="grid max-w-xl gap-4"
      onSubmit={(event) => void submit(event)}
    >
      <TuningFields section={section} {...fieldProps} />
      {section === "performance" ? (
        <SystemSection
          title={t("tuning.schedulingTitle")}
          description={t("tuning.schedulingHint")}
        >
          <TuningFields section="scheduling" {...fieldProps} />
        </SystemSection>
      ) : null}
      {changedRevision && isDirty && !busy ? (
        <Alert>
          <AlertDescription>{t("tuning.conflict")}</AlertDescription>
          <Button
            type="button"
            variant="outline"
            disabled={!editable}
            onClick={() => resetDraft(true)}
          >
            {t("tuning.keepDraft")}
          </Button>
        </Alert>
      ) : null}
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
            <Button
              type="submit"
              disabled={busy || changedRevision || !isDirty}
            >
              {t("tuning.apply")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy || !isDirty}
              onClick={() => resetDraft(false)}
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

function tuningAvailability(
  status: InstallationStatus | undefined,
  error: unknown,
) {
  if (error || !status) return "unavailable";
  if (status.method === "container") return "unsupported";
  if (status.method !== "managed" || status.connection?.state !== "connected")
    return "unavailable";
  return status.operations.includes("tuning-settings")
    ? "supported"
    : "unsupported";
}

/** Container and older Supervisors keep their read-only configuration. */
export function TuningControls({ section }: { section: Section }) {
  const status = useInstallationStatus();
  const { isOwner } = useCapabilities();
  const availability = tuningAvailability(status.data, status.error);
  const supported = availability === "supported";
  const query = useQuery({
    ...installationQueries.tuning(),
    enabled: Boolean(supported),
  });
  const configurationSection =
    section === "scheduling" ? "performance" : section;
  const unsupported = availability === "unsupported";
  if (unsupported || (!supported && !query.data))
    return (
      <div className="grid gap-5">
        {!unsupported && section !== "general" ? (
          <ConnectionNotice status={status.data} error={status.error} />
        ) : null}
        <ConfigurationList
          section={configurationSection}
          only={fallbackKeys[section]}
        />
        {section === "performance" ? <SchedulingConfiguration /> : null}
      </div>
    );
  return (
    <div className="grid gap-5">
      {section !== "general" ? (
        <ConnectionNotice status={status.data} error={status.error} />
      ) : null}
      {query.error ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
        </Alert>
      ) : null}
      {query.data ? (
        <TuningForm
          view={query.data}
          section={section}
          editable={isOwner}
          maintenance={Boolean(status.data?.maintenance)}
          available={Boolean(supported && !query.error && !query.isFetching)}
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

function SchedulingConfiguration() {
  const { t } = useTranslation("system");
  return (
    <SystemSection
      title={t("tuning.schedulingTitle")}
      description={t("tuning.schedulingHint")}
    >
      <ConfigurationList section="performance" only={fallbackKeys.scheduling} />
    </SystemSection>
  );
}
