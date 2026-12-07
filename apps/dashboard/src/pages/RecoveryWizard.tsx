import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Archive, CircleCheck, CloudDownload, RefreshCw } from "lucide-react";
import { api } from "../api/client";
import { ApiError } from "../api/errors";
import type { ManagedJob } from "../api/domains/installation";
import {
  connectRecoveryRepository,
  endRecoverySession,
  getRecoveryJob,
  getRecoveryOffsite,
  listRecoverableInstallations,
  listRecoveryArchives,
  restoreInstallation,
  scanRecoveryHostKey,
  type RecoverableInstallation,
  type RecoveryArchive,
  type RecoverySession,
} from "../api/domains/recovery";
import { isReconnecting, jobFinished } from "../data/installation";
import { apiErrorMessage, useFormatLocale } from "../i18n";
import { formatBytes } from "../lib/formatBytes";
import { formatDateTime } from "../lib/dateTime";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "../components/ui/field";
import { Input } from "../components/ui/input";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group";
import { Spinner } from "../components/ui/spinner";
import { BackupDestinationFields } from "../settings/system/BackupDestinationFields";
import {
  checkLocation,
  destinationOf,
  locationDefaults,
  locationShape,
  useSftpHostKey,
} from "../settings/system/backupDestination";
import { MaintenanceJobView } from "../settings/system/MaintenanceJob";
import { HostCommand } from "../settings/system/shared";

/**
 * First-run restore: a fresh Tilecast Managed installation takes the place
 * of an existing one, from an archive on this host or from an off-site
 * repository. The setup code opened the session; the token lives only in
 * this component. Nothing changes until the administrator types RESTORE.
 */

type Step = "source" | "local" | "offsite" | "confirm" | "progress";

type Choice =
  | { source: "local"; archive: RecoveryArchive; key: string }
  | { source: "offsite"; installation: RecoverableInstallation };

const IMPORT_COMMAND =
  "sudo tilecast-admin recovery import /path/to/tilecast-backup.tar"; // i18n-ignore: host command

function sessionEnded(error: unknown) {
  return error instanceof ApiError && error.code === "recovery_unauthorized";
}

export function RecoveryWizard({
  session,
  onExit,
}: {
  session: RecoverySession;
  /** Leaves the restore; the caller returns to the start of setup. */
  onExit: () => void;
}) {
  const { t } = useTranslation(["auth", "common"]);
  const token = session.token;
  const [step, setStep] = useState<Step>("source");
  const [choice, setChoice] = useState<Choice>();
  const [jobId, setJobId] = useState<string>();

  const leave = () => {
    void endRecoverySession(token).catch(() => undefined);
    onExit();
  };

  const header = (title: string, description: string) => (
    <header className="mb-6 grid gap-1 text-center">
      <p className="text-xs font-medium text-muted-foreground">
        {t("setup.restore.eyebrow")}
      </p>
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      <p className="text-sm text-muted-foreground">{description}</p>
    </header>
  );

  if (step === "progress" && jobId)
    return (
      <>
        {header(
          t("setup.restore.progress.title"),
          t("setup.restore.progress.description"),
        )}
        <RestoreProgress
          token={token}
          jobId={jobId}
          onExit={leave}
          onBack={() => setStep("confirm")}
        />
      </>
    );

  if (step === "confirm" && choice)
    return (
      <>
        {header(
          t("setup.restore.confirm.title"),
          t("setup.restore.confirm.description"),
        )}
        <ConfirmRestore
          token={token}
          choice={choice}
          onBack={() => setStep(choice.source)}
          onStarted={(job) => {
            setJobId(job.id);
            setStep("progress");
          }}
          onSessionEnded={onExit}
        />
      </>
    );

  if (step === "local")
    return (
      <>
        {header(
          t("setup.restore.local.title"),
          t("setup.restore.local.description"),
        )}
        <LocalArchives
          token={token}
          onBack={() => setStep("source")}
          onChoose={(archive, key) => {
            setChoice({ source: "local", archive, key });
            setStep("confirm");
          }}
          onSessionEnded={onExit}
        />
      </>
    );

  if (step === "offsite")
    return (
      <>
        {header(
          t("setup.restore.offsite.title"),
          t("setup.restore.offsite.description"),
        )}
        <OffsiteInstallations
          token={token}
          onBack={() => setStep("source")}
          onChoose={(installation) => {
            setChoice({ source: "offsite", installation });
            setStep("confirm");
          }}
          onSessionEnded={onExit}
        />
      </>
    );

  return (
    <>
      {header(
        t("setup.restore.source.title"),
        t("setup.restore.source.description"),
      )}
      <div className="grid gap-3">
        <SourceButton
          icon={<Archive aria-hidden="true" className="size-5" />}
          title={t("setup.restore.source.local")}
          description={t("setup.restore.source.localHint")}
          onClick={() => setStep("local")}
        />
        <SourceButton
          icon={<CloudDownload aria-hidden="true" className="size-5" />}
          title={t("setup.restore.source.offsite")}
          description={t("setup.restore.source.offsiteHint")}
          onClick={() => setStep("offsite")}
        />
        <Button type="button" variant="ghost" onClick={leave}>
          {t("setup.restore.source.newInstead")}
        </Button>
      </div>
    </>
  );
}

