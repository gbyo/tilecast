import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm, type UseFormReturn } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { CloudUpload, KeyRound, ShieldCheck } from "lucide-react";
import {
  checkManagedOffsite,
  configureManagedOffsite,
  copyManagedBackupOffsite,
  pruneManagedOffsite,
  scanManagedHostKey,
  stageManagedOffsiteSnapshot,
  type ManagedHostKey,
  type ManagedOffsite,
  type ManagedOffsiteChange,
} from "../../api/domains/installation";
import { useAuth } from "../../auth/AuthProvider";
import { installationKeys, installationQueries } from "../../data/installation";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { formatBytes } from "../../lib/formatBytes";
import { formatDateTime } from "../../lib/dateTime";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../components/ui/collapsible";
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
import { Switch } from "../../components/ui/switch";
import { WatchedJob } from "./MaintenanceJob";
import {
  HostCommand,
  Loading,
  StatusText,
  useInstallationStatus,
} from "./shared";
import { useMaintenanceOperation } from "./useOperation";
import { confirmedSftpKey } from "./backupHostKey";

type T = TFunction<"system">;

/**
 * Off-site backups and update recovery points of a Tilecast Managed
 * installation. The Server keeps making the archives; the Supervisor copies
 * them to a Restic repository it encrypts. Container installations keep the
 * backup list above and copy archives with their own tools.
 */
export function ManagedBackups({
  latestArchiveId,
}: {
  latestArchiveId?: string;
}) {
  const { t } = useTranslation("system");
  const status = useInstallationStatus();
  const managed = status.data?.method === "managed";
  const connected = managed && status.data?.connection?.state === "connected";
  if (!status.data) return null;
  if (!managed)
    return (
      <section className="grid gap-2 rounded-xl border border-border p-4">
        <h3 className="text-base font-semibold">{t("backups.offsiteTitle")}</h3>
        <p className="text-sm text-muted-foreground">
          {t("backups.containerOffsite")}
        </p>
      </section>
    );
  if (!connected)
    return (
      <section className="grid gap-2 rounded-xl border border-border p-4">
        <h3 className="text-base font-semibold">{t("backups.offsiteTitle")}</h3>
        <p className="text-sm text-muted-foreground">
          {t("backups.supervisorAway")}
        </p>
      </section>
    );
  return (
    <>
      <OffsiteSection latestArchiveId={latestArchiveId} />
      <RecoveryPoints />
    </>
  );
}

function OffsiteSection({ latestArchiveId }: { latestArchiveId?: string }) {
  const { t } = useTranslation("system");
  const query = useQuery(installationQueries.offsite());
  const [editing, setEditing] = useState(false);
  const operation = useMaintenanceOperation(
    (input: OffsiteAction, csrf: string) => {
      switch (input.kind) {
        case "copy":
          return copyManagedBackupOffsite(input.archiveId ?? "", csrf);
        case "check":
          return checkManagedOffsite(false, csrf);
        case "full":
          return checkManagedOffsite(true, csrf);
        case "prune":
          return pruneManagedOffsite(csrf);
      }
    },
    "offsite",
  );
  if (!query.data) {
    if (query.error)
      return (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
        </Alert>
      );
    return <Loading label={t("backups.offsiteLoading")} />;
  }
  const view = query.data;
  return (
    <section
      className="grid gap-4 rounded-xl border border-border p-4"
      aria-labelledby="offsite-title"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <h3
            id="offsite-title"
            className="flex items-center gap-2 text-base font-semibold"
          >
            <CloudUpload aria-hidden="true" className="size-4" />
            {t("backups.offsiteTitle")}
          </h3>
          <p className="max-w-prose text-sm text-muted-foreground">
            {t("backups.offsiteHint")}
          </p>
        </div>
        {!editing ? (
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            {view.configured
              ? t("backups.offsiteChange")
              : t("backups.offsiteSetUp")}
          </Button>
        ) : null}
      </div>
      {!view.resticAvailable ? (
        <Alert>
          <AlertTitle>{t("backups.resticMissingTitle")}</AlertTitle>
          <AlertDescription className="grid gap-2">
            {t("backups.resticMissing")}
            <HostCommand command="sudo apt-get install restic" />
          </AlertDescription>
        </Alert>
      ) : null}
      {!editing ? <OffsiteSummary view={view} /> : null}
      {view.configured && !editing ? (
        <OffsiteActions
          latestArchiveId={latestArchiveId}
          pending={operation.pending}
          run={operation.run}
        />
      ) : null}
      {operation.error ? (
        <Alert variant="destructive">
          <AlertDescription>
            {apiErrorMessage(operation.error)}
          </AlertDescription>
        </Alert>
      ) : null}
      {operation.jobId ? (
        <div className="grid gap-2 rounded-lg border p-3">
          <WatchedJob id={operation.jobId} />
          <Button
            variant="ghost"
            size="sm"
            className="w-fit"
            onClick={operation.dismiss}
          >
            {t("updates.dismiss")}
          </Button>
        </div>
      ) : null}
      {editing ? (
        <DestinationForm view={view} onDone={() => setEditing(false)} />
      ) : null}
      {view.configured && !editing ? <Snapshots /> : null}
    </section>
  );
}

