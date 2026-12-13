import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, ExternalLink, KeyRound } from "lucide-react";
import { api } from "../../../api/client";
import type {
  CloudflareAuthorization,
  CloudflareHostname,
  CloudflarePlan,
  CloudflareResource,
  ManagedInterfaceReport,
  ManagedNetworkView,
  ManagedPasskeyImpact,
} from "../../../api/domains/installation";
import { useAuth } from "../../../auth/AuthProvider";
import {
  installationKeys,
  rememberWatchedJob,
} from "../../../data/installation";
import { apiErrorMessage, useFormatLocale } from "../../../i18n";
import { formatDateTime } from "../../../lib/dateTime";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "../../../components/ui/alert";
import { Button, buttonVariants } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "../../../components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "../../../components/ui/radio-group";
import { Switch } from "../../../components/ui/switch";
import { Loading } from "../shared";
import {
  HOST_COMMAND,
  accountTokenLink,
  canEnterToken,
  cloudflareRequest,
  initialCloudflareState,
  knownCode,
  labelProblem,
  loopbackSetupURL,
  sshCommand,
  userTokenLink,
  type CloudflareState,
} from "./cloudflare";
import { addressChoices } from "./model";
import { CopyBlock, WizardFrame } from "./NetworkWizard";
import { NetworkChecks } from "./NetworkChecks";

type Step = "authorize" | "domain" | "screens" | "review";
const STEPS: Step[] = ["authorize", "domain", "screens", "review"];

/** A Cloudflare refusal in Studio's words, or the Server message. */
export function useCloudflareError() {
  const { t } = useTranslation("system");
  return (error: unknown) => {
    const code =
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string"
        ? knownCode(error.code)
        : undefined;
    return code
      ? t(`network.cloudflare.codes.${code}`)
      : apiErrorMessage(error);
  };
}

/**
 * Automatic Cloudflare setup. Nothing changes in Cloudflare or on the host
 * until the Owner starts it on the review step. The Supervisor then
 * creates the listed resources and installs the connector through the
 * same network change as manual setup, with the same confirmation.
 */
