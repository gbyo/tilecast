import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useMutation } from "@tanstack/react-query";
import type {
  FieldErrors,
  FieldValues,
  Path,
  UseFormReturn,
} from "react-hook-form";
import { z } from "zod";
import { KeyRound } from "lucide-react";
import type {
  ManagedBackupDestination,
  ManagedHostKey,
} from "../../api/domains/installation";
import { apiErrorMessage } from "../../i18n";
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
  FieldLabel,
} from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "../../components/ui/native-select";
import { confirmedSftpKey } from "./backupHostKey";
import { HostCommand } from "./shared";

/**
 * Where an off-site Restic repository lives: an approved local directory,
 * an SFTP server, or S3-compatible storage. The Backups settings and the
 * first-run restore share these fields, so a repository is described the
 * same way when it is created and when it is connected again, and an SFTP
 * host key is trusted the same way in both.
 */

type T = TFunction<"system">;

/** The location fields of a repository form. */
export const locationShape = {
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
};

type LocationSchema = z.ZodObject<typeof locationShape>;
export type LocationValues = z.input<LocationSchema>;
type LocationOutput = z.output<LocationSchema>;

/** Adds an issue for each location field that is missing or not valid. */
export function checkLocation(
  value: LocationOutput,
  issue: (path: keyof LocationValues, message: string) => void,
  t: T,
  needsS3Key: boolean,
) {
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
    if (needsS3Key && (!value.accessKeyId || value.secretAccessKey.length < 8))
      issue("secretAccessKey", t("backups.form.s3KeyRequired"));
  }
}

/** Initial location values, from a configured destination if there is one. */
export function locationDefaults(
  destination: ManagedBackupDestination | undefined,
  approvedRoots: string[],
): LocationValues {
  return {
    type: destination?.type ?? (approvedRoots.length > 0 ? "local" : "s3"),
    root: destination?.local?.root ?? approvedRoots[0] ?? "",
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
  };
}

/** The destination that the location values describe. */
export function destinationOf(
  values: LocationOutput,
  hostKey: string,
): ManagedBackupDestination {
  if (values.type === "local")
    return {
      type: "local",
      local: { root: values.root, directory: values.directory },
    };
  if (values.type === "sftp")
    return {
      type: "sftp",
      sftp: {
        host: values.host.toLowerCase(),
        port: values.port,
        user: values.user,
        path: values.path,
        hostKey,
      },
    };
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

function endpointOf(host: string, port: unknown) {
  return `${host.trim().toLowerCase()}:${Number(port)}`;
}

/**
 * The SFTP host key that the administrator compared with the server. A
 * key is trusted only for the host and port it was read from: changing
 * either asks for the key again.
 */
export function useSftpHostKey<V extends LocationValues & FieldValues, O>(
  form: UseFormReturn<V, unknown, O>,
  scanKey: (endpoint: {
    host: string;
    port: number;
  }) => Promise<ManagedHostKey>,
  existing?: ManagedBackupDestination,
  onScanned?: () => void,
) {
  const [key, setKey] = useState<ManagedHostKey | undefined>();
  const [confirmed, setConfirmed] = useState(false);
  const [scannedEndpoint, setScannedEndpoint] = useState<string>();
  const scan = useMutation({
    mutationFn: scanKey,
    retry: false,
    onSuccess: (value, endpoint) => {
      setScannedEndpoint(endpointOf(endpoint.host, endpoint.port));
      setKey(value);
      setConfirmed(false);
      onScanned?.();
    },
  });
  const endpoint = endpointOf(
    String(form.watch("host" as Path<V>) ?? ""),
    form.watch("port" as Path<V>),
  );
  const existingHostKey =
    existing?.type === "sftp" ? existing.sftp?.hostKey : undefined;
  const existingEndpoint = existing?.sftp
    ? endpointOf(existing.sftp.host, existing.sftp.port)
    : undefined;
  const confirmedKey = confirmedSftpKey({
    endpoint,
    existingEndpoint,
    existingHostKey,
    scannedEndpoint,
    scannedKey: key,
    confirmed,
  });
  return {
    key,
    confirmed,
    setConfirmed,
    scannedEndpoint,
    endpoint,
    existingHostKey,
    existingEndpoint,
    scanning: scan.isPending,
    error: scan.error,
    /** The key to send, or undefined while no key is trusted. */
    confirmedKey,
    ready: Boolean(confirmedKey) && !scan.isPending && !scan.error,
    scan: () => {
      setConfirmed(false);
      scan.mutate({
        host: String(form.getValues("host" as Path<V>)),
        port: Number(form.getValues("port" as Path<V>)),
      });
    },
  };
}

export type SftpHostKey = ReturnType<typeof useSftpHostKey>;

type FormOf<V extends FieldValues, O> = UseFormReturn<V, unknown, O>;

function useField<V extends LocationValues & FieldValues, O>(
  form: FormOf<V, O>,
  idPrefix: string,
) {
  return {
    register: (name: keyof LocationValues) => form.register(name as Path<V>),
    watch: (name: keyof LocationValues) =>
      form.watch(name as Path<V>) as unknown,
    errors: form.formState.errors as FieldErrors<LocationValues>,
    id: (name: string) => `${idPrefix}-${name}`,
  };
}

/** The repository type and the fields of the chosen location. */
export function BackupDestinationFields<
  V extends LocationValues & FieldValues,
  O,
>({
  form,
  idPrefix,
  approvedRoots,
  hostKey,
  confirmedFingerprint,
  publicKey,
  s3Credentials,
}: {
  form: FormOf<V, O>;
  idPrefix: string;
  approvedRoots: string[];
  hostKey: SftpHostKey;
  /** The fingerprint of the host key that is already trusted. */
  confirmedFingerprint?: string;
  /** The public key that the SFTP account must accept. */
  publicKey?: string;
  /** Whether the S3 key fields show, and a control above them. */
  s3Credentials: { editable: boolean; control?: ReactNode };
}) {
  const { t } = useTranslation("system");
  const { register, watch, id } = useField(form, idPrefix);
  const type = watch("type") as LocationValues["type"];
  return (
    <>
      <Field>
        <FieldLabel htmlFor={id("type")}>{t("backups.form.type")}</FieldLabel>
        <NativeSelect id={id("type")} {...register("type")}>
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
        <LocalDestinationFields
          form={form}
          idPrefix={idPrefix}
          approvedRoots={approvedRoots}
        />
      ) : null}
      {type === "sftp" ? (
        <SftpDestinationFields
          form={form}
          idPrefix={idPrefix}
          hostKey={hostKey}
          confirmedFingerprint={confirmedFingerprint}
          publicKey={publicKey}
        />
      ) : null}
      {type === "s3" ? (
        <S3DestinationFields
          form={form}
          idPrefix={idPrefix}
          s3Credentials={s3Credentials}
        />
      ) : null}
    </>
  );
}