function LastCheck({ status }: { status: OffsiteStatus }) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const check = status.lastCheck;
  if (!check) return <>{t("backups.never")}</>;
  let key:
    | "backups.lastFailure"
    | "backups.lastCheckFull"
    | "backups.lastCheckMetadata" = "backups.lastCheckMetadata";
  if (!check.ok) key = "backups.lastFailure";
  else if (check.full) key = "backups.lastCheckFull";
  return (
    <StatusText tone={check.ok ? "success" : "danger"}>
      {t(key, { time: formatDateTime(check.at, locale) })}
    </StatusText>
  );
}

function OffsiteDetails({ view }: { view: ManagedOffsite }) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const status = view.status as OffsiteStatus;
  return (
    <dl className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-[auto_1fr]">
      <dt className="text-muted-foreground">{t("backups.destination")}</dt>
      <dd className="break-all">{view.description}</dd>
      <dt className="text-muted-foreground">{t("backups.retention")}</dt>
      <dd>
        {t("backups.retentionValue", {
          daily: view.retention.keepDaily,
          weekly: view.retention.keepWeekly,
          monthly: view.retention.keepMonthly,
        })}
      </dd>
      <dt className="text-muted-foreground">{t("backups.automaticCopies")}</dt>
      <dd>{view.automaticCopies ? t("common.on") : t("common.off")}</dd>
      <dt className="text-muted-foreground">{t("backups.lastCopy")}</dt>
      <dd>
        {status.lastCopy
          ? t("backups.lastCopyValue", {
              time: formatDateTime(status.lastCopy.at, locale),
              added: formatBytes(status.lastCopy.addedBytes, locale),
            })
          : t("backups.never")}
      </dd>
      <dt className="text-muted-foreground">{t("backups.lastCheck")}</dt>
      <dd>
        <LastCheck status={status} />
      </dd>
    </dl>
  );
}