function SourceButton({
  icon,
  title,
  description,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-start gap-3 rounded-lg border border-border p-4 text-left transition-colors hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none motion-reduce:transition-none"
    >
      <span className="mt-0.5 text-muted-foreground">{icon}</span>
      <span className="grid gap-1">
        <span className="font-medium">{title}</span>
        <span className="text-sm text-muted-foreground">{description}</span>
      </span>
    </button>
  );
}

function SessionEnded({ onExit }: { onExit: () => void }) {
  const { t } = useTranslation("auth");
  return (
    <Alert variant="destructive">
      <AlertTitle>{t("setup.restore.sessionEnded.title")}</AlertTitle>
      <AlertDescription className="grid gap-3">
        {t("setup.restore.sessionEnded.description")}
        <Button
          type="button"
          variant="outline"
          className="w-fit"
          onClick={onExit}
        >
          {t("setup.restore.sessionEnded.action")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function QueryProblem({
  error,
  onExit,
}: {
  error: unknown;
  onExit: () => void;
}) {
  if (sessionEnded(error)) return <SessionEnded onExit={onExit} />;
  return (
    <Alert variant="destructive">
      <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
    </Alert>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <p
      className="flex items-center gap-2 text-sm text-muted-foreground"
      role="status"
    >
      <Spinner aria-hidden="true" />
      {label}
    </p>
  );
}

/** Loading, failure, and empty states of a list; otherwise the list. */
function ListState({
  pending,
  loading,
  error,
  empty,
  onSessionEnded,
  children,
}: {
  pending: boolean;
  loading: string;
  error: unknown;
  /** Shown instead of the list when it has no items. */
  empty?: ReactNode;
  onSessionEnded: () => void;
  children: ReactNode;
}) {
  if (pending) return <Loading label={loading} />;
  if (error) return <QueryProblem error={error} onExit={onSessionEnded} />;
  return empty ?? children;
}

/** One choice of a restore list: a radio item with its facts. */
function ChoiceItem({
  id,
  value,
  title,
  children,
}: {
  id: string;
  value: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <Field
      orientation="horizontal"
      className="items-start gap-3 rounded-lg border border-border p-3"
    >
      <RadioGroupItem value={value} id={id} />
      <div className="grid gap-1">
        <FieldLabel htmlFor={id}>{title}</FieldLabel>
        {children}
      </div>
    </Field>
  );
}

function makeKeySchema(chooseArchive: string, keyInvalid: string) {
  return z.object({
    archive: z.string().min(1, chooseArchive),
    key: z
      .string()
      .trim()
      .refine(
        (value) => value === "" || /^[0-9a-fA-F]{64}$/.test(value),
        keyInvalid,
      ),
  });
}

function LocalArchives({
  token,
  onBack,
  onChoose,
  onSessionEnded,
}: {
  token: string;
  onBack: () => void;
  onChoose: (archive: RecoveryArchive, key: string) => void;
  onSessionEnded: () => void;
}) {
  const { t } = useTranslation(["auth", "common"]);
  const locale = useFormatLocale();
  const archives = useQuery({
    queryKey: ["setup-recovery", "archives"],
    queryFn: ({ signal }) => listRecoveryArchives(token, { signal }),
    retry: false,
  });
  const form = useForm<z.infer<ReturnType<typeof makeKeySchema>>>({
    resolver: zodResolver(
      makeKeySchema(
        t("setup.restore.local.chooseArchive"),
        t("setup.restore.local.keyInvalid"),
      ),
    ),
    defaultValues: { archive: "", key: "" },
  });
  const usable = (archives.data ?? []).filter(
    (archive) => archive.status === "complete",
  );
  const submit = form.handleSubmit((values) => {
    const archive = usable.find((item) => item.id === values.archive);
    if (archive) onChoose(archive, values.key.toLowerCase());
  });
  const errors = form.formState.errors;
  return (
    <form noValidate onSubmit={(event) => void submit(event)}>
      <FieldGroup>
        <ListState
          pending={archives.isPending}
          loading={t("setup.restore.local.loading")}
          error={archives.error}
          empty={usable.length === 0 ? <NoLocalArchives /> : undefined}
          onSessionEnded={onSessionEnded}
        >
          <Field data-invalid={errors.archive ? true : undefined}>
            <FieldLabel id="recovery-archive-label">
              {t("setup.restore.local.archive")}
            </FieldLabel>
            <RadioGroup
              aria-labelledby="recovery-archive-label"
              value={form.watch("archive")}
              onValueChange={(value) =>
                form.setValue("archive", String(value), {
                  shouldValidate: true,
                })
              }
            >
              {usable.map((archive) => (
                <ChoiceItem
                  key={archive.id}
                  id={`recovery-archive-${archive.id}`}
                  value={archive.id}
                  title={formatDateTime(archive.createdAt, locale)}
                >
                  <p className="text-sm text-muted-foreground">
                    {t("setup.restore.local.archiveFacts", {
                      version: archive.tilecastVersion,
                      size: formatBytes(archive.sizeBytes, locale),
                    })}
                  </p>
                  <p className="break-all font-mono text-xs text-muted-foreground">
                    {archive.fileName}
                  </p>
                </ChoiceItem>
              ))}
            </RadioGroup>
            <FieldError>{errors.archive?.message}</FieldError>
          </Field>
        </ListState>
        {archives.data ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            disabled={archives.isFetching}
            onClick={() => void archives.refetch()}
          >
            <RefreshCw aria-hidden="true" />
            {t("setup.restore.local.refresh")}
          </Button>
        ) : null}
        {usable.length > 0 ? (
          <Field data-invalid={errors.key ? true : undefined}>
            <FieldLabel htmlFor="recovery-key">
              {t("setup.restore.local.key")}
            </FieldLabel>
            <Input
              id="recovery-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              aria-invalid={errors.key ? true : undefined}
              {...form.register("key")}
            />
            <FieldDescription>
              {t("setup.restore.local.keyHint")}
            </FieldDescription>
            <FieldError>{errors.key?.message}</FieldError>
          </Field>
        ) : null}
        <div className="flex justify-between gap-2">
          <Button type="button" variant="ghost" onClick={onBack}>
            {t("setup.previous")}
          </Button>
          <Button type="submit" disabled={usable.length === 0}>
            {t("common:actions.next")}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}

function NoLocalArchives() {
  const { t } = useTranslation("auth");
  return (
    <Alert>
      <AlertTitle>{t("setup.restore.local.emptyTitle")}</AlertTitle>
      <AlertDescription className="grid gap-2">
        {t("setup.restore.local.empty")}
        <HostCommand command={IMPORT_COMMAND} />
      </AlertDescription>
    </Alert>
  );
}

function makeRepositorySchema(
  passwordRequired: string,
  system: Parameters<typeof checkLocation>[2],
) {
  return z
    .object({
      ...locationShape,
      repositoryPassword: z.string().min(1, passwordRequired),
    })
    .superRefine((value, context) => {
      checkLocation(
        value,
        (path, message) =>
          context.addIssue({ code: "custom", path: [path], message }),
        system,
        true,
      );
    });
}

type RepositoryValues = z.input<ReturnType<typeof makeRepositorySchema>>;
type RepositoryOutput = z.output<ReturnType<typeof makeRepositorySchema>>;

function OffsiteInstallations({
  token,
  onBack,
  onChoose,
  onSessionEnded,
}: {
  token: string;
  onBack: () => void;
  onChoose: (installation: RecoverableInstallation) => void;
  onSessionEnded: () => void;
}) {
  const { t } = useTranslation(["auth", "common"]);
  const offsite = useQuery({
    queryKey: ["setup-recovery", "offsite"],
    queryFn: ({ signal }) => getRecoveryOffsite(token, { signal }),
    retry: false,
  });
  // The connection job decides when the repository is connected; this
  // view reads its result rather than being told from an effect.
  const [connectJobId, setConnectJobId] = useState<string>();
  const connectJob = useRecoveryJob(token, connectJobId);
  const connected = connectJob.finished?.status === "succeeded";
  if (offsite.isPending)
    return <Loading label={t("setup.restore.offsite.loading")} />;
  if (offsite.error)
    return <QueryProblem error={offsite.error} onExit={onSessionEnded} />;
  if (!offsite.data.resticAvailable)
    return (
      <div className="grid gap-4">
        <Alert variant="destructive">
          <AlertDescription>
            {t("setup.restore.offsite.noRestic")}
          </AlertDescription>
        </Alert>
        <Button
          type="button"
          variant="ghost"
          className="w-fit"
          onClick={onBack}
        >
          {t("setup.previous")}
        </Button>
      </div>
    );
  if (!offsite.data.configured && !connected)
    return (
      <ConnectRepository
        token={token}
        approvedRoots={offsite.data.approvedRoots}
        publicKey={offsite.data.publicKey}
        job={connectJobId ? connectJob : undefined}
        onStarted={setConnectJobId}
        onEdit={() => setConnectJobId(undefined)}
        onBack={onBack}
        onScanned={() => void offsite.refetch()}
        onSessionEnded={onSessionEnded}
      />
    );
  return (
    <ChooseInstallation
      token={token}
      onBack={onBack}
      onChoose={onChoose}
      onSessionEnded={onSessionEnded}
    />
  );
}

function ConnectRepository({
  token,
  approvedRoots,
  publicKey,
  job,
  onStarted,
  onEdit,
  onBack,
  onScanned,
  onSessionEnded,
}: {
  token: string;
  approvedRoots: string[];
  publicKey?: string;
  /** The connection job, once one started. */
  job?: RecoveryJob;
  onStarted: (jobId: string) => void;
  /** Returns from the job to the form. */
  onEdit: () => void;
  onBack: () => void;
  onScanned: () => void;
  onSessionEnded: () => void;
}) {
  const { t } = useTranslation(["auth", "common"]);
  const { t: system } = useTranslation("system");
  const form = useForm<RepositoryValues, unknown, RepositoryOutput>({
    resolver: zodResolver(
      makeRepositorySchema(t("setup.restore.offsite.passwordRequired"), system),
    ),
    defaultValues: {
      ...locationDefaults(undefined, approvedRoots),
      repositoryPassword: "",
    },
  });
  const hostKey = useSftpHostKey(
    form,
    (endpoint) => scanRecoveryHostKey(token, endpoint),
    undefined,
    onScanned,
  );
  // Connecting starts a recovery job; the wizard follows that job by its ID.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  const connect = useMutation({
    mutationFn: (values: RepositoryOutput) =>
      connectRecoveryRepository(token, {
        destination: destinationOf(values, hostKey.confirmedKey ?? ""),
        password: values.repositoryPassword,
        ...(values.type === "s3"
          ? {
              s3Key: {
                accessKeyId: values.accessKeyId,
                secretAccessKey: values.secretAccessKey,
              },
            }
          : {}),
      }),
    retry: false,
    onSuccess: (started) => {
      form.setValue("repositoryPassword", "");
      form.setValue("secretAccessKey", "");
      onStarted(started.id);
    },
  });
  const type = form.watch("type");
  const submit = form.handleSubmit((values) => {
    if (values.type === "sftp" && !hostKey.ready) return;
    connect.mutate(values);
  });
  const errors = form.formState.errors;
  if (job)
    return (
      <div className="grid gap-4">
        <RecoveryJobView job={job} onSessionEnded={onSessionEnded} />
        <Button
          type="button"
          variant="ghost"
          className="w-fit"
          onClick={onEdit}
        >
          {t("setup.previous")}
        </Button>
      </div>
    );
  return (
    <form noValidate onSubmit={(event) => void submit(event)}>
      <FieldGroup>
        <p className="text-sm text-muted-foreground">
          {t("setup.restore.offsite.connectHint")}
        </p>
        <BackupDestinationFields
          form={form}
          idPrefix="recovery"
          approvedRoots={approvedRoots}
          hostKey={hostKey}
          publicKey={publicKey}
          s3Credentials={{ editable: true }}
        />
        <Field data-invalid={errors.repositoryPassword ? true : undefined}>
          <FieldLabel htmlFor="recovery-repository-password">
            {t("setup.restore.offsite.password")}
          </FieldLabel>
          <Input
            id="recovery-repository-password"
            type="password"
            autoComplete="off"
            aria-invalid={errors.repositoryPassword ? true : undefined}
            {...form.register("repositoryPassword")}
          />
          <FieldDescription>
            {t("setup.restore.offsite.passwordHint")}
          </FieldDescription>
          <FieldError>{errors.repositoryPassword?.message}</FieldError>
        </Field>
        {type === "sftp" && !hostKey.ready ? (
          <p className="text-sm text-muted-foreground">
            {t("setup.restore.offsite.hostKeyRequired")}
          </p>
        ) : null}
        {connect.error ? (
          <QueryProblem error={connect.error} onExit={onSessionEnded} />
        ) : null}
        <div className="flex justify-between gap-2">
          <Button type="button" variant="ghost" onClick={onBack}>
            {t("setup.previous")}
          </Button>
          <Button
            type="submit"
            disabled={connect.isPending || (type === "sftp" && !hostKey.ready)}
          >
            {t("setup.restore.offsite.connect")}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}

function ChooseInstallation({
  token,
  onBack,
  onChoose,
  onSessionEnded,
}: {
  token: string;
  onBack: () => void;
  onChoose: (installation: RecoverableInstallation) => void;
  onSessionEnded: () => void;
}) {
  const { t } = useTranslation(["auth", "common"]);
  const locale = useFormatLocale();
  const found = useQuery({
    queryKey: ["setup-recovery", "installations"],
    queryFn: ({ signal }) => listRecoverableInstallations(token, { signal }),
    retry: false,
  });
  const [selected, setSelected] = useState<string>();
  const [missing, setMissing] = useState(false);
  const installations = found.data ?? [];
  const choose = () => {
    const installation = installations.find(
      (item) => item.installationId === selected,
    );
    if (installation) onChoose(installation);
    else setMissing(true);
  };
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        choose();
      }}
    >
      <FieldGroup>
        <ListState
          pending={found.isPending}
          loading={t("setup.restore.offsite.searching")}
          error={found.error}
          empty={installations.length === 0 ? <NoInstallations /> : undefined}
          onSessionEnded={onSessionEnded}
        >
          <Field data-invalid={missing || undefined}>
            <FieldLabel id="recovery-installation-label">
              {t("setup.restore.offsite.installation")}
            </FieldLabel>
            <RadioGroup
              aria-labelledby="recovery-installation-label"
              value={selected ?? ""}
              onValueChange={(value) => {
                setSelected(String(value));
                setMissing(false);
              }}
            >
              {installations.map((item) => (
                <ChoiceItem
                  key={item.installationId}
                  id={`recovery-installation-${item.installationId}`}
                  value={item.installationId}
                  title={item.publicUrl || item.host}
                >
                  <p className="text-sm text-muted-foreground">
                    {t("setup.restore.offsite.installationFacts", {
                      time: formatDateTime(item.archiveTime, locale),
                      version: item.serverVersion,
                    })}
                  </p>
                  <ReenterCredentials items={item.reenterCredentials} />
                </ChoiceItem>
              ))}
            </RadioGroup>
            <FieldError>
              {missing ? t("setup.restore.offsite.chooseInstallation") : null}
            </FieldError>
          </Field>
        </ListState>
        <div className="flex justify-between gap-2">
          <Button type="button" variant="ghost" onClick={onBack}>
            {t("setup.previous")}
          </Button>
          <Button type="submit" disabled={installations.length === 0}>
            {t("common:actions.next")}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}