export function CloudflareSetup({
  view,
  report,
  guided = false,
  onBack,
  onClose,
  onStarted,
  onApplying,
}: {
  view: ManagedNetworkView;
  report: ManagedInterfaceReport | undefined;
  /** Inside first-run setup, which shows its own card and step. */
  guided?: boolean;
  onBack: () => void;
  onClose: () => void;
  onStarted: () => void;
  onApplying: (origin: string) => void;
}) {
  const { t } = useTranslation(["system", "common"]);
  const auth = useAuth();
  const client = useQueryClient();
  const describe = useCloudflareError();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState<Step>("authorize");
  useEffect(() => heading.current?.focus(), [step]);
  const choices = addressChoices(report);
  const [authorization, setAuthorization] = useState<CloudflareAuthorization>();
  const [state, setState] = useState<CloudflareState>(() =>
    initialCloudflareState(
      view,
      report?.recommendation?.address ?? choices[0]?.address ?? "",
    ),
  );
  // First-run setup adds remote access for staff and promised that screens
  // at the site keep the local network, so it never offers to turn that off.
  const keptOrigin =
    guided && view.network.local.enabled
      ? view.playerOrigins.find((origin) => origin.kind === "local")?.url
      : undefined;
  const [acknowledged, setAcknowledged] = useState(false);
  const set = <K extends keyof CloudflareState>(
    key: K,
    value: CloudflareState[K],
  ) => setState((current) => ({ ...current, [key]: value }));
  const csrf = auth.status?.csrfToken ?? "";
  const request = authorization
    ? cloudflareRequest(view, authorization.id, state)
    : undefined;

  // Checking a name and planning read Cloudflare and change nothing, so no
  // cached Server state goes stale.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  const hostname = useMutation({
    mutationFn: () =>
      api.checkCloudflareHostname(
        {
          authorizationId: authorization?.id ?? "",
          zoneId: state.zoneId,
          label: state.label.trim().toLowerCase(),
        },
        csrf,
      ),
    onSuccess: (result) => {
      if (result.available) setStep("screens");
    },
  });
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  const plan = useMutation({
    mutationFn: () => api.planCloudflare(request!, csrf),
  });
  const start = useMutation({
    mutationFn: () =>
      api.provisionCloudflare(
        { ...request!, acknowledgePasskeys: acknowledged },
        csrf,
      ),
    onSuccess: (job) => {
      rememberWatchedJob(job.id);
      client.setQueryData(installationKeys.job(job.id), job);
      void client.invalidateQueries({ queryKey: installationKeys.network });
      void client.invalidateQueries({ queryKey: installationKeys.jobs });
      if (plan.data) onApplying(`https://${plan.data.plan.hostname}`);
      onStarted();
    },
  });

  const [labelError, setLabelError] = useState<string>();
  const checkName = () => {
    const problem = labelProblem(state.label);
    if (problem) {
      setLabelError(t(`network.cloudflare.label.${problem}`));
      return;
    }
    setLabelError(undefined);
    hostname.mutate();
  };
  const review = () => {
    setAcknowledged(false);
    setStep("review");
    plan.mutate();
  };
  const zone = authorization?.zones.find((item) => item.id === state.zoneId);

  return (
    <WizardFrame guided={guided} headingId={headingId}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          {guided ? null : (
            <p className="text-xs font-medium text-muted-foreground">
              {t("network.wizard.step", {
                current: STEPS.indexOf(step) + 2,
                total: STEPS.length + 1,
              })}
            </p>
          )}
          <h3
            id={headingId}
            ref={heading}
            tabIndex={-1}
            className="text-base font-semibold outline-none"
          >
            {t(`network.cloudflare.steps.${step}`)}
          </h3>
        </div>
        <Button
          variant="ghost"
          size="sm"
          disabled={start.isPending}
          onClick={onClose}
        >
          {t("common:actions.cancel")}
        </Button>
      </header>

      {step === "authorize" ? (
        <CloudflareAuthorize
          view={view}
          rules={state.compatibility}
          setRules={(value) => set("compatibility", value)}
          onAuthorized={(next) => {
            setAuthorization(next);
            const usable = next.zones.find((item) => item.usable);
            set("zoneId", usable?.id ?? "");
            setStep("domain");
          }}
        />
      ) : null}
      {step === "domain" && authorization ? (
        <DomainStep
          authorization={authorization}
          state={state}
          set={set}
          zone={zone}
          labelError={labelError}
          check={hostname}
        />
      ) : null}
      {step === "screens" ? (
        <ScreensStep
          state={state}
          set={set}
          choices={choices}
          hostname={hostname.data?.hostname ?? ""}
          keptOrigin={keptOrigin}
        />
      ) : null}
      {step === "review" ? (
        <ReviewStep
          plan={plan.data?.plan}
          passkeys={plan.data?.passkeys}
          error={plan.error}
          planning={plan.isPending}
          acknowledged={acknowledged}
          setAcknowledged={setAcknowledged}
          retry={() => plan.mutate()}
        />
      ) : null}

      {start.error ? (
        <Alert variant="destructive">
          <AlertDescription>{describe(start.error)}</AlertDescription>
        </Alert>
      ) : null}

      <SetupFooter
        step={step}
        busy={start.isPending}
        onBack={() =>
          step === "authorize"
            ? onBack()
            : setStep(STEPS[STEPS.indexOf(step) - 1] ?? "authorize")
        }
        canCheckName={Boolean(zone?.usable) && !hostname.isPending}
        onCheckName={checkName}
        canReview={state.displays !== "local" || Boolean(state.localAddress)}
        onReview={review}
        startReady={
          !plan.isPending &&
          canStart(plan.data?.plan, plan.data?.passkeys, acknowledged)
        }
        onStart={() => start.mutate()}
      />
    </WizardFrame>
  );
}