function OffsiteSummary({ view }: { view: ManagedOffsite }) {
  const { t } = useTranslation("system");
  const status = view.status as OffsiteStatus;
  return (
    <>
      {view.configured ? <OffsiteDetails view={view} /> : null}
      {view.sameDisk ? (
        <Alert>
          <AlertDescription>{t("backups.sameDisk")}</AlertDescription>
        </Alert>
      ) : null}
      {status.lastFailure ? (
        <Alert variant="destructive">
          <AlertTitle>{t("backups.lastFailure")}</AlertTitle>
          <AlertDescription>
            {offsiteError(
              t,
              status.lastFailure.code,
              status.lastFailure.message,
            )}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

type OffsiteAction = {
  kind: "copy" | "check" | "full" | "prune";
  archiveId?: string;
};

function OffsiteActions({
  latestArchiveId,
  pending,
  run,
}: {
  latestArchiveId?: string;
  pending: boolean;
  run: (input: OffsiteAction) => void;
}) {
  const { t } = useTranslation("system");
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        size="sm"
        disabled={!latestArchiveId || pending}
        onClick={() => run({ kind: "copy", archiveId: latestArchiveId })}
      >
        {t("backups.copyLatest")}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() => run({ kind: "check" })}
      >
        {t("backups.checkMetadata")}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() => run({ kind: "full" })}
      >
        {t("backups.checkFull")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={pending}
        onClick={() => run({ kind: "prune" })}
      >
        {t("backups.prune")}
      </Button>
    </div>
  );
}

type OffsiteStatus = {
  lastCopy?: {
    at: string;
    archive: string;
    snapshotId: string;
    sizeBytes: number;
    addedBytes: number;
  };
  lastCheck?: { at: string; full: boolean; ok: boolean; code?: string };
  lastRecoveryMaterial?: string;
  lastFailure?: {
    at: string;
    operation: string;
    code: string;
    message: string;
  };
};

const offsiteErrors = [
  "restic_unavailable",
  "wrong_password",
  "repository_missing",
  "repository_locked",
  "host_key_mismatch",
  "repository_unreachable",
  "copy_incomplete",
  "repository_corrupt",
  "credentials_missing",
  "destination_refused",
] as const;

function offsiteError(t: T, code: string, message: string) {
  const known = offsiteErrors.find((value) => value === code);
  return known ? t(`backups.errors.${known}`) : message;
}

const passwordMinimum = 16;

function makeDestinationSchema(t: T, view: ManagedOffsite) {
  const required = z.string().trim().min(1, t("backups.form.required"));
  return z
    .object({
      type: z.enum(["local", "sftp", "s3"]),
      root: z.string(),
      directory: z.string().trim(),
      host: z.string().trim(),
      port: z.coerce.number().int().min(1).max(65535),
      user: z.string().trim(),
      path: z.string().trim(),
      endpoint: z.string().trim(),
      bucket: z.string().trim(),
      prefix: z.string().trim(),
      region: z.string().trim(),
      accessKeyId: z.string().trim(),
      secretAccessKey: z.string(),
      replaceS3Key: z.boolean(),
      repositoryPassword: z.string(),
      replacePassword: z.boolean(),
      savedPassword: z.boolean(),
      keepDaily: z.coerce.number().int().min(0).max(1000),
      keepWeekly: z.coerce.number().int().min(0).max(1000),
      keepMonthly: z.coerce.number().int().min(0).max(1000),
      automaticCopies: z.boolean(),
      create: z.boolean(),
      currentPassword: required,
    })
    .superRefine((value, context) => {
      const issue = (path: string, message: string) =>
        context.addIssue({ code: "custom", path: [path], message });
      if (value.type === "local") {
        if (!value.root) issue("root", t("backups.form.required"));
        if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(value.directory))
          issue("directory", t("backups.form.directoryInvalid"));
      }
      if (value.type === "sftp") {
        if (!value.host) issue("host", t("backups.form.required"));
        if (!value.user) issue("user", t("backups.form.required"));
        if (!value.path) issue("path", t("backups.form.required"));
      }
      if (value.type === "s3") {
        if (!/^https:\/\/[^/\s]+\/?$/.test(value.endpoint))
          issue("endpoint", t("backups.form.endpointInvalid"));
        if (!value.bucket) issue("bucket", t("backups.form.required"));
        const needsKey =
          value.replaceS3Key ||
          !view.credentialsSet ||
          view.destination?.type !== "s3";
        if (
          needsKey &&
          (!value.accessKeyId || value.secretAccessKey.length < 8)
        )
          issue("secretAccessKey", t("backups.form.s3KeyRequired"));
      }
      const needsPassword = value.replacePassword || !view.passwordSet;
      if (needsPassword && value.repositoryPassword.length < passwordMinimum)
        issue(
          "repositoryPassword",
          t("backups.form.passwordShort", { count: passwordMinimum }),
        );
      if (needsPassword && !value.savedPassword)
        issue("savedPassword", t("backups.form.passwordSaved"));
      if (value.keepDaily + value.keepWeekly + value.keepMonthly === 0)
        issue("keepDaily", t("backups.form.retentionEmpty"));
    });
}

type DestinationValues = z.input<ReturnType<typeof makeDestinationSchema>>;
type DestinationOutput = z.output<ReturnType<typeof makeDestinationSchema>>;

/** A random repository password, made in the browser and shown once. */
function generatePassword() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .replace(/(.{8})(?!$)/g, "$1-");
}

/** The form values of the stored destination, or of a new one. */
function destinationDefaults(view: ManagedOffsite): DestinationValues {
  const destination = view.destination;
  return {
    type: destination?.type ?? (view.approvedRoots.length > 0 ? "local" : "s3"),
    root: destination?.local?.root ?? view.approvedRoots[0] ?? "",
    directory: destination?.local?.directory ?? "tilecast",
    host: destination?.sftp?.host ?? "",
    port: destination?.sftp?.port ?? 22,
    user: destination?.sftp?.user ?? "",
    path: destination?.sftp?.path ?? "tilecast",
    endpoint: destination?.s3?.endpoint ?? "",
    bucket: destination?.s3?.bucket ?? "",
    prefix: destination?.s3?.prefix ?? "",
    region: destination?.s3?.region ?? "",
    accessKeyId: "",
    secretAccessKey: "",
    replaceS3Key: false,
    repositoryPassword: "",
    replacePassword: !view.passwordSet,
    savedPassword: false,
    keepDaily: view.retention.keepDaily,
    keepWeekly: view.retention.keepWeekly,
    keepMonthly: view.retention.keepMonthly,
    automaticCopies: view.configured ? view.automaticCopies : true,
    create: !view.configured,
    currentPassword: "",
  };
}