function LocalDestinationFields<V extends LocationValues & FieldValues, O>({
  form,
  idPrefix,
  approvedRoots,
}: {
  form: FormOf<V, O>;
  idPrefix: string;
  approvedRoots: string[];
}) {
  const { t } = useTranslation("system");
  const { register, errors, id } = useField(form, idPrefix);
  return approvedRoots.length === 0 ? (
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
        <FieldLabel htmlFor={id("root")}>{t("backups.form.root")}</FieldLabel>
        <NativeSelect id={id("root")} {...register("root")}>
          {approvedRoots.map((root) => (
            <NativeSelectOption key={root} value={root}>
              {root}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldDescription>{t("backups.form.rootHint")}</FieldDescription>
        <FieldError>{errors.root?.message}</FieldError>
      </Field>
      <Field data-invalid={Boolean(errors.directory)}>
        <FieldLabel htmlFor={id("directory")}>
          {t("backups.form.directory")}
        </FieldLabel>
        <Input id={id("directory")} {...register("directory")} />
        <FieldError>{errors.directory?.message}</FieldError>
      </Field>
    </>
  );
}

function SftpDestinationFields<V extends LocationValues & FieldValues, O>({
  form,
  idPrefix,
  hostKey,
  confirmedFingerprint,
  publicKey,
}: {
  form: FormOf<V, O>;
  idPrefix: string;
  hostKey: SftpHostKey;
  confirmedFingerprint?: string;
  publicKey?: string;
}) {
  const { t } = useTranslation("system");
  const { register, watch, errors, id } = useField(form, idPrefix);
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
        <Field data-invalid={Boolean(errors.host)}>
          <FieldLabel htmlFor={id("host")}>{t("backups.form.host")}</FieldLabel>
          <Input id={id("host")} autoComplete="off" {...register("host")} />
          <FieldError>{errors.host?.message}</FieldError>
        </Field>
        <Field data-invalid={Boolean(errors.port)}>
          <FieldLabel htmlFor={id("port")}>{t("backups.form.port")}</FieldLabel>
          <Input id={id("port")} inputMode="numeric" {...register("port")} />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field data-invalid={Boolean(errors.user)}>
          <FieldLabel htmlFor={id("user")}>{t("backups.form.user")}</FieldLabel>
          <Input id={id("user")} autoComplete="off" {...register("user")} />
          <FieldError>{errors.user?.message}</FieldError>
        </Field>
        <Field data-invalid={Boolean(errors.path)}>
          <FieldLabel htmlFor={id("path")}>{t("backups.form.path")}</FieldLabel>
          <Input id={id("path")} {...register("path")} />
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
          disabled={hostKey.scanning || !watch("host")}
          onClick={hostKey.scan}
        >
          {t("backups.form.fetchHostKey")}
        </Button>
        {hostKey.error ? (
          <Alert variant="destructive">
            <AlertDescription>
              {apiErrorMessage(hostKey.error)}
            </AlertDescription>
          </Alert>
        ) : null}
        {hostKey.key && hostKey.scannedEndpoint === hostKey.endpoint ? (
          <div className="grid gap-2 text-sm">
            <p>
              {t("backups.form.fingerprint")}{" "}
              <code className="break-all font-mono text-xs">
                {hostKey.key.fingerprint}
              </code>
            </p>
            <label className="flex items-start gap-2">
              <Checkbox
                checked={hostKey.confirmed}
                onCheckedChange={(checked) =>
                  hostKey.setConfirmed(checked === true)
                }
              />
              <span>{t("backups.form.confirmFingerprint")}</span>
            </label>
          </div>
        ) : !hostKey.key &&
          hostKey.existingHostKey &&
          hostKey.existingEndpoint === hostKey.endpoint &&
          confirmedFingerprint ? (
          <p className="text-sm">
            {t("backups.form.confirmedFingerprint")}{" "}
            <code className="break-all font-mono text-xs">
              {confirmedFingerprint}
            </code>
          </p>
        ) : null}
        {publicKey ? (
          <div className="grid gap-1 text-sm">
            <p>{t("backups.form.publicKey")}</p>
            <code className="block max-w-full overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs">
              {publicKey}
            </code>
          </div>
        ) : null}
      </div>
    </>
  );
}

function S3DestinationFields<V extends LocationValues & FieldValues, O>({
  form,
  idPrefix,
  s3Credentials,
}: {
  form: FormOf<V, O>;
  idPrefix: string;
  s3Credentials: { editable: boolean; control?: ReactNode };
}) {
  const { t } = useTranslation("system");
  const { register, errors, id } = useField(form, idPrefix);
  return (
    <>
      <Field data-invalid={Boolean(errors.endpoint)}>
        <FieldLabel htmlFor={id("endpoint")}>
          {t("backups.form.endpoint")}
        </FieldLabel>
        <Input
          id={id("endpoint")}
          placeholder="https://s3.example.com"
          {...register("endpoint")}
        />
        <FieldError>{errors.endpoint?.message}</FieldError>
      </Field>
      <Field data-invalid={Boolean(errors.bucket)}>
        <FieldLabel htmlFor={id("bucket")}>
          {t("backups.form.bucket")}
        </FieldLabel>
        <Input id={id("bucket")} {...register("bucket")} />
        <FieldError>{errors.bucket?.message}</FieldError>
      </Field>
      <Collapsible>
        <CollapsibleTrigger className="w-fit text-sm font-medium underline-offset-4 hover:underline focus-visible:underline">
          {t("backups.form.more")}
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3 grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={id("prefix")}>
              {t("backups.form.prefix")}
            </FieldLabel>
            <Input id={id("prefix")} {...register("prefix")} />
          </Field>
          <Field>
            <FieldLabel htmlFor={id("region")}>
              {t("backups.form.region")}
            </FieldLabel>
            <Input id={id("region")} {...register("region")} />
          </Field>
        </CollapsibleContent>
      </Collapsible>
      {s3Credentials.control}
      {s3Credentials.editable ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={id("access-key")}>
              {t("backups.form.accessKeyId")}
            </FieldLabel>
            <Input
              id={id("access-key")}
              autoComplete="off"
              {...register("accessKeyId")}
            />
          </Field>
          <Field data-invalid={Boolean(errors.secretAccessKey)}>
            <FieldLabel htmlFor={id("secret-key")}>
              {t("backups.form.secretAccessKey")}
            </FieldLabel>
            <Input
              id={id("secret-key")}
              type="password"
              autoComplete="new-password"
              {...register("secretAccessKey")}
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
