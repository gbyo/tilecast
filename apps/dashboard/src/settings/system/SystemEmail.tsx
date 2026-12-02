import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm, type UseFormReturn } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Send } from "lucide-react";
import { api } from "../../api/client";
import type { ManagedEmailView } from "../../api/domains/installation";
import { useAuth } from "../../auth/AuthProvider";
import { useCapabilities } from "../../auth/capabilities";
import {
  installationKeys,
  installationQueries,
  jobBusy,
  jobFinished,
} from "../../data/installation";
import { notificationStatusKey } from "../../data/notifications";
import { apiErrorMessage } from "../../i18n";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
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
import { ConfigurationList } from "./ConfigurationList";
import { WatchedJob } from "./MaintenanceJob";
import {
  ConnectionNotice,
  FactListSkeleton,
  Loading,
  OwnerOnly,
  PageLink,
  SystemSection,
  useInstallationStatus,
} from "./shared";
import { useMaintenanceOperation } from "./useOperation";

const hostPattern =
  /^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$|^[0-9a-fA-F:.]+$/;

function makeEmailSchema(t: TFunction<"system">, passwordStored: boolean) {
  return z
    .object({
      enabled: z.boolean(),
      host: z.string().trim(),
      port: z.union([z.string(), z.number()]),
      tls: z.enum(["starttls", "implicit", "none"]),
      username: z.string().trim(),
      password: z.string(),
      clearPassword: z.boolean(),
      allowInsecure: z.boolean(),
      allowPlaintextAuth: z.boolean(),
    })
    .superRefine((value, context) => {
      if (!value.enabled) return;
      const port = Number(value.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        context.addIssue({
          code: "custom",
          path: ["port"],
          message: t("email.validation.port"),
        });
      if (value.username.length > 256)
        context.addIssue({
          code: "custom",
          path: ["username"],
          message: t("email.validation.username"),
        });
      if (!hostPattern.test(value.host))
        context.addIssue({
          code: "custom",
          path: ["host"],
          message: t("email.validation.host"),
        });
      if (value.password.length > 1024 || /[\r\n]/.test(value.password))
        context.addIssue({
          code: "custom",
          path: ["password"],
          message: t("email.validation.password"),
        });
      const passwordInUse =
        value.password !== "" || (passwordStored && !value.clearPassword);
      if (passwordInUse && value.username === "")
        context.addIssue({
          code: "custom",
          path: ["username"],
          message: t("email.validation.usernameNeeded"),
        });
    });
}

type EmailForm = z.input<ReturnType<typeof makeEmailSchema>>;

function defaults(view: ManagedEmailView): EmailForm {
  const email = view.email;
  return {
    enabled: email != null,
    host: email?.host ?? "",
    port: email?.port ?? 587,
    tls: email?.tls ?? "starttls",
    username: email?.username ?? "",
    password: "",
    clearPassword: false,
    allowInsecure: email?.allowInsecure ?? false,
    allowPlaintextAuth: email?.allowPlaintextAuth ?? false,
  };
}

type EmailRequest = Parameters<typeof api.updateManagedEmail>[0];

function emailRequest(values: EmailForm, revision: number): EmailRequest {
  if (!values.enabled)
    return { revision, enabled: false, passwordAction: "clear" };
  let passwordAction: "replace" | "clear" | "keep" = "keep";
  if (values.password !== "") passwordAction = "replace";
  else if (values.clearPassword) passwordAction = "clear";
  return {
    revision,
    enabled: true,
    host: values.host.trim(),
    port: Number(values.port),
    tls: values.tls,
    username: values.username.trim(),
    allowInsecure: values.tls !== "none" && values.allowInsecure,
    allowPlaintextAuth: values.tls === "none" && values.allowPlaintextAuth,
    passwordAction,
    ...(passwordAction === "replace" ? { password: values.password } : {}),
  };
}

/** Follows an email change job and refreshes what it changed once it ends. */
function useEmailJob(jobId: string | undefined) {
  const client = useQueryClient();
  const job = useQuery({
    ...installationQueries.job(jobId ?? ""),
    enabled: jobId !== undefined,
  });
  const finished = jobFinished(job.data);
  useEffect(() => {
    // A finished change becomes the new baseline and revision.
    if (finished && job.data?.kind === "email-settings") {
      void client.invalidateQueries({ queryKey: installationKeys.email });
      void client.invalidateQueries({
        queryKey: installationKeys.configuration,
      });
      void client.invalidateQueries({ queryKey: notificationStatusKey });
    }
  }, [finished, job.data?.kind, client]);
  return job;
}

function SwitchField({
  id,
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Field orientation="horizontal">
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
      {hint ? (
        <div className="grid gap-0.5">
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <FieldDescription>{hint}</FieldDescription>
        </div>
      ) : (
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
      )}
    </Field>
  );
}

function EmailServerFields({
  form,
  disabled,
  passwordStored,
}: {
  form: UseFormReturn<EmailForm>;
  disabled: boolean;
  passwordStored: boolean;
}) {
  const { t } = useTranslation("system");
  const errors = form.formState.errors;
  const tls = form.watch("tls");
  const toggle =
    (name: "clearPassword" | "allowPlaintextAuth" | "allowInsecure") =>
    (checked: boolean) =>
      form.setValue(name, checked, { shouldDirty: true });
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
        <Field data-invalid={errors.host ? true : undefined}>
          <FieldLabel htmlFor="email-host">{t("email.host")}</FieldLabel>
          <Input
            id="email-host"
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            aria-invalid={errors.host ? true : undefined}
            {...form.register("host")}
          />
          <FieldDescription>{t("email.hostHint")}</FieldDescription>
          <FieldError>{errors.host?.message}</FieldError>
        </Field>
        <Field data-invalid={errors.port ? true : undefined}>
          <FieldLabel htmlFor="email-port">{t("email.port")}</FieldLabel>
          <Input
            id="email-port"
            inputMode="numeric"
            disabled={disabled}
            aria-invalid={errors.port ? true : undefined}
            {...form.register("port")}
          />
          <FieldError>{errors.port?.message}</FieldError>
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="email-tls">{t("email.security")}</FieldLabel>
        <NativeSelect
          id="email-tls"
          disabled={disabled}
          {...form.register("tls")}
        >
          <NativeSelectOption value="starttls">
            {t("email.tls.starttls")}
          </NativeSelectOption>
          <NativeSelectOption value="implicit">
            {t("email.tls.implicit")}
          </NativeSelectOption>
          <NativeSelectOption value="none">
            {t("email.tls.none")}
          </NativeSelectOption>
        </NativeSelect>
        <FieldDescription>{t(`email.tlsHint.${tls}`)}</FieldDescription>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field data-invalid={errors.username ? true : undefined}>
          <FieldLabel htmlFor="email-username">
            {t("email.username")}
          </FieldLabel>
          <Input
            id="email-username"
            autoComplete="off"
            disabled={disabled}
            aria-invalid={errors.username ? true : undefined}
            {...form.register("username")}
          />
          <FieldError>{errors.username?.message}</FieldError>
        </Field>
        <Field data-invalid={errors.password ? true : undefined}>
          <FieldLabel htmlFor="email-password">
            {t("email.password")}
          </FieldLabel>
          <Input
            id="email-password"
            type="password"
            autoComplete="new-password"
            disabled={disabled}
            placeholder={
              passwordStored ? t("email.passwordStoredPlaceholder") : undefined
            }
            aria-invalid={errors.password ? true : undefined}
            {...form.register("password")}
          />
          <FieldDescription>
            {passwordStored
              ? t("email.passwordStoredHint")
              : t("email.passwordHint")}
          </FieldDescription>
          <FieldError>{errors.password?.message}</FieldError>
        </Field>
      </div>
      {passwordStored ? (
        <SwitchField
          id="email-clear-password"
          label={t("email.clearPassword")}
          checked={form.watch("clearPassword")}
          disabled={disabled}
          onChange={toggle("clearPassword")}
        />
      ) : null}
      {tls === "none" ? (
        <SwitchField
          id="email-plaintext"
          label={t("email.allowPlaintextAuth")}
          hint={t("email.allowPlaintextAuthHint")}
          checked={form.watch("allowPlaintextAuth")}
          disabled={disabled}
          onChange={toggle("allowPlaintextAuth")}
        />
      ) : (
        <SwitchField
          id="email-insecure"
          label={t("email.allowInsecure")}
          hint={t("email.allowInsecureHint")}
          checked={form.watch("allowInsecure")}
          disabled={disabled}
          onChange={toggle("allowInsecure")}
        />
      )}
    </>
  );
}