/** Chooses the Cloudflare zone and the name the Server gets in it. */
function DomainStep({
  authorization,
  state,
  set,
  zone,
  labelError,
  check,
}: {
  authorization: CloudflareAuthorization;
  state: CloudflareState;
  set: <K extends keyof CloudflareState>(
    key: K,
    value: CloudflareState[K],
  ) => void;
  zone: CloudflareAuthorization["zones"][number] | undefined;
  labelError: string | undefined;
  check: {
    data: CloudflareHostname | undefined;
    error: Error | null;
    reset: () => void;
  };
}) {
  const { t } = useTranslation("system");
  const describe = useCloudflareError();
  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor="cloudflare-zone">
          {t("network.cloudflare.zone")}
        </FieldLabel>
        <NativeSelect
          id="cloudflare-zone"
          value={state.zoneId}
          onChange={(event) => {
            check.reset();
            set("zoneId", event.target.value);
          }}
        >
          {authorization.zones.map((item) => (
            <NativeSelectOption
              key={item.id}
              value={item.id}
              disabled={!item.usable}
            >
              {item.usable
                ? item.name
                : t("network.cloudflare.zoneUnusable", {
                    name: item.name,
                  })}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldDescription>
          {authorization.zones.some((item) => !item.usable)
            ? t("network.cloudflare.zoneUnusableHint")
            : t("network.cloudflare.zoneHint")}
        </FieldDescription>
      </Field>
      <Field
        data-invalid={
          labelError || check.data?.available === false ? true : undefined
        }
      >
        <FieldLabel htmlFor="cloudflare-label">
          {t("network.cloudflare.name")}
        </FieldLabel>
        <div className="flex min-w-0 items-center gap-2">
          <Input
            id="cloudflare-label"
            className="max-w-48"
            autoComplete="off"
            spellCheck={false}
            value={state.label}
            onChange={(event) => {
              check.reset();
              set("label", event.target.value);
            }}
          />
          <span className="truncate text-sm text-muted-foreground">
            .{zone?.name ?? ""}
          </span>
        </div>
        <FieldDescription>{t("network.cloudflare.nameHint")}</FieldDescription>
        <FieldError>
          {labelError ??
            (check.data && !check.data.available
              ? t("network.cloudflare.nameTaken", {
                  hostname: check.data.hostname,
                  types: (check.data.recordTypes ?? []).join(", "),
                })
              : undefined)}
        </FieldError>
      </Field>
      {check.error ? (
        <Alert variant="destructive">
          <AlertDescription>{describe(check.error)}</AlertDescription>
        </Alert>
      ) : null}
      {authorization.truncated ? (
        <p className="text-sm text-muted-foreground">
          {t("network.cloudflare.truncated")}
        </p>
      ) : null}
    </FieldGroup>
  );
}

function SetupFooter({
  step,
  busy,
  onBack,
  canCheckName,
  onCheckName,
  canReview,
  onReview,
  startReady,
  onStart,
}: {
  step: Step;
  busy: boolean;
  onBack: () => void;
  canCheckName: boolean;
  onCheckName: () => void;
  canReview: boolean;
  onReview: () => void;
  startReady: boolean;
  onStart: () => void;
}) {
  const { t } = useTranslation(["system", "common"]);
  return (
    <footer className="flex flex-wrap justify-between gap-2">
      <Button variant="outline" disabled={busy} onClick={onBack}>
        <ArrowLeft aria-hidden="true" />
        {t("common:actions.back")}
      </Button>
      {step === "domain" ? (
        <Button disabled={!canCheckName} onClick={onCheckName}>
          {t("network.cloudflare.checkName")}
          <ArrowRight aria-hidden="true" />
        </Button>
      ) : null}
      {step === "screens" ? (
        <Button disabled={!canReview} onClick={onReview}>
          {t("network.wizard.check")}
          <ArrowRight aria-hidden="true" />
        </Button>
      ) : null}
      {step === "review" ? (
        <Button disabled={busy || !startReady} onClick={onStart}>
          {t("network.cloudflare.start")}
        </Button>
      ) : null}
    </footer>
  );
}

function canStart(
  plan: CloudflarePlan | undefined,
  passkeys: ManagedPasskeyImpact | undefined,
  acknowledged: boolean,
) {
  return Boolean(
    plan?.ready &&
    passkeys &&
    !passkeys.blocked &&
    (!passkeys.changes || passkeys.affectedUsers <= 0 || acknowledged),
  );
}

const PERMISSIONS = ["tunnel", "zone", "dns"] as const;

/**
 * Verifies a temporary API token. A token is typed only on a secure page;
 * on plain HTTP the Owner authorizes on the host or through an SSH tunnel,
 * and this page picks the authorization up.
 */
export function CloudflareAuthorize({
  view,
  rules,
  setRules,
  onAuthorized,
  compact = false,
}: {
  view: ManagedNetworkView;
  rules: boolean;
  setRules?: (value: boolean) => void;
  onAuthorized: (authorization: CloudflareAuthorization) => void;
  compact?: boolean;
}) {
  const { t } = useTranslation(["system", "common"]);
  const auth = useAuth();
  const client = useQueryClient();
  const locale = useFormatLocale();
  const describe = useCloudflareError();
  const secure = canEnterToken();
  const [token, setToken] = useState("");
  // An authorization made with tilecast-admin on the host appears here.
  const existing = useQuery({
    queryKey: installationKeys.cloudflareAuthorization,
    queryFn: ({ signal }) => api.cloudflareAuthorization({ signal }),
    retry: false,
    refetchInterval: secure ? false : 3_000,
  });
  const authorize = useMutation({
    mutationFn: () =>
      api.authorizeCloudflare(token.trim(), auth.status?.csrfToken ?? ""),
    onSuccess: (authorization) => {
      client.setQueryData(
        installationKeys.cloudflareAuthorization,
        authorization,
      );
      setToken("");
      onAuthorized(authorization);
    },
  });
  const hostAuthorization =
    existing.data?.source === "host" ? existing.data : undefined;

  return (
    <div className="grid gap-4">
      {!compact ? (
        <div className="grid gap-2 text-sm">
          <p>{t("network.cloudflare.authorizeIntro")}</p>
          <ul className="list-disc space-y-1 ps-5 text-muted-foreground">
            {PERMISSIONS.map((permission) => (
              <li key={permission}>
                {t(`network.cloudflare.permissions.${permission}`)}
              </li>
            ))}
            {rules ? (
              <li>{t("network.cloudflare.permissions.rules")}</li>
            ) : null}
          </ul>
          <p className="text-muted-foreground">
            {t("network.cloudflare.restrict")}
          </p>
        </div>
      ) : null}
      {setRules ? (
        <Field orientation="horizontal">
          <Checkbox
            id="cloudflare-rules"
            checked={rules}
            onCheckedChange={(checked) => setRules(checked === true)}
          />
          <div className="grid gap-0.5">
            <FieldLabel htmlFor="cloudflare-rules">
              {t("network.cloudflare.compatibility")}
            </FieldLabel>
            <FieldDescription>
              {t("network.cloudflare.compatibilityHint")}
            </FieldDescription>
          </div>
        </Field>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <a
          className={buttonVariants({ variant: "outline" })}
          href={accountTokenLink(rules)}
          target="_blank"
          rel="noreferrer"
        >
          <ExternalLink aria-hidden="true" />
          {t("network.cloudflare.createAccountToken")}
        </a>
        <a
          className={buttonVariants({ variant: "ghost" })}
          href={userTokenLink()}
          target="_blank"
          rel="noreferrer"
        >
          {t("network.cloudflare.createUserToken")}
        </a>
      </div>
      <p className="text-xs text-muted-foreground">
        {t("network.cloudflare.userTokenHint")}
      </p>
      {hostAuthorization ? (
        <Alert role="status">
          <KeyRound aria-hidden="true" />
          <AlertTitle>{t("network.cloudflare.hostReadyTitle")}</AlertTitle>
          <AlertDescription className="grid gap-2">
            <p>
              {t("network.cloudflare.hostReady", {
                time: formatDateTime(hostAuthorization.expiresAt, locale),
              })}
            </p>
            <Button
              className="w-fit"
              onClick={() => onAuthorized(hostAuthorization)}
            >
              {t("network.cloudflare.useHost")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {secure ? (
        <Field data-invalid={authorize.error ? true : undefined}>
          <FieldLabel htmlFor="cloudflare-token">
            {t("network.cloudflare.token")}
          </FieldLabel>
          <div className="flex flex-wrap gap-2">
            <Input
              id="cloudflare-token"
              type="password"
              className="min-w-0 flex-1"
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(event) => setToken(event.target.value)}
            />
            <Button
              disabled={!token.trim() || authorize.isPending}
              onClick={() => authorize.mutate()}
            >
              {t("network.cloudflare.verify")}
            </Button>
          </div>
          <FieldDescription>
            {t("network.cloudflare.tokenHint")}
          </FieldDescription>
          <FieldError>
            {authorize.error ? describe(authorize.error) : undefined}
          </FieldError>
        </Field>
      ) : (
        <InsecureAuthorization view={view} />
      )}
    </div>
  );
}

function InsecureAuthorization({ view }: { view: ManagedNetworkView }) {
  const { t } = useTranslation("system");
  return (
    <Alert>
      <KeyRound aria-hidden="true" />
      <AlertTitle>{t("network.cloudflare.insecureTitle")}</AlertTitle>
      <AlertDescription className="grid gap-3">
        <p>{t("network.cloudflare.insecure")}</p>
        <div className="grid gap-1">
          <p className="font-medium">{t("network.cloudflare.hostOption")}</p>
          <CopyBlock
            value={HOST_COMMAND}
            label={t("network.cloudflare.hostOption")}
          />
        </div>
        <div className="grid gap-1">
          <p className="font-medium">{t("network.cloudflare.sshOption")}</p>
          <CopyBlock
            value={sshCommand(view)}
            label={t("network.cloudflare.sshOption")}
          />
          <p>{t("network.cloudflare.sshThen")}</p>
          <CopyBlock
            value={loopbackSetupURL(view)}
            label={t("network.cloudflare.sshThen")}
          />
        </div>
        <p className="text-xs">{t("network.cloudflare.waiting")}</p>
      </AlertDescription>
    </Alert>
  );
}

function ScreensStep({
  state,
  set,
  choices,
  hostname,
  keptOrigin,
}: {
  state: CloudflareState;
  set: <K extends keyof CloudflareState>(
    key: K,
    value: CloudflareState[K],
  ) => void;
  choices: ReturnType<typeof addressChoices>;
  hostname: string;
  /** Local access stays exactly as it is, at this origin. */
  keptOrigin?: string;
}) {
  const { t } = useTranslation("system");
  if (keptOrigin)
    return (
      <p className="text-sm text-muted-foreground">
        {t("network.wizard.localKept", { origin: keptOrigin })}
      </p>
    );
  return (
    <FieldGroup>
      <FieldSet>
        <FieldLegend>{t("network.cloudflare.displays")}</FieldLegend>
        <RadioGroup
          value={state.displays}
          onValueChange={(value) =>
            set("displays", value as CloudflareState["displays"])
          }
          className="grid gap-2"
        >
          {(["local", "remote"] as const).map((displays) => (
            <FieldLabel
              key={displays}
              htmlFor={`cloudflare-displays-${displays}`}
              className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-data-checked:border-primary has-data-checked:bg-primary/5"
            >
              <RadioGroupItem
                value={displays}
                id={`cloudflare-displays-${displays}`}
                className="mt-0.5"
              />
              <span className="grid gap-0.5">
                <span className="text-sm font-medium">
                  {t(`network.cloudflare.displayModes.${displays}.title`)}
                </span>
                <span className="text-sm font-normal text-muted-foreground">
                  {t(
                    `network.cloudflare.displayModes.${displays}.description`,
                    {
                      hostname,
                    },
                  )}
                </span>
              </span>
            </FieldLabel>
          ))}
        </RadioGroup>
      </FieldSet>
      {state.displays === "local" ? (
        <>
          <Field>
            <FieldLabel htmlFor="cloudflare-local-address">
              {t("network.wizard.localAddress")}
            </FieldLabel>
            <NativeSelect
              id="cloudflare-local-address"
              value={state.localAddress}
              onChange={(event) => set("localAddress", event.target.value)}
            >
              {choices.length === 0 ? (
                <NativeSelectOption value="">
                  {t("network.wizard.noAddresses")}
                </NativeSelectOption>
              ) : null}
              {choices.map((choice) => (
                <NativeSelectOption
                  key={`${choice.interface}-${choice.address}`}
                  value={choice.address}
                >
                  {t("network.wizard.addressOption", {
                    address: choice.address,
                    interface: choice.interface,
                  })}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field orientation="horizontal">
            <Switch
              id="cloudflare-discovery"
              checked={state.discovery}
              onCheckedChange={(checked) => set("discovery", checked)}
            />
            <FieldLabel htmlFor="cloudflare-discovery">
              {t("network.wizard.discovery")}
            </FieldLabel>
          </Field>
        </>
      ) : null}
    </FieldGroup>
  );
}

export function ResourceList({
  resources,
}: {
  resources: CloudflareResource[];
}) {
  const { t } = useTranslation("system");
  return (
    <dl className="divide-y divide-border rounded-xl bg-muted/40 px-4 text-sm">
      {resources.map((resource) => (
        <div
          key={resource.kind}
          className="grid gap-1 py-3 sm:grid-cols-[12rem_minmax(0,1fr)]"
        >
          <dt className="text-muted-foreground">
            {t(`network.cloudflare.resources.${resource.kind}`)}
          </dt>
          <dd className="grid min-w-0 gap-0.5">
            <span className="font-medium break-words">{resource.name}</span>
            {resource.target ? (
              <span className="text-muted-foreground break-words">
                {t("network.cloudflare.target", { target: resource.target })}
              </span>
            ) : null}
            {resource.state !== "planned" ? (
              <span className="text-muted-foreground">
                {t(`network.cloudflare.states.${resource.state}`)}
              </span>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ReviewStep({
  plan,
  passkeys,
  error,
  planning,
  acknowledged,
  setAcknowledged,
  retry,
}: {
  plan: CloudflarePlan | undefined;
  passkeys: ManagedPasskeyImpact | undefined;
  error: unknown;
  planning: boolean;
  acknowledged: boolean;
  setAcknowledged: (value: boolean) => void;
  retry: () => void;
}) {
  const { t } = useTranslation("system");
  const describe = useCloudflareError();
  if (planning) return <Loading label={t("network.wizard.checking")} />;
  if (error || !plan || !passkeys)
    return (
      <Alert variant="destructive">
        <AlertDescription className="grid gap-2">
          <p>{describe(error)}</p>
          <Button variant="outline" size="sm" className="w-fit" onClick={retry}>
            {t("network.wizard.checkAgain")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  const network = plan.network;
  return (
    <div className="grid gap-4">
      <p className="text-sm">
        {t("network.cloudflare.creates", { zone: plan.zone.name })}
      </p>
      <ResourceList resources={plan.resources} />
      <dl className="divide-y divide-border rounded-xl bg-muted/40 px-4 text-sm">
        <div className="grid gap-1 py-3 sm:grid-cols-[12rem_1fr]">
          <dt className="text-muted-foreground">
            {t("network.studioAddress")}
          </dt>
          <dd className="font-medium break-words">
            {t("network.wizard.moves", {
              from: network.previousOrigin,
              to: network.studioOrigin,
            })}
          </dd>
        </div>
        {network.playerOrigins.map((origin) => (
          <div
            key={origin.url}
            className="grid gap-1 py-3 sm:grid-cols-[12rem_1fr]"
          >
            <dt className="text-muted-foreground">
              {t(`network.playerKinds.${origin.kind}`)}
            </dt>
            <dd className="font-medium break-words">{origin.url}</dd>
          </div>
        ))}
      </dl>
      <NetworkChecks checks={[...plan.checks, ...network.checks]} />
      {!plan.ready ? (
        <Alert variant="destructive">
          <AlertDescription>{t("network.wizard.notReady")}</AlertDescription>
        </Alert>
      ) : null}
      <Alert>
        <AlertTitle>{t("network.wizard.confirmationTitle")}</AlertTitle>
        <AlertDescription>
          {t("network.cloudflare.confirmation", {
            origin: network.studioOrigin,
          })}
        </AlertDescription>
      </Alert>
      {passkeys.blocked ? (
        <Alert variant="destructive">
          <AlertTitle>{t("network.wizard.passkeysBlockedTitle")}</AlertTitle>
          <AlertDescription>
            {t("network.wizard.passkeysBlocked")}
          </AlertDescription>
        </Alert>
      ) : passkeys.changes && passkeys.affectedUsers > 0 ? (
        <Field orientation="horizontal">
          <Checkbox
            id="cloudflare-acknowledge-passkeys"
            checked={acknowledged}
            onCheckedChange={(checked) => setAcknowledged(checked === true)}
          />
          <div className="grid gap-0.5">
            <FieldLabel htmlFor="cloudflare-acknowledge-passkeys">
              {t("network.wizard.passkeysAcknowledge")}
            </FieldLabel>
            <FieldDescription>
              {t("network.wizard.passkeys", { count: passkeys.affectedUsers })}
            </FieldDescription>
          </div>
        </Field>
      ) : null}
    </div>
  );
}