function destinationOf(
  values: DestinationOutput,
  hostKey: string | undefined,
): ManagedOffsiteChange["destination"] {
  switch (values.type) {
    case "local":
      return {
        type: "local",
        local: { root: values.root, directory: values.directory },
      };
    case "sftp":
      return {
        type: "sftp",
        sftp: {
          host: values.host.toLowerCase(),
          port: values.port,
          user: values.user,
          path: values.path,
          hostKey: hostKey ?? "",
        },
      };
    default:
      return {
        type: "s3",
        s3: {
          endpoint: values.endpoint.replace(/\/$/, ""),
          bucket: values.bucket,
          ...(values.prefix ? { prefix: values.prefix } : {}),
          ...(values.region ? { region: values.region } : {}),
        },
      };
  }
}

/** The change request the form sends. Credentials are sent only when replaced. */
function offsiteChangeOf(
  values: DestinationOutput,
  options: {
    replacePassword: boolean;
    replaceS3Key: boolean;
    hostKey: string | undefined;
  },
): ManagedOffsiteChange {
  return {
    destination: destinationOf(values, options.hostKey),
    retention: {
      keepDaily: values.keepDaily,
      keepWeekly: values.keepWeekly,
      keepMonthly: values.keepMonthly,
    },
    automaticCopies: values.automaticCopies,
    create: values.create,
    password: options.replacePassword
      ? { action: "replace", value: values.repositoryPassword }
      : { action: "keep" },
    s3Key:
      values.type === "s3" && options.replaceS3Key
        ? {
            action: "replace",
            accessKeyId: values.accessKeyId,
            secretAccessKey: values.secretAccessKey,
          }
        : { action: "keep" },
    currentPassword: values.currentPassword,
  };
}

/**
 * The SFTP host key the form may send: a scanned key only after the Owner
 * confirms it for the endpoint that was scanned, or the stored key while the
 * endpoint is unchanged.
 */
function useSftpTrust(form: DestinationFormState, view: ManagedOffsite) {
  const auth = useAuth();
  const client = useQueryClient();
  const destination = view.destination;
  const [hostKey, setHostKey] = useState<ManagedHostKey | undefined>();
  const [hostKeyConfirmed, setHostKeyConfirmed] = useState(false);
  const [scannedEndpoint, setScannedEndpoint] = useState<string>();
  const scan = useMutation({
    mutationFn: (endpoint: { host: string; port: number }) =>
      scanManagedHostKey(endpoint, auth.status?.csrfToken ?? ""),
    retry: false,
    onSuccess: (key, endpoint) => {
      setScannedEndpoint(
        `${endpoint.host.trim().toLowerCase()}:${endpoint.port}`,
      );
      setHostKey(key);
      setHostKeyConfirmed(false);
      void client.invalidateQueries({ queryKey: installationKeys.offsite });
    },
  });
  const existingHostKey =
    destination?.type === "sftp" ? destination.sftp?.hostKey : undefined;
  const endpoint = `${form
    .watch("host")
    .trim()
    .toLowerCase()}:${Number(form.watch("port"))}`;
  const existingEndpoint = destination?.sftp
    ? `${destination.sftp.host.toLowerCase()}:${destination.sftp.port}`
    : undefined;
  const confirmedKey = confirmedSftpKey({
    endpoint,
    existingEndpoint,
    existingHostKey,
    scannedEndpoint,
    scannedKey: hostKey,
    confirmed: hostKeyConfirmed,
  });
  return {
    confirmedKey,
    ready: Boolean(confirmedKey) && !scan.isPending && !scan.error,
    fields: {
      hostKey,
      hostKeyConfirmed,
      scannedEndpoint,
      endpoint,
      existingHostKey,
      existingEndpoint,
      scanning: scan.isPending,
      scanError: scan.error,
      onConfirm: setHostKeyConfirmed,
      onScan: () => {
        setHostKeyConfirmed(false);
        scan.mutate({
          host: form.getValues("host"),
          port: Number(form.getValues("port")),
        });
      },
    },
  };
}