function ManagedEmailForm({
  view,
  editable,
  maintenance,
}: {
  view: ManagedEmailView;
  editable: boolean;
  maintenance: boolean;
}) {
  const { t } = useTranslation("system");
  const passwordStored = view.email?.passwordSet === true;
  const schema = useMemo(
    () => makeEmailSchema(t, passwordStored),
    [t, passwordStored],
  );
  const form = useForm<EmailForm>({
    resolver: zodResolver(schema),
    defaultValues: defaults(view),
  });
  const operation = useMaintenanceOperation(api.updateManagedEmail);
  const job = useEmailJob(operation.jobId);
  useEffect(() => form.reset(defaults(view)), [view, form]);

  const enabled = form.watch("enabled");
  const submit = form.handleSubmit((values) =>
    operation.run(emailRequest(values, view.revision)),
  );
  const busy =
    maintenance ||
    operation.pending ||
    jobBusy(operation.jobId, job.data, job.error);
  const showJob =
    operation.jobId !== undefined &&
    (!job.data || job.data.kind === "email-settings");

  return (
    <form
      onSubmit={(event) => void submit(event)}
      noValidate
      className="grid gap-6"
    >
      <FieldGroup>
        <SwitchField
          id="email-enabled"
          label={t("email.enabled")}
          checked={enabled}
          disabled={!editable || busy}
          onChange={(checked) =>
            form.setValue("enabled", checked, { shouldDirty: true })
          }
        />
        {enabled ? (
          <EmailServerFields
            form={form}
            disabled={!editable || busy}
            passwordStored={passwordStored}
          />
        ) : null}
      </FieldGroup>
      {operation.error ? (
        <Alert variant="destructive">
          <AlertDescription>
            {apiErrorMessage(operation.error)}
          </AlertDescription>
        </Alert>
      ) : null}
      {editable ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={busy || !form.formState.isDirty}>
            {busy ? t("email.applying") : t("email.apply")}
          </Button>
          <p className="text-sm text-muted-foreground">
            {t("email.applyHint")}
          </p>
        </div>
      ) : (
        <OwnerOnly />
      )}
      {showJob && operation.jobId ? (
        <div className="rounded-xl bg-muted/40 p-4">
          <WatchedJob id={operation.jobId} />
        </div>
      ) : null}
    </form>
  );
}