function NoInstallations() {
  const { t } = useTranslation("auth");
  return (
    <Alert>
      <AlertTitle>{t("setup.restore.offsite.emptyTitle")}</AlertTitle>
      <AlertDescription>{t("setup.restore.offsite.empty")}</AlertDescription>
    </Alert>
  );
}

/** The credentials that a restored installation asks for again. */
function ReenterCredentials({ items }: { items: string[] }) {
  const { t } = useTranslation("auth");
  if (items.length === 0) return null;
  return (
    <p className="text-sm text-muted-foreground">
      {t("setup.restore.reenter", { items: items.join(", ") })}
    </p>
  );
}

function ConfirmRestore({
  token,
  choice,
  onBack,
  onStarted,
  onSessionEnded,
}: {
  token: string;
  choice: Choice;
  onBack: () => void;
  onStarted: (job: ManagedJob) => void;
  onSessionEnded: () => void;
}) {
  const { t } = useTranslation(["auth", "common"]);
  const locale = useFormatLocale();
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState(false);
  // The restore runs as a job that the wizard follows by its ID.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  const start = useMutation({
    mutationFn: () =>
      restoreInstallation(
        token,
        choice.source === "local"
          ? {
              source: "local",
              archiveId: choice.archive.id,
              ...(choice.key ? { presentationNetworkKey: choice.key } : {}),
              confirm: "RESTORE",
            }
          : {
              source: "offsite",
              installationId: choice.installation.installationId,
              confirm: "RESTORE",
            },
      ),
    retry: false,
    onSuccess: onStarted,
  });
  const from =
    choice.source === "local"
      ? t("setup.restore.confirm.fromArchive", {
          time: formatDateTime(choice.archive.createdAt, locale),
        })
      : t("setup.restore.confirm.fromRepository", {
          name: choice.installation.publicUrl || choice.installation.host,
          time: formatDateTime(choice.installation.archiveTime, locale),
        });
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (typed.trim() !== "RESTORE") {
          setTypedError(true);
          return;
        }
        start.mutate();
      }}
    >
      <FieldGroup>
        <p className="font-medium">{from}</p>
        <ul className="grid list-disc gap-2 pl-5 text-sm text-muted-foreground">
          <li>{t("setup.restore.confirm.replaces")}</li>
          <li>{t("setup.restore.confirm.signIn")}</li>
          <li>{t("setup.restore.confirm.players")}</li>
          {choice.source === "local" && !choice.key ? (
            <li>{t("setup.restore.confirm.noKey")}</li>
          ) : null}
          {choice.source === "offsite" &&
          choice.installation.reenterCredentials.length > 0 ? (
            <li>
              {t("setup.restore.reenter", {
                items: choice.installation.reenterCredentials.join(", "),
              })}
            </li>
          ) : null}
          <li>{t("setup.restore.confirm.failure")}</li>
        </ul>
        <Field data-invalid={typedError ? true : undefined}>
          <FieldLabel htmlFor="recovery-confirm">
            {t("setup.restore.confirm.typeLabel")}
          </FieldLabel>
          <Input
            id="recovery-confirm"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            className="font-mono"
            aria-invalid={typedError ? true : undefined}
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              setTypedError(false);
            }}
          />
          <FieldError>
            {typedError ? t("setup.restore.confirm.typeError") : null}
          </FieldError>
        </Field>
        {start.error ? (
          <QueryProblem error={start.error} onExit={onSessionEnded} />
        ) : null}
        <div className="flex justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={onBack}
            disabled={start.isPending}
          >
            {t("setup.previous")}
          </Button>
          <Button
            type="submit"
            variant="destructive"
            disabled={start.isPending}
          >
            {t("setup.restore.confirm.submit")}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}

