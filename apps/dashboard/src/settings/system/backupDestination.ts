import { useState } from "react";
import type { TFunction } from "i18next";
import { useMutation } from "@tanstack/react-query";
import type { FieldValues, Path, UseFormReturn } from "react-hook-form";
import { z } from "zod";
import type {
  ManagedBackupDestination,
  ManagedHostKey,
} from "../../api/domains/installation";
import { confirmedSftpKey } from "./backupHostKey";

/**
 * The location of an off-site Restic repository as form values: the
 * schema, validation, defaults, the destination they describe, and the
 * SFTP host key that the administrator trusts. The Backups settings and
 * the first-run restore share them through BackupDestinationFields.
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
  // A host key scan reads the remote server and changes no Server state.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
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