function DestinationForm({
  view,
  onDone,
}: {
  view: ManagedOffsite;
  onDone: () => void;
}) {
  const { t } = useTranslation("system");
  const client = useQueryClient();
  const form = useForm<DestinationValues, unknown, DestinationOutput>({
    resolver: zodResolver(makeDestinationSchema(t, view)),
    defaultValues: destinationDefaults(view),
  });
  const operation = useMaintenanceOperation(
    (input: ManagedOffsiteChange, csrf: string) =>
      configureManagedOffsite(input, csrf),
    "offsite-configure",
  );
  const sftp = useSftpTrust(form, view);
  const type = form.watch("type");
  const replacePassword = form.watch("replacePassword") || !view.passwordSet;
  const replaceS3Key =
    form.watch("replaceS3Key") ||
    !view.credentialsSet ||
    view.destination?.type !== "s3";
  const errors = form.formState.errors;
  const sftpBlocked = type === "sftp" && !sftp.ready;
  const submit = form.handleSubmit((values) => {
    if (values.type === "sftp" && !sftp.ready) return;
    const change = offsiteChangeOf(values, {
      replacePassword,
      replaceS3Key,
      hostKey: sftp.confirmedKey,
    });
    operation.run(change, {
      onSuccess: () => {
        form.setValue("currentPassword", "");
        form.setValue("repositoryPassword", "");
        form.setValue("secretAccessKey", "");
      },
    });
  });
  return (
    <form
      className="grid gap-5"
      onSubmit={(event) => void submit(event)}
      noValidate
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="offsite-type">
            {t("backups.form.type")}
          </FieldLabel>
          <NativeSelect id="offsite-type" {...form.register("type")}>
            <NativeSelectOption value="local">
              {t("backups.form.types.local")}
            </NativeSelectOption>
            <NativeSelectOption value="sftp">
              {t("backups.form.types.sftp")}
            </NativeSelectOption>
            <NativeSelectOption value="s3">
              {t("backups.form.types.s3")}
            </NativeSelectOption>
          </NativeSelect>
          <FieldDescription>
            {t(`backups.form.typeHints.${type}`)}
          </FieldDescription>
        </Field>
        {type === "local" ? (
          <LocalDestinationFields form={form} view={view} />
        ) : null}
        {type === "sftp" ? (
          <SftpDestinationFields form={form} view={view} {...sftp.fields} />
        ) : null}
        {type === "s3" ? (
          <S3DestinationFields
            form={form}
            view={view}
            replaceS3Key={replaceS3Key}
          />
        ) : null}
      </FieldGroup>

      <RepositoryPasswordFields
        form={form}
        view={view}
        replacePassword={replacePassword}
      />

      <RetentionFields form={form} />

      <Field
        data-invalid={Boolean(errors.currentPassword)}
        className="max-w-sm"
      >
        <FieldLabel htmlFor="offsite-current-password">
          {t("updates.password")}
        </FieldLabel>
        <Input
          id="offsite-current-password"
          type="password"
          autoComplete="current-password"
          {...form.register("currentPassword")}
        />
        <FieldError>{errors.currentPassword?.message}</FieldError>
      </Field>
      {sftpBlocked ? (
        <p className="text-sm text-muted-foreground">
          {t("backups.form.hostKeyRequired")}
        </p>
      ) : null}
      {operation.error ? (
        <Alert variant="destructive">
          <AlertDescription>
            {apiErrorMessage(operation.error)}
          </AlertDescription>
        </Alert>
      ) : null}
      {operation.jobId ? <WatchedJob id={operation.jobId} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={operation.pending || sftpBlocked}>
          {t("backups.form.save")}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            operation.dismiss();
            onDone();
            void client.invalidateQueries({
              queryKey: installationKeys.offsite,
            });
          }}
        >
          {operation.jobId ? t("backups.form.close") : t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}

type DestinationFormState = UseFormReturn<
  DestinationValues,
  unknown,
  DestinationOutput
>;

type DestinationFieldProps = {
  form: DestinationFormState;
  view: ManagedOffsite;
};

function LocalDestinationFields({ form, view }: DestinationFieldProps) {
  const { t } = useTranslation("system");
  const errors = form.formState.errors;
  return view.approvedRoots.length === 0 ? (
    <Alert>
      <AlertTitle>{t("backups.form.noRootsTitle")}</AlertTitle>
      <AlertDescription className="grid gap-2">
        {t("backups.form.noRoots")}
        <HostCommand command="sudo tilecast-admin backup root approve /mnt/tilecast-backups" />
      </AlertDescription>
    </Alert>
  ) : (
    <>
      <Field data-invalid={Boolean(errors.root)}>
        <FieldLabel htmlFor="offsite-root">{t("backups.form.root")}</FieldLabel>
        <NativeSelect id="offsite-root" {...form.register("root")}>
          {view.approvedRoots.map((root) => (
            <NativeSelectOption key={root} value={root}>
              {root}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldDescription>{t("backups.form.rootHint")}</FieldDescription>
        <FieldError>{errors.root?.message}</FieldError>
      </Field>
      <Field data-invalid={Boolean(errors.directory)}>
        <FieldLabel htmlFor="offsite-directory">
          {t("backups.form.directory")}
        </FieldLabel>
        <Input id="offsite-directory" {...form.register("directory")} />
        <FieldError>{errors.directory?.message}</FieldError>
      </Field>
    </>
  );
}

function SftpDestinationFields({
  form,
  view,
  hostKey,
  hostKeyConfirmed,
  scannedEndpoint,
  endpoint,
  existingHostKey,
  existingEndpoint,
  scanning,
  scanError,
  onConfirm,
  onScan,
}: DestinationFieldProps & {
  hostKey?: ManagedHostKey;
  hostKeyConfirmed: boolean;
  scannedEndpoint?: string;
  endpoint: string;
  existingHostKey?: string;
  existingEndpoint?: string;
  scanning: boolean;
  scanError: unknown;
  onConfirm: (confirmed: boolean) => void;
  onScan: () => void;
}) {
  const { t } = useTranslation("system");
  const errors = form.formState.errors;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
        <Field data-invalid={Boolean(errors.host)}>
          <FieldLabel htmlFor="offsite-host">
            {t("backups.form.host")}
          </FieldLabel>
          <Input
            id="offsite-host"
            autoComplete="off"
            {...form.register("host")}
          />
          <FieldError>{errors.host?.message}</FieldError>
        </Field>
        <Field data-invalid={Boolean(errors.port)}>
          <FieldLabel htmlFor="offsite-port">
            {t("backups.form.port")}
          </FieldLabel>
          <Input
            id="offsite-port"
            inputMode="numeric"
            {...form.register("port")}
          />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field data-invalid={Boolean(errors.user)}>
          <FieldLabel htmlFor="offsite-user">
            {t("backups.form.user")}
          </FieldLabel>
          <Input
            id="offsite-user"
            autoComplete="off"
            {...form.register("user")}
          />
          <FieldError>{errors.user?.message}</FieldError>
        </Field>
        <Field data-invalid={Boolean(errors.path)}>
          <FieldLabel htmlFor="offsite-path">
            {t("backups.form.path")}
          </FieldLabel>
          <Input id="offsite-path" {...form.register("path")} />
          <FieldError>{errors.path?.message}</FieldError>
        </Field>
      </div>
      <div className="grid gap-3 rounded-lg bg-muted/40 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <KeyRound aria-hidden="true" className="size-4" />
          <p className="text-sm font-medium">
            {t("backups.form.hostKeyTitle")}
          </p>
        </div>
        <p className="text-sm text-muted-foreground">
          {t("backups.form.hostKeyHint")}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          disabled={scanning || !form.watch("host")}
          onClick={onScan}
        >
          {t("backups.form.fetchHostKey")}
        </Button>
        {scanError ? (
          <Alert variant="destructive">
            <AlertDescription>{apiErrorMessage(scanError)}</AlertDescription>
          </Alert>
        ) : null}
        {hostKey && scannedEndpoint === endpoint ? (
          <div className="grid gap-2 text-sm">
            <p>
              {t("backups.form.fingerprint")}{" "}
              <code className="break-all font-mono text-xs">
                {hostKey.fingerprint}
              </code>
            </p>
            <label className="flex items-start gap-2">
              <Checkbox
                checked={hostKeyConfirmed}
                onCheckedChange={(checked) => onConfirm(checked === true)}
              />
              <span>{t("backups.form.confirmFingerprint")}</span>
            </label>
          </div>
        ) : !hostKey && existingHostKey && existingEndpoint === endpoint ? (
          <p className="text-sm">
            {t("backups.form.confirmedFingerprint")}{" "}
            <code className="break-all font-mono text-xs">
              {view.hostKeyFingerprint}
            </code>
          </p>
        ) : null}
        {view.publicKey ? (
          <div className="grid gap-1 text-sm">
            <p>{t("backups.form.publicKey")}</p>
            <code className="block max-w-full overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs">
              {view.publicKey}
            </code>
          </div>
        ) : null}
      </div>
    </>
  );
}

function S3DestinationFields({
  form,
  view,
  replaceS3Key,
}: DestinationFieldProps & { replaceS3Key: boolean }) {
  const { t } = useTranslation("system");
  const errors = form.formState.errors;
  return (
    <>
      <Field data-invalid={Boolean(errors.endpoint)}>
        <FieldLabel htmlFor="offsite-endpoint">
          {t("backups.form.endpoint")}
        </FieldLabel>
        <Input
          id="offsite-endpoint"
          placeholder="https://s3.example.com"
          {...form.register("endpoint")}
        />
        <FieldError>{errors.endpoint?.message}</FieldError>
      </Field>
      <Field data-invalid={Boolean(errors.bucket)}>
        <FieldLabel htmlFor="offsite-bucket">
          {t("backups.form.bucket")}
        </FieldLabel>
        <Input id="offsite-bucket" {...form.register("bucket")} />
        <FieldError>{errors.bucket?.message}</FieldError>
      </Field>
      <Collapsible>
        <CollapsibleTrigger className="w-fit text-sm font-medium underline-offset-4 hover:underline focus-visible:underline">
          {t("backups.form.more")}
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3 grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="offsite-prefix">
              {t("backups.form.prefix")}
            </FieldLabel>
            <Input id="offsite-prefix" {...form.register("prefix")} />
          </Field>
          <Field>
            <FieldLabel htmlFor="offsite-region">
              {t("backups.form.region")}
            </FieldLabel>
            <Input id="offsite-region" {...form.register("region")} />
          </Field>
        </CollapsibleContent>
      </Collapsible>
      {view.credentialsSet && view.destination?.type === "s3" ? (
        <Field orientation="horizontal">
          <Switch
            id="replace-s3"
            checked={form.watch("replaceS3Key")}
            onCheckedChange={(checked) =>
              form.setValue("replaceS3Key", checked)
            }
          />
          <FieldLabel htmlFor="replace-s3">
            {t("backups.form.replaceS3Key")}
          </FieldLabel>
        </Field>
      ) : null}
      {replaceS3Key ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="offsite-access-key">
              {t("backups.form.accessKeyId")}
            </FieldLabel>
            <Input
              id="offsite-access-key"
              autoComplete="off"
              {...form.register("accessKeyId")}
            />
          </Field>
          <Field data-invalid={Boolean(errors.secretAccessKey)}>
            <FieldLabel htmlFor="offsite-secret-key">
              {t("backups.form.secretAccessKey")}
            </FieldLabel>
            <Input
              id="offsite-secret-key"
              type="password"
              autoComplete="new-password"
              {...form.register("secretAccessKey")}
            />
            <FieldError>{errors.secretAccessKey?.message}</FieldError>
          </Field>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("backups.form.s3KeyKept")}
        </p>
      )}
    </>
  );
}

function RepositoryPasswordFields({
  form,
  view,
  replacePassword,
}: DestinationFieldProps & { replacePassword: boolean }) {
  const { t } = useTranslation("system");
  const errors = form.formState.errors;
  return (
    <FieldGroup>
      <p className="text-sm font-medium">{t("backups.form.passwordTitle")}</p>
      <p className="max-w-prose text-sm text-muted-foreground">
        {t("backups.form.passwordWarning")}
      </p>
      {view.passwordSet ? (
        <Field orientation="horizontal">
          <Switch
            id="replace-password"
            checked={form.watch("replacePassword")}
            onCheckedChange={(checked) =>
              form.setValue("replacePassword", checked)
            }
          />
          <FieldLabel htmlFor="replace-password">
            {t("backups.form.replacePassword")}
          </FieldLabel>
        </Field>
      ) : null}
      {replacePassword ? (
        <>
          <Field data-invalid={Boolean(errors.repositoryPassword)}>
            <FieldLabel htmlFor="repository-password">
              {t("backups.form.repositoryPassword")}
            </FieldLabel>
            <div className="flex flex-wrap gap-2">
              <Input
                id="repository-password"
                className="max-w-sm font-mono"
                autoComplete="off"
                spellCheck={false}
                {...form.register("repositoryPassword")}
              />
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  form.setValue("repositoryPassword", generatePassword(), {
                    shouldValidate: true,
                  })
                }
              >
                {t("backups.form.generate")}
              </Button>
            </div>
            <FieldDescription>
              {t("backups.form.repositoryPasswordHint")}
            </FieldDescription>
            <FieldError>{errors.repositoryPassword?.message}</FieldError>
          </Field>
          <Field data-invalid={Boolean(errors.savedPassword)}>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                checked={form.watch("savedPassword")}
                onCheckedChange={(checked) =>
                  form.setValue("savedPassword", checked === true, {
                    shouldValidate: true,
                  })
                }
              />
              <span>{t("backups.form.savedPassword")}</span>
            </label>
            <FieldError>{errors.savedPassword?.message}</FieldError>
          </Field>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("backups.form.passwordKept")}
        </p>
      )}
    </FieldGroup>
  );
}