/**
 * Follows a recovery job. The Server restarts while a restore runs, so a
 * network error means "reconnecting", not failure. Callers read the
 * outcome from the result instead of being notified from an effect.
 */
function useRecoveryJob(token: string, jobId: string | undefined) {
  const query = useQuery({
    queryKey: ["setup-recovery", "job", jobId],
    queryFn: ({ signal }) => getRecoveryJob(token, jobId ?? "", { signal }),
    enabled: jobId !== undefined,
    refetchInterval: (state) =>
      jobFinished(state.state.data) || sessionEnded(state.state.error)
        ? false
        : 1_500,
    retry: (count, error) => isReconnecting(error) && count < 2,
  });
  return {
    query,
    /** The Supervisor refused the recovery session. */
    lost: sessionEnded(query.error),
    finished: jobFinished(query.data) ? query.data : undefined,
    reconnecting: isReconnecting(query.error),
  };
}

type RecoveryJob = ReturnType<typeof useRecoveryJob>;

function RecoveryJobView({
  job,
  onSessionEnded,
  hideLost = false,
}: {
  job: RecoveryJob;
  /** The action of the "enter the setup code again" button. */
  onSessionEnded: () => void;
  /** The caller explains a refused session itself. */
  hideLost?: boolean;
}) {
  const { t } = useTranslation(["system", "common"]);
  const { query, reconnecting } = job;
  if (job.lost)
    return hideLost ? null : <SessionEnded onExit={onSessionEnded} />;
  if (query.error && !reconnecting)
    return (
      <Alert variant="destructive">
        <AlertDescription className="grid gap-3">
          {apiErrorMessage(query.error)}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void query.refetch()}>
              {t("common:actions.retry")}
            </Button>
            <Button variant="ghost" onClick={onSessionEnded}>
              {t("common:actions.close")}
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  if (!query.data)
    return (
      <Loading
        label={reconnecting ? t("jobs.reconnecting") : t("jobs.loading")}
      />
    );
  return <MaintenanceJobView job={query.data} reconnecting={reconnecting} />;
}

