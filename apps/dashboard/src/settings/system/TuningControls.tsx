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
import { ConfigurationList } from "./ConfigurationList";
import { WatchedJob } from "./MaintenanceJob";
import { FactListSkeleton, OwnerOnly, useInstallationStatus } from "./shared";
import { useMaintenanceOperation } from "./useOperation";

const MiB = 1024 * 1024;
type Section = "storage" | "performance";
type TuningKey = keyof ManagedTuningSettings;
const fields = {
  mediaWorkers: { min: 1, max: 32, unit: 1 },
  maxUploadBytes: { min: MiB, max: 2 ** 40, unit: MiB },
  mediaReservedBytes: { min: 1, max: 2 ** 40, unit: MiB },
  updateRetentionDays: { min: 1, max: 3650, unit: 1 },
  videoMaxWidth: { min: 16, max: 16384, unit: 1 },
  videoMaxHeight: { min: 16, max: 16384, unit: 1 },
  videoMaxFrameRate: { min: 1, max: 240, unit: 1 },
} satisfies Record<TuningKey, { min: number; max: number; unit: number }>;
const sectionFields: Record<Section, TuningKey[]> = {
  storage: ["maxUploadBytes", "mediaReservedBytes", "updateRetentionDays"],
  performance: [
    "mediaWorkers",
    "videoMaxWidth",
    "videoMaxHeight",
    "videoMaxFrameRate",
  ],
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
      settings[key] = draft[key] * fields[key].unit;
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
          const { min, max, unit } = fields[key];
          const fieldError = form.formState.errors[key];
          const inputId = `${id}-${key}`;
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
              <FieldDescription>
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
  if (!supported) return <ConfigurationList section={section} />;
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
        <ConfigurationList section={section} only={remaining[section]} />
      ) : null}
    </div>
  );
}