function RetentionFields({ form }: { form: DestinationFormState }) {
  const { t } = useTranslation("system");
  const errors = form.formState.errors;
  return (
    <FieldGroup>
      <p className="text-sm font-medium">{t("backups.form.retentionTitle")}</p>
      <div className="grid gap-4 sm:grid-cols-3">
        {(["keepDaily", "keepWeekly", "keepMonthly"] as const).map((name) => (
          <Field key={name} data-invalid={Boolean(errors[name])}>
            <FieldLabel htmlFor={`retention-${name}`}>
              {t(`backups.form.${name}`)}
            </FieldLabel>
            <Input
              id={`retention-${name}`}
              inputMode="numeric"
              {...form.register(name)}
            />
            <FieldError>{errors[name]?.message}</FieldError>
          </Field>
        ))}
      </div>
      <FieldDescription>{t("backups.form.retentionHint")}</FieldDescription>
      <Field orientation="horizontal">
        <Switch
          id="automatic-copies"
          checked={form.watch("automaticCopies")}
          onCheckedChange={(checked) =>
            form.setValue("automaticCopies", checked)
          }
        />
        <FieldLabel htmlFor="automatic-copies">
          {t("backups.form.automaticCopies")}
        </FieldLabel>
      </Field>
      <Field orientation="horizontal">
        <Switch
          id="create-repository"
          checked={form.watch("create")}
          onCheckedChange={(checked) => form.setValue("create", checked)}
        />
        <FieldLabel htmlFor="create-repository">
          {t("backups.form.create")}
        </FieldLabel>
      </Field>
    </FieldGroup>
  );
}