/**
 * The restore itself. When it commits, the recovery session ends and the
 * installation is no longer waiting for setup: Studio then asks for a
 * restored account. A restore that fails before it replaces this
 * installation keeps the session, so the job result stays visible.
 */
function RestoreProgress({
  token,
  jobId,
  onExit,
  onBack,
}: {
  token: string;
  jobId: string;
  onExit: () => void;
  onBack: () => void;
}) {
  const { t } = useTranslation(["auth", "common"]);
  const client = useQueryClient();
  const job = useRecoveryJob(token, jobId);
  // A committed restore ends the session, so either outcome means the
  // installation may have been replaced: ask the Server which it is.
  const ended = job.lost || job.finished?.status === "succeeded";
  const failed = job.finished !== undefined && !ended;
  const outcome = useQuery({
    queryKey: ["setup-recovery", "outcome", jobId],
    queryFn: api.authStatus,
    enabled: ended,
    retry: (count, error) => isReconnecting(error) && count < 20,
    retryDelay: 3_000,
  });
  const restored = outcome.data ? !outcome.data.setupRequired : false;
  const signIn = () =>
    void client.invalidateQueries({ queryKey: ["auth", "status"] });
  if (restored)
    return (
      <div className="grid gap-4 text-center" role="status">
        <CircleCheck
          aria-hidden="true"
          className="mx-auto size-10 text-[var(--tc-status-success)]"
        />
        <p className="font-medium">{t("setup.restore.done.title")}</p>
        <p className="text-sm text-muted-foreground">
          {t("setup.restore.done.description")}
        </p>
        <Button onClick={signIn} autoFocus>
          {t("setup.restore.done.signIn")}
        </Button>
      </div>
    );
  if (ended && outcome.data?.setupRequired)
    return <SessionEnded onExit={onExit} />;
  return (
    <div className="grid gap-4">
      <RecoveryJobView job={job} onSessionEnded={onExit} hideLost />
      {failed ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={onBack}>
            {t("common:actions.back")}
          </Button>
          <Button variant="ghost" onClick={onExit}>
            {t("common:actions.close")}
          </Button>
        </div>
      ) : null}
      {ended && outcome.isError ? (
        <Alert variant="destructive">
          <AlertDescription className="grid gap-3">
            {apiErrorMessage(outcome.error)}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => void outcome.refetch()}>
                {t("common:actions.retry")}
              </Button>
              <Button variant="ghost" onClick={onExit}>
                {t("common:actions.close")}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
      {ended && !outcome.isError && !outcome.data ? (
        <Loading label={t("setup.restore.progress.waiting")} />
      ) : null}
    </div>
  );
}