function TestEmail() {
  const { t } = useTranslation("system");
  const auth = useAuth();
  const [sentTo, setSentTo] = useState<string>();
  const status = useQuery({
    queryKey: notificationStatusKey,
    queryFn: api.notificationStatus,
  });
  const send = useMutation({
    mutationFn: () => api.sendTestNotification(auth.status?.csrfToken ?? ""),
    onSuccess: (result) => setSentTo(result.sentTo),
  });
  if (status.error)
    return (
      <Alert variant="destructive">
        <AlertDescription>{apiErrorMessage(status.error)}</AlertDescription>
      </Alert>
    );
  if (status.isPending) return <Loading label={t("email.loading")} />;
  if (!status.data?.emailConfigured)
    return (
      <p className="text-sm text-muted-foreground">
        {t("configuration.notSet")}
      </p>
    );
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="secondary"
          disabled={send.isPending}
          onClick={() => {
            setSentTo(undefined);
            send.mutate();
          }}
        >
          <Send aria-hidden="true" />
          {send.isPending ? t("email.sendingTest") : t("email.sendTest")}
        </Button>
        <p className="text-sm text-muted-foreground">{t("email.testHint")}</p>
      </div>
      {sentTo ? (
        <p className="text-sm text-muted-foreground">
          {t("email.testSent", { address: sentTo })}
        </p>
      ) : null}
      {send.error ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(send.error)}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

function RelaySettings({
  status,
  isOwner,
}: {
  status: ReturnType<typeof useInstallationStatus>;
  isOwner: boolean;
}) {
  const { t } = useTranslation("system");
  const data = status.data;
  const managed = data?.method === "managed";
  const supported =
    !status.error &&
    data?.connection?.state === "connected" &&
    data.operations.includes("email-settings");
  const email = useQuery({
    ...installationQueries.email(),
    enabled: managed && supported,
  });
  if (!data) return status.isPending ? <FactListSkeleton rows={3} /> : null;
  if (!managed || !supported)
    return (
      <>
        {managed ? (
          <p className="text-sm text-muted-foreground">
            {t("common.unavailable")}
          </p>
        ) : null}
        <ConfigurationList section="email" />
      </>
    );
  if (email.error)
    return (
      <Alert variant="destructive">
        <AlertDescription>{apiErrorMessage(email.error)}</AlertDescription>
      </Alert>
    );
  if (!email.data) return <Loading label={t("email.loading")} />;
  return (
    <ManagedEmailForm
      view={email.data}
      editable={isOwner}
      maintenance={data.maintenance}
    />
  );
}

/**
 * The mail relay of notifications. A Managed installation keeps it in the
 * Supervisor's desired state and the password in a host secret file, so an
 * Owner changes it here. Tilecast Container keeps it in the host's
 * configuration, which Studio shows and never overwrites.
 */
export function SystemEmail() {
  const { t } = useTranslation("system");
  const { isOwner } = useCapabilities();
  const status = useInstallationStatus();
  const managed = status.data?.method === "managed";
  return (
    <div className="grid gap-8 pt-2">
      <ConnectionNotice status={status.data} error={status.error} />
      <SystemSection
        title={t("email.relayTitle")}
        description={
          managed ? t("email.managedHint") : t("email.containerHint")
        }
      >
        <RelaySettings status={status} isOwner={isOwner} />
      </SystemSection>
      <SystemSection title={t("email.testTitle")}>
        <TestEmail />
      </SystemSection>
      <SystemSection
        title={t("email.rulesTitle")}
        description={t("email.rulesHint")}
        action={
          <PageLink to="/settings/operations/notifications">
            {t("email.openNotifications")}
          </PageLink>
        }
      >
        {null}
      </SystemSection>
    </div>
  );
}