function Snapshots() {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const [shown, setShown] = useState(false);
  const query = useQuery({
    ...installationQueries.snapshots(),
    enabled: shown,
  });
  const [confirming, setConfirming] = useState<string | undefined>();
  const stage = useMaintenanceOperation(
    (id: string, csrf: string) => stageManagedOffsiteSnapshot(id, csrf),
    "offsite-stage",
  );
  if (!shown)
    return (
      <Button
        variant="ghost"
        size="sm"
        className="w-fit"
        onClick={() => setShown(true)}
      >
        {t("backups.showSnapshots")}
      </Button>
    );
  return (
    <div className="grid gap-3">
      <p className="text-sm font-medium">{t("backups.snapshotsTitle")}</p>
      {query.isPending ? (
        <Loading label={t("backups.snapshotsLoading")} />
      ) : null}
      {query.error ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
        </Alert>
      ) : null}
      {query.data && query.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("backups.snapshotsEmpty")}
        </p>
      ) : null}
      <ul className="grid gap-2">
        {query.data?.map((snapshot) => (
          <li
            key={snapshot.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
          >
            <span className="grid gap-0.5">
              <span className="font-medium">
                {formatDateTime(snapshot.time, locale)}
              </span>
              <span className="text-muted-foreground">
                {snapshot.archive}
                {snapshot.sizeBytes
                  ? ` · ${formatBytes(snapshot.sizeBytes, locale)}`
                  : ""}
                {snapshot.protected ? ` · ${t("backups.protected")}` : ""}
              </span>
            </span>
            {confirming === snapshot.id ? (
              <span className="flex flex-wrap items-center gap-2">
                <span className="max-w-xs text-xs text-muted-foreground">
                  {t("backups.stageExplain")}
                </span>
                <Button
                  size="sm"
                  onClick={() =>
                    stage.run(snapshot.id, {
                      onSuccess: () => setConfirming(undefined),
                    })
                  }
                  disabled={stage.pending}
                >
                  {t("backups.stageConfirm")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setConfirming(undefined)}
                >
                  {t("common.cancel")}
                </Button>
              </span>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setConfirming(snapshot.id)}
              >
                {t("backups.stage")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {stage.error ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(stage.error)}</AlertDescription>
        </Alert>
      ) : null}
      {stage.jobId ? <WatchedJob id={stage.jobId} /> : null}
    </div>
  );
}

function RecoveryPoints() {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const query = useQuery(installationQueries.recoveryPoints());
  const points = query.data ?? [];
  return (
    <section
      className="grid gap-3 rounded-xl border border-border p-4"
      aria-labelledby="recovery-points-title"
    >
      <h3
        id="recovery-points-title"
        className="flex items-center gap-2 text-base font-semibold"
      >
        <ShieldCheck aria-hidden="true" className="size-4" />
        {t("backups.recoveryPointsTitle")}
      </h3>
      <p className="max-w-prose text-sm text-muted-foreground">
        {t("backups.recoveryPointsHint")}
      </p>
      {query.error ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
        </Alert>
      ) : null}
      {points.length === 0 && !query.isPending ? (
        <p className="text-sm text-muted-foreground">
          {t("backups.recoveryPointsEmpty")}
        </p>
      ) : null}
      <ul className="grid gap-2">
        {points.map((point) =>
          point.recoveryPoint ? (
            <li
              key={point.id}
              className="grid gap-0.5 rounded-lg border p-3 text-sm"
            >
              <span className="font-medium">
                {t("updates.historyEntry", { from: point.from, to: point.to })}
              </span>
              <span className="text-muted-foreground">
                {formatDateTime(point.recoveryPoint.createdAt, locale)} ·{" "}
                {formatBytes(point.recoveryPoint.sizeBytes, locale)} ·{" "}
                {point.recoveryPoint.archive}
              </span>
            </li>
          ) : null,
        )}
      </ul>
    </section>
  );
}
