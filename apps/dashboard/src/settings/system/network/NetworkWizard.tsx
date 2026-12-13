import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import type { TFunction } from "i18next";
import { Trans, useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Cloud,
  Copy,
  Globe,
  House,
  Network,
  Router,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { api } from "../../../api/client";
import type {
  ManagedNetworkPlan,
  ManagedNetworkView,
  ManagedPasskeyImpact,
} from "../../../api/domains/installation";
import { useAuth } from "../../../auth/AuthProvider";
import {
  installationKeys,
  installationQueries,
  rememberWatchedJob,
} from "../../../data/installation";
import { apiErrorMessage } from "../../../i18n";
import { copyText } from "../../../lib/clipboard";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Card, CardContent } from "../../../components/ui/card";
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
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../../components/ui/tabs";
import { Loading, useInstallationStatus } from "../shared";
import { CloudflareSetup } from "./CloudflareSetup";
import {
  PROXY_KINDS,
  REMOTE_MODES,
  SETUPS,
  addressChoices,
  buildRequest,
  hostnameProblem,
  initialState,
  proxyAddressChoices,
  proxyExample,
  remoteModeOf,
  upstreamOf,
  usesLocal,
  type Setup,
  type WizardState,
} from "./model";
import { NetworkChecks } from "./NetworkChecks";

/** The radio value of automatic Cloudflare setup. */
const AUTOMATIC = "cloudflare-automatic";
type SetupChoice = Setup | typeof AUTOMATIC;

const setupIcons: Record<SetupChoice, typeof House> = {
  [AUTOMATIC]: Sparkles,
  local: House,
  mixed: Network,
  "cloudflare-tunnel": Cloud,
  "managed-https": ShieldCheck,
  "external-proxy": Router,
};

const STEP_ORDER = ["choose", "details", "review"] as const;
type Step = (typeof STEP_ORDER)[number];

/** A block of text with a copy button. */
export function CopyBlock({
  value,
  label,
  multiline = false,
}: {
  value: string;
  label: string;
  multiline?: boolean;
}) {
  const { t } = useTranslation("system");
  return (
    <div className="flex items-start gap-2">
      <pre
        aria-label={label}
        className={`min-w-0 flex-1 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs ${multiline ? "whitespace-pre" : "whitespace-nowrap"}`}
      >
        {value}
      </pre>
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        aria-label={t("network.copy", { label })}
        onClick={() =>
          void copyText(value, {
            success: t("network.copied"),
            failure: t("network.copyFailed"),
          })
        }
      >
        <Copy aria-hidden="true" />
      </Button>
    </div>
  );
}

/**
 * The guided network setup. It never changes anything until the last step:
 * the review runs the host checks, explains what moves, and the Supervisor
 * then applies the change as a transaction that confirms or rolls back.
 *
 * With `guided`, first-run setup embeds it after the Owner asked for remote
 * access: it offers only the remote modes, keeps local access as it is, and
 * renders without its own card. Automatic Cloudflare setup comes first when
 * the installation offers it, otherwise Cloudflare Tunnel.
 */
export function NetworkWizard({
  view,
  guided = false,
  remote = false,
  onClose,
  onStarted,
  onApplying,
}: {
  view: ManagedNetworkView;
  guided?: boolean;
  /** Opened to add remote access: automatic Cloudflare is preselected. */
  remote?: boolean;
  onClose: () => void;
  onStarted: () => void;
  onApplying: (origin: string) => void;
}) {
  const { t } = useTranslation("system");
  const interfaces = useQuery(installationQueries.interfaces());
  const status = useInstallationStatus();
  const automatic =
    view.available.cloudflareTunnel &&
    (status.data?.operations ?? []).includes("network-cloudflare");
  if (interfaces.isPending)
    return <Loading label={t("network.wizard.loadingInterfaces")} />;
  return (
    <WizardBody
      view={view}
      guided={guided}
      report={interfaces.data}
      interfacesError={interfaces.error}
      automaticAvailable={automatic}
      remote={remote || guided}
      onClose={onClose}
      onStarted={onStarted}
      onApplying={onApplying}
    />
  );
}

/** The remote mode first-run setup suggests: the first one available. */
function suggestedRemoteMode(
  view: ManagedNetworkView,
): WizardState["mixedMode"] {
  if (view.available.cloudflareTunnel) return "cloudflare-tunnel";
  if (view.available.managedHttps) return "managed-https";
  return "external-proxy";
}

function initialWizardState(
  view: ManagedNetworkView,
  report: Parameters<typeof initialState>[1],
  guided: boolean,
): WizardState {
  const state = initialState(view, report);
  if (!guided || state.setup !== "local") return state;
  // Remote Studio for staff; screens at the site keep the local network.
  return { ...state, setup: "mixed", mixedMode: suggestedRemoteMode(view) };
}

type Errors = Partial<
  Record<
    | "localAddress"
    | "localPort"
    | "localHostname"
    | "hostname"
    | "proxyAddresses"
    | "acmeEmail"
    | "upstreamAddress"
    | "publicPort"
    | "token",
    string
  >
>;

function validateDetails(
  state: WizardState,
  choices: ReturnType<typeof addressChoices>,
  tokenStored: boolean,
  t: TFunction<["system", "common"]>,
): Errors {
  const mode = remoteModeOf(state);
  const next: Errors = {};
  if (usesLocal(state)) {
    if (!state.localAddress)
      next.localAddress = t("network.validation.localAddress");
    const port = Number(state.localPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      next.localPort = t("network.validation.port");
    const localName = state.localHostname.trim().toLowerCase();
    if (
      localName &&
      (hostnameProblem(localName + ".x") === "format" ||
        !localName.endsWith(".local"))
    )
      next.localHostname = t("network.validation.hostnameFormat");
    if (
      !localName &&
      choices.some(
        (choice) =>
          choice.address === state.localAddress && choice.scope !== "private",
      )
    )
      next.localHostname = t("network.validation.hostnameFormat");
  }
  if (mode !== "none") {
    const problem = hostnameProblem(state.hostname);
    if (problem) next.hostname = t(`network.validation.hostname.${problem}`);
  }
  if (mode === "managed-https") {
    if (state.proxyAddresses.length === 0)
      next.proxyAddresses = t("network.validation.proxyAddresses");
    if (
      state.acmeEmail.trim() &&
      !/^[^\s@]+@[^\s@]+$/.test(state.acmeEmail.trim())
    )
      next.acmeEmail = t("network.validation.email");
  }
  if (mode === "external-proxy") {
    if (state.upstream === "network" && !state.upstreamAddress)
      next.upstreamAddress = t("network.validation.localAddress");
    const port = Number(state.publicPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      next.publicPort = t("network.validation.port");
  }
  if (mode === "cloudflare-tunnel") {
    const token = state.token.trim();
    if (!token && !tokenStored)
      next.token = t("network.validation.tokenRequired");
    else if (token && (token.length < 64 || /\s/.test(token)))
      next.token = t("network.validation.tokenFormat");
  }
  return next;
}

function WizardBody({
  view,
  guided,
  report,
  interfacesError,
  automaticAvailable,
  remote,
  onClose,
  onStarted,
  onApplying,
}: {
  view: ManagedNetworkView;
  guided: boolean;
  report: Parameters<typeof initialState>[1];
  interfacesError: unknown;
  automaticAvailable: boolean;
  remote: boolean;
  onClose: () => void;
  onStarted: () => void;
  onApplying: (origin: string) => void;
}) {
  const { t } = useTranslation(["system", "common"]);
  const auth = useAuth();
  const client = useQueryClient();
  const headingId = useId();
  const [step, setStep] = useState<Step>("choose");
  // The wizard replaces the control that opened it, and each step replaces
  // the controls of the last one. Move focus to the step's heading so that
  // keyboard and screen reader users continue from the new step.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [step]);
  const [state, setState] = useState<WizardState>(() =>
    initialWizardState(view, report, guided),
  );
  // Automatic setup is recommended for remote access. It is preselected
  // only when the Owner asked for remote access; changing other settings
  // starts from the current setup.
  const [automatic, setAutomatic] = useState(automaticAvailable && remote);
  const [cloudflare, setCloudflare] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [acknowledged, setAcknowledged] = useState(false);
  const choices = useMemo(() => addressChoices(report), [report]);
  const proxyChoices = useMemo(() => proxyAddressChoices(report), [report]);
  const set = <K extends keyof WizardState>(key: K, value: WizardState[K]) =>
    setState((current) => ({ ...current, [key]: value }));
  const tokenStored =
    view.network.remote.mode === "cloudflare-tunnel" &&
    view.network.remote.tokenSet === true;

  const plan = useMutation({
    mutationFn: () =>
      api.planManagedNetwork(
        buildRequest(view, state),
        auth.status?.csrfToken ?? "",
      ),
    // A plan is read-only, but checks may outlast the current network snapshot.
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: installationKeys.network });
    },
  });
  const apply = useMutation({
    mutationFn: (revision: number) =>
      api.changeManagedNetwork(
        {
          ...buildRequest(view, state),
          revision,
          acknowledgePasskeys: acknowledged,
        },
        auth.status?.csrfToken ?? "",
      ),
    onSuccess: (job) => {
      rememberWatchedJob(job.id);
      client.setQueryData(installationKeys.job(job.id), job);
      void client.invalidateQueries({ queryKey: installationKeys.network });
      void client.invalidateQueries({ queryKey: installationKeys.jobs });
      // The token is not kept in the browser once it was sent.
      setState((current) => ({ ...current, token: "" }));
      onStarted();
    },
  });

  const review = () => {
    const next = validateDetails(state, choices, tokenStored, t);
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setAcknowledged(false);
    setStep("review");
    plan.mutate();
  };

  if (cloudflare)
    return (
      <CloudflareSetup
        view={view}
        report={report}
        guided={guided}
        onBack={() => setCloudflare(false)}
        onClose={onClose}
        onStarted={onStarted}
        onApplying={onApplying}
      />
    );

  return (
    <WizardFrame guided={guided} headingId={headingId}>
      <WizardHeader
        guided={guided}
        step={step}
        headingId={headingId}
        headingRef={heading}
        applying={apply.isPending}
        onClose={onClose}
      />

      {step === "choose" ? (
        guided ? (
          <GuidedChooseStep
            state={state}
            set={set}
            view={view}
            automatic={automaticAvailable ? automatic : undefined}
            setAutomatic={setAutomatic}
          />
        ) : (
          <ChooseStep
            state={state}
            set={set}
            view={view}
            automatic={automaticAvailable ? automatic : undefined}
            setAutomatic={setAutomatic}
          />
        )
      ) : null}
      {step === "details" ? (
        <DetailsStep
          state={state}
          set={set}
          errors={errors}
          choices={choices}
          proxyChoices={proxyChoices}
          interfacesError={interfacesError}
          view={view}
          tokenStored={tokenStored}
          keepLocal={guided && view.network.local.enabled}
        />
      ) : null}
      {step === "review" ? (
        <ReviewStep
          plan={plan.data?.plan}
          passkeys={plan.data?.passkeys}
          planError={plan.error}
          planning={plan.isPending}
          acknowledged={acknowledged}
          setAcknowledged={setAcknowledged}
          retry={() => plan.mutate()}
        />
      ) : null}

      {apply.error ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(apply.error)}</AlertDescription>
        </Alert>
      ) : null}

      <WizardActions
        step={step}
        setStep={setStep}
        review={review}
        planning={plan.isPending}
        applying={apply.isPending}
        plan={plan.data?.plan}
        passkeys={plan.data?.passkeys}
        acknowledged={acknowledged}
        onNext={() => (automatic ? setCloudflare(true) : setStep("details"))}
        onApply={() => {
          if (!plan.data?.plan.ready) return;
          onApplying(plan.data.plan.studioOrigin);
          apply.mutate(plan.data.plan.revision);
        }}
      />
    </WizardFrame>
  );
}

/** Settings shows the wizard as a card; first-run setup, inside its own. */
export function WizardFrame({
  guided,
  headingId,
  children,
}: {
  guided: boolean;
  headingId: string;
  children: ReactNode;
}) {
  if (guided)
    return (
      <section aria-labelledby={headingId} className="grid gap-6 border-t pt-6">
        {children}
      </section>
    );
  return (
    <Card>
      <CardContent className="grid gap-6 py-6">{children}</CardContent>
    </Card>
  );
}

function WizardHeader({
  guided,
  step,
  headingId,
  headingRef,
  applying,
  onClose,
}: {
  guided: boolean;
  step: Step;
  headingId: string;
  headingRef: Ref<HTMLHeadingElement>;
  applying: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation(["system", "common"]);
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="grid gap-1">
        {/* First-run setup shows its own step; a second counter would
            compete with it. */}
        {guided ? null : (
          <p className="text-xs font-medium text-muted-foreground">
            {t("network.wizard.step", {
              current: STEP_ORDER.indexOf(step) + 1,
              total: STEP_ORDER.length,
            })}
          </p>
        )}
        <h3
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="text-base font-semibold outline-none"
        >
          {guided && step === "choose"
            ? t("network.wizard.guidedChooseTitle")
            : t(`network.wizard.${step}Title`)}
        </h3>
      </div>
      <Button variant="ghost" size="sm" disabled={applying} onClick={onClose}>
        {t("common:actions.cancel")}
      </Button>
    </header>
  );
}

function canApply(
  plan: ManagedNetworkPlan | undefined,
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

function WizardActions({
  step,
  setStep,
  review,
  planning,
  applying,
  plan,
  passkeys,
  acknowledged,
  onNext,
  onApply,
}: {
  step: Step;
  setStep: (step: Step) => void;
  review: () => void;
  planning: boolean;
  applying: boolean;
  plan: ManagedNetworkPlan | undefined;
  passkeys: ManagedPasskeyImpact | undefined;
  acknowledged: boolean;
  onNext: () => void;
  onApply: () => void;
}) {
  const { t } = useTranslation(["system", "common"]);
  return (
    <footer className="flex flex-wrap justify-between gap-2">
      {step !== "choose" ? (
        <Button
          variant="outline"
          disabled={applying}
          onClick={() => setStep(step === "review" ? "details" : "choose")}
        >
          <ArrowLeft aria-hidden="true" />
          {t("common:actions.back")}
        </Button>
      ) : (
        <span />
      )}
      {step === "choose" ? (
        <Button onClick={onNext}>
          {t("common:actions.next")}
          <ArrowRight aria-hidden="true" />
        </Button>
      ) : null}
      {step === "details" ? (
        <Button onClick={review}>
          {t("network.wizard.check")}
          <ArrowRight aria-hidden="true" />
        </Button>
      ) : null}
      {step === "review" ? (
        <Button
          disabled={
            planning || applying || !canApply(plan, passkeys, acknowledged)
          }
          onClick={onApply}
        >
          {t("network.wizard.apply")}
        </Button>
      ) : null}
    </footer>
  );
}

function ChooseStep({
  state,
  set,
  view,
  automatic,
  setAutomatic,
}: {
  state: WizardState;
  set: <K extends keyof WizardState>(key: K, value: WizardState[K]) => void;
  view: ManagedNetworkView;
  /** Undefined when this release cannot set up Cloudflare automatically. */
  automatic: boolean | undefined;
  setAutomatic: (value: boolean) => void;
}) {
  const { t } = useTranslation("system");
  const available = (setup: Setup) => {
    const mode = setup === "mixed" ? state.mixedMode : setup;
    if (mode === "managed-https") return view.available.managedHttps;
    if (mode === "cloudflare-tunnel") return view.available.cloudflareTunnel;
    return true;
  };
  return (
    <div className="grid gap-4">
      <RadioGroup
        value={automatic ? AUTOMATIC : state.setup}
        onValueChange={(value) => {
          setAutomatic(value === AUTOMATIC);
          if (value !== AUTOMATIC) set("setup", value as Setup);
        }}
        aria-label={t("network.wizard.chooseTitle")}
        className="grid gap-2"
      >
        {automatic !== undefined ? (
          <SetupOption
            setup={AUTOMATIC}
            disabled={false}
            badge={t("network.setups.recommended")}
          />
        ) : null}
        {SETUPS.map((setup) => (
          <SetupOption
            key={setup}
            setup={setup}
            disabled={setup !== "mixed" && !available(setup)}
            badge={setup === "local" ? t("network.setups.simplest") : undefined}
          />
        ))}
      </RadioGroup>
      {state.setup === "mixed" && !automatic ? (
        <Field>
          <FieldLabel htmlFor="network-mixed-mode">
            {t("network.wizard.mixedMode")}
          </FieldLabel>
          <NativeSelect
            id="network-mixed-mode"
            value={state.mixedMode}
            onChange={(event) =>
              set("mixedMode", event.target.value as WizardState["mixedMode"])
            }
          >
            {REMOTE_MODES.map((mode) => (
              <NativeSelectOption
                key={mode}
                value={mode}
                disabled={
                  (mode === "managed-https" && !view.available.managedHttps) ||
                  (mode === "cloudflare-tunnel" &&
                    !view.available.cloudflareTunnel)
                }
              >
                {t(`network.setups.${mode}.title`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <FieldDescription>{t("network.wizard.mixedHint")}</FieldDescription>
        </Field>
      ) : null}
    </div>
  );
}

/** One setup in a chooser: a radio card with an icon and a description. */
function SetupOption({
  setup,
  disabled,
  badge,
}: {
  setup: SetupChoice;
  disabled: boolean;
  badge?: string;
}) {
  const { t } = useTranslation("system");
  const Icon = setupIcons[setup];
  const key = setup === AUTOMATIC ? "automatic" : setup;
  return (
    <FieldLabel
      htmlFor={`network-setup-${setup}`}
      className="flex w-full cursor-pointer items-start gap-3 rounded-lg border p-3 has-data-checked:border-primary has-data-checked:bg-primary/5"
    >
      <RadioGroupItem
        value={setup}
        id={`network-setup-${setup}`}
        disabled={disabled}
        className="mt-0.5"
      />
      <Icon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <span className="grid gap-0.5">
        <span className="text-sm font-medium">
          {t(`network.setups.${key}.title`)}
          {badge ? (
            <span className="ms-2 text-xs font-normal text-muted-foreground">
              {badge}
            </span>
          ) : null}
        </span>
        <span className="text-sm font-normal text-muted-foreground">
          {disabled
            ? t("network.setups.unavailable")
            : t(`network.setups.${key}.description`)}
        </span>
      </span>
    </FieldLabel>
  );
}

/**
 * The first-run choice of a remote mode. Automatic Cloudflare setup, or a
 * Cloudflare Tunnel without it, needs no router change, so it comes first;
 * the modes that need a router or a proxy stay behind "Other ways" until
 * asked for.
 */
function GuidedChooseStep({
  state,
  set,
  view,
  automatic,
  setAutomatic,
}: {
  state: WizardState;
  set: <K extends keyof WizardState>(key: K, value: WizardState[K]) => void;
  view: ManagedNetworkView;
  /** Undefined when this release cannot set up Cloudflare automatically. */
  automatic: boolean | undefined;
  setAutomatic: (value: boolean) => void;
}) {
  const { t } = useTranslation("system");
  const offersAutomatic = automatic !== undefined;
  const suggestedMode = suggestedRemoteMode(view);
  const suggested: SetupChoice = offersAutomatic ? AUTOMATIC : suggestedMode;
  const value: SetupChoice = automatic ? AUTOMATIC : state.mixedMode;
  const [more, setMore] = useState(value !== suggested);
  const available = (mode: WizardState["mixedMode"]) => {
    if (mode === "managed-https") return view.available.managedHttps;
    if (mode === "cloudflare-tunnel") return view.available.cloudflareTunnel;
    return true;
  };
  const modes = more
    ? REMOTE_MODES
    : REMOTE_MODES.filter((mode) => mode === suggested);
  const choose = (next: SetupChoice) => {
    setAutomatic(next === AUTOMATIC);
    if (next !== AUTOMATIC) set("mixedMode", next as WizardState["mixedMode"]);
  };
  return (
    <div className="grid gap-3">
      <RadioGroup
        value={value}
        onValueChange={(next) => choose(next as SetupChoice)}
        aria-label={t("network.wizard.guidedChooseTitle")}
        className="grid gap-2"
      >
        {offersAutomatic ? (
          <SetupOption
            setup={AUTOMATIC}
            disabled={false}
            badge={t("network.setups.recommended")}
          />
        ) : null}
        {modes.map((mode) => (
          <SetupOption
            key={mode}
            setup={mode}
            disabled={!available(mode)}
            // Without automatic setup, only the tunnel works without router
            // or proxy changes.
            badge={
              !offersAutomatic &&
              mode === "cloudflare-tunnel" &&
              available(mode)
                ? t("network.setups.recommended")
                : undefined
            }
          />
        ))}
      </RadioGroup>
      <Button
        variant="outline"
        size="sm"
        className="w-fit"
        aria-expanded={more}
        onClick={() => {
          // Hiding the other ways leaves the suggested one chosen.
          if (more) choose(suggested);
          setMore(!more);
        }}
      >
        <ChevronDown
          aria-hidden="true"
          className={
            more
              ? "rotate-180 motion-safe:transition-transform"
              : "motion-safe:transition-transform"
          }
        />
        {t("network.wizard.otherWays")}
      </Button>
    </div>
  );
}

function DetailsStep({
  state,
  set,
  errors,
  choices,
  proxyChoices,
  interfacesError,
  view,
  tokenStored,
  keepLocal,
}: {
  state: WizardState;
  set: <K extends keyof WizardState>(key: K, value: WizardState[K]) => void;
  errors: Errors;
  choices: ReturnType<typeof addressChoices>;
  proxyChoices: ReturnType<typeof proxyAddressChoices>;
  interfacesError: unknown;
  view: ManagedNetworkView;
  tokenStored: boolean;
  /** First-run setup keeps working local access as it is. */
  keepLocal: boolean;
}) {
  const { t } = useTranslation("system");
  const mode = remoteModeOf(state);
  const localOrigin = view.playerOrigins.find(
    (origin) => origin.kind === "local",
  )?.url;
  // A local value that fails its check is shown so that it can be fixed.
  const localProblem = Boolean(
    errors.localAddress || errors.localPort || errors.localHostname,
  );
  const hideLocal = keepLocal && Boolean(localOrigin) && !localProblem;
  return (
    <FieldGroup>
      {interfacesError ? (
        <Alert>
          <AlertDescription>
            {apiErrorMessage(interfacesError)}
          </AlertDescription>
        </Alert>
      ) : null}
      {usesLocal(state) && hideLocal ? (
        <p className="text-sm text-muted-foreground">
          {t("network.wizard.localKept", { origin: localOrigin })}
        </p>
      ) : null}
      {usesLocal(state) && !hideLocal ? (
        <LocalFields
          state={state}
          set={set}
          errors={errors}
          choices={choices}
        />
      ) : null}

      {mode !== "none" ? (
        <RemoteFields
          state={state}
          set={set}
          errors={errors}
          choices={choices}
          proxyChoices={proxyChoices}
          view={view}
          tokenStored={tokenStored}
          mode={mode}
        />
      ) : null}
    </FieldGroup>
  );
}

type NetworkFieldProps = {
  state: WizardState;
  set: <K extends keyof WizardState>(key: K, value: WizardState[K]) => void;
  errors: Errors;
};

function LocalFields({
  state,
  set,
  errors,
  choices,
}: NetworkFieldProps & { choices: ReturnType<typeof addressChoices> }) {
  const { t } = useTranslation("system");
  return (
    <FieldSet>
      <FieldLegend>{t("network.wizard.localLegend")}</FieldLegend>
      <FieldDescription>
        {state.setup === "mixed"
          ? t("network.wizard.localMixedHint")
          : t("network.wizard.localHint")}
      </FieldDescription>
      <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
        <LocalAddressField
          state={state}
          set={set}
          errors={errors}
          choices={choices}
        />
        <Field data-invalid={errors.localPort ? true : undefined}>
          <FieldLabel htmlFor="network-local-port">
            {t("network.wizard.port")}
          </FieldLabel>
          <Input
            id="network-local-port"
            inputMode="numeric"
            value={state.localPort}
            aria-invalid={errors.localPort ? true : undefined}
            onChange={(event) => set("localPort", event.target.value)}
          />
          <FieldError>{errors.localPort}</FieldError>
        </Field>
      </div>
      <Field data-invalid={errors.localHostname ? true : undefined}>
        <FieldLabel htmlFor="network-local-hostname">
          {t("network.wizard.localHostname")}
        </FieldLabel>
        <Input
          id="network-local-hostname"
          autoComplete="off"
          spellCheck={false}
          placeholder="signage.school.local"
          value={state.localHostname}
          aria-invalid={errors.localHostname ? true : undefined}
          onChange={(event) => set("localHostname", event.target.value)}
        />
        <FieldDescription>
          {t("network.wizard.localHostnameHint")}
        </FieldDescription>
        <FieldError>{errors.localHostname}</FieldError>
      </Field>
      <Field orientation="horizontal">
        <Switch
          id="network-discovery"
          checked={state.discovery}
          onCheckedChange={(checked) => set("discovery", checked)}
        />
        <div className="grid gap-0.5">
          <FieldLabel htmlFor="network-discovery">
            {t("network.wizard.discovery")}
          </FieldLabel>
          <FieldDescription>
            {t("network.wizard.discoveryHint")}
          </FieldDescription>
        </div>
      </Field>
    </FieldSet>
  );
}

function LocalAddressField({
  state,
  set,
  errors,
  choices,
}: NetworkFieldProps & { choices: ReturnType<typeof addressChoices> }) {
  const { t } = useTranslation("system");
  const selected = choices.find(
    (choice) => choice.address === state.localAddress,
  );
  const addressOptions = (
    <>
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
          {choice.vpn ? ` — ${t("network.wizard.vpn")}` : ""}
        </NativeSelectOption>
      ))}
    </>
  );
  return (
    <Field data-invalid={errors.localAddress ? true : undefined}>
      <FieldLabel htmlFor="network-local-address">
        {t("network.wizard.localAddress")}
      </FieldLabel>
      <NativeSelect
        id="network-local-address"
        value={state.localAddress}
        aria-invalid={errors.localAddress ? true : undefined}
        onChange={(event) => set("localAddress", event.target.value)}
      >
        {addressOptions}
      </NativeSelect>
      {selected?.dynamic ? (
        <FieldDescription>{t("network.wizard.dhcpHint")}</FieldDescription>
      ) : null}
      {selected?.vpn ? (
        <FieldDescription>{t("network.wizard.vpnHint")}</FieldDescription>
      ) : null}
      <FieldError>{errors.localAddress}</FieldError>
    </Field>
  );
}

function RemoteFields({
  state,
  set,
  errors,
  choices,
  proxyChoices,
  view,
  tokenStored,
  mode,
}: NetworkFieldProps & {
  choices: ReturnType<typeof addressChoices>;
  proxyChoices: ReturnType<typeof proxyAddressChoices>;
  view: ManagedNetworkView;
  tokenStored: boolean;
  mode: Exclude<ReturnType<typeof remoteModeOf>, "none">;
}) {
  const { t } = useTranslation("system");
  return (
    <FieldSet>
      <FieldLegend>{t("network.wizard.remoteLegend")}</FieldLegend>
      <Field data-invalid={errors.hostname ? true : undefined}>
        <FieldLabel htmlFor="network-hostname">
          {t("network.wizard.hostname")}
        </FieldLabel>
        <Input
          id="network-hostname"
          autoComplete="off"
          spellCheck={false}
          placeholder="signage.example.org"
          value={state.hostname}
          aria-invalid={errors.hostname ? true : undefined}
          onChange={(event) => set("hostname", event.target.value)}
        />
        <FieldDescription>
          {t(`network.wizard.hostnameHint.${mode}`)}
        </FieldDescription>
        <FieldError>{errors.hostname}</FieldError>
      </Field>

      {mode === "managed-https" ? (
        <ManagedHttpsFields
          state={state}
          set={set}
          errors={errors}
          proxyChoices={proxyChoices}
        />
      ) : null}

      {mode === "cloudflare-tunnel" ? (
        <TunnelFields
          state={state}
          set={set}
          errors={errors}
          tokenStored={tokenStored}
        />
      ) : null}

      {mode === "external-proxy" ? (
        <ExternalProxyFields
          state={state}
          set={set}
          errors={errors}
          choices={choices}
          view={view}
        />
      ) : null}
    </FieldSet>
  );
}

function ManagedHttpsFields({
  state,
  set,
  errors,
  proxyChoices,
}: NetworkFieldProps & {
  proxyChoices: ReturnType<typeof proxyAddressChoices>;
}) {
  const { t } = useTranslation("system");
  const selectedAddresses = new Set(state.proxyAddresses);
  return (
    <>
      <Field data-invalid={errors.proxyAddresses ? true : undefined}>
        <FieldLabel>{t("network.wizard.proxyAddresses")}</FieldLabel>
        <div className="grid gap-2">
          {proxyChoices.map((choice) => (
            <Field
              key={`${choice.interface}-${choice.address}`}
              orientation="horizontal"
            >
              <Checkbox
                id={`network-proxy-${choice.address}`}
                checked={selectedAddresses.has(choice.address)}
                onCheckedChange={(checked) =>
                  set(
                    "proxyAddresses",
                    checked
                      ? [...state.proxyAddresses, choice.address].slice(0, 4)
                      : state.proxyAddresses.filter(
                          (address) => address !== choice.address,
                        ),
                  )
                }
              />
              <FieldLabel
                htmlFor={`network-proxy-${choice.address}`}
                className="font-normal"
              >
                {t("network.wizard.addressOption", {
                  address: choice.address,
                  interface: choice.interface,
                })}
              </FieldLabel>
            </Field>
          ))}
        </div>
        <FieldDescription>
          {t("network.wizard.proxyAddressesHint")}
        </FieldDescription>
        <FieldError>{errors.proxyAddresses}</FieldError>
      </Field>
      <Field data-invalid={errors.acmeEmail ? true : undefined}>
        <FieldLabel htmlFor="network-acme-email">
          {t("network.wizard.acmeEmail")}
        </FieldLabel>
        <Input
          id="network-acme-email"
          type="email"
          autoComplete="email"
          value={state.acmeEmail}
          aria-invalid={errors.acmeEmail ? true : undefined}
          onChange={(event) => set("acmeEmail", event.target.value)}
        />
        <FieldDescription>{t("network.wizard.acmeEmailHint")}</FieldDescription>
        <FieldError>{errors.acmeEmail}</FieldError>
      </Field>
      <Guidance title={t("network.wizard.httpsGuideTitle")}>
        <ol className="list-decimal space-y-1 ps-5">
          <li>
            {t("network.wizard.httpsGuide.dns", {
              hostname: state.hostname || "signage.example.org",
            })}
          </li>
          <li>
            {t("network.wizard.httpsGuide.ports", {
              address: state.proxyAddresses[0] ?? "",
            })}
          </li>
          <li>{t("network.wizard.httpsGuide.issue")}</li>
        </ol>
      </Guidance>
    </>
  );
}

function TunnelFields({
  state,
  set,
  errors,
  tokenStored,
}: NetworkFieldProps & { tokenStored: boolean }) {
  const { t } = useTranslation("system");
  return (
    <>
      <Guidance title={t("network.wizard.tunnelGuideTitle")}>
        <ol className="list-decimal space-y-1 ps-5">
          <li>{t("network.wizard.tunnelGuide.create")}</li>
          <li>{t("network.wizard.tunnelGuide.token")}</li>
          <li>
            <Trans
              t={t}
              i18nKey="network.wizard.tunnelGuide.route"
              values={{
                hostname: state.hostname || "signage.example.org",
              }}
              components={{ code: <code className="font-mono" /> }}
            />
          </li>
          <li>{t("network.wizard.tunnelGuide.policies")}</li>
        </ol>
      </Guidance>
      <Field data-invalid={errors.token ? true : undefined}>
        <FieldLabel htmlFor="network-token">
          {t("network.wizard.token")}
        </FieldLabel>
        <Input
          id="network-token"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={
            tokenStored
              ? t("network.wizard.tokenStoredPlaceholder")
              : "eyJhIjoi…"
          }
          value={state.token}
          aria-invalid={errors.token ? true : undefined}
          onChange={(event) => set("token", event.target.value)}
        />
        <FieldDescription>
          {tokenStored
            ? t("network.wizard.tokenStoredHint")
            : t("network.wizard.tokenHint")}
        </FieldDescription>
        <FieldError>{errors.token}</FieldError>
      </Field>
    </>
  );
}

function ExternalProxyFields({
  state,
  set,
  errors,
  choices,
  view,
}: {
  state: WizardState;
  set: <K extends keyof WizardState>(key: K, value: WizardState[K]) => void;
  errors: Errors;
  choices: ReturnType<typeof addressChoices>;
  view: ManagedNetworkView;
}) {
  const { t } = useTranslation("system");
  const upstream = upstreamOf(state, view.network.recoveryPort);
  return (
    <>
      <Field>
        <FieldLabel htmlFor="network-upstream">
          {t("network.wizard.proxyLocation")}
        </FieldLabel>
        <NativeSelect
          id="network-upstream"
          value={state.upstream}
          onChange={(event) =>
            set("upstream", event.target.value as WizardState["upstream"])
          }
        >
          <NativeSelectOption value="host">
            {t("network.wizard.proxyOnHost")}
          </NativeSelectOption>
          <NativeSelectOption value="network">
            {t("network.wizard.proxyElsewhere")}
          </NativeSelectOption>
        </NativeSelect>
      </Field>
      {state.upstream === "network" ? (
        <Field data-invalid={errors.upstreamAddress ? true : undefined}>
          <FieldLabel htmlFor="network-upstream-address">
            {t("network.wizard.upstreamAddress")}
          </FieldLabel>
          <NativeSelect
            id="network-upstream-address"
            value={state.upstreamAddress}
            onChange={(event) => set("upstreamAddress", event.target.value)}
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
          <FieldError>{errors.upstreamAddress}</FieldError>
        </Field>
      ) : null}
      <Field data-invalid={errors.publicPort ? true : undefined}>
        <FieldLabel htmlFor="network-public-port">
          {t("network.wizard.publicPort")}
        </FieldLabel>
        <Input
          id="network-public-port"
          inputMode="numeric"
          className="w-32"
          value={state.publicPort}
          onChange={(event) => set("publicPort", event.target.value)}
        />
        <FieldError>{errors.publicPort}</FieldError>
      </Field>
      {upstream && proxyExample("caddy", state.hostname, upstream) ? (
        <Guidance title={t("network.wizard.proxyGuideTitle")}>
          <p>{t("network.wizard.proxyGuide.upstream")}</p>
          <CopyBlock value={upstream} label={t("network.wizard.upstream")} />
          <p>{t("network.wizard.proxyGuide.requirements")}</p>
          <Tabs defaultValue="caddy">
            <TabsList>
              {PROXY_KINDS.map((kind) => (
                <TabsTrigger key={kind} value={kind}>
                  {t(`network.wizard.proxyKinds.${kind}`)}
                </TabsTrigger>
              ))}
            </TabsList>
            {PROXY_KINDS.map((kind) => (
              <TabsContent key={kind} value={kind}>
                <CopyBlock
                  multiline
                  value={proxyExample(
                    kind,
                    state.hostname.trim().toLowerCase(),
                    upstream,
                  )}
                  label={t(`network.wizard.proxyKinds.${kind}`)}
                />
              </TabsContent>
            ))}
          </Tabs>
        </Guidance>
      ) : null}
    </>
  );
}

function Guidance({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid gap-2 rounded-lg bg-muted/40 p-4 text-sm">
      <p className="flex items-center gap-2 font-medium">
        <Globe aria-hidden="true" className="size-4 text-muted-foreground" />
        {title}
      </p>
      <div className="grid gap-2 text-muted-foreground">{children}</div>
    </div>
  );
}

function ReviewStep({
  plan,
  passkeys,
  planError,
  planning,
  acknowledged,
  setAcknowledged,
  retry,
}: {
  plan: ManagedNetworkPlan | undefined;
  passkeys: ManagedPasskeyImpact | undefined;
  planError: unknown;
  planning: boolean;
  acknowledged: boolean;
  setAcknowledged: (value: boolean) => void;
  retry: () => void;
}) {
  const { t } = useTranslation("system");
  if (planning) return <Loading label={t("network.wizard.checking")} />;
  if (planError || !plan || !passkeys)
    return (
      <Alert variant="destructive">
        <AlertDescription className="grid gap-2">
          <p>{apiErrorMessage(planError)}</p>
          <Button variant="outline" size="sm" className="w-fit" onClick={retry}>
            {t("network.wizard.checkAgain")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  const moves = plan.studioOrigin !== plan.previousOrigin;
  return (
    <div className="grid gap-4">
      <dl className="divide-y divide-border rounded-xl bg-muted/40 px-4 text-sm">
        <div className="grid gap-1 py-3 sm:grid-cols-[12rem_1fr]">
          <dt className="text-muted-foreground">
            {t("network.studioAddress")}
          </dt>
          <dd className="font-medium break-words">
            {moves
              ? t("network.wizard.moves", {
                  from: plan.previousOrigin,
                  to: plan.studioOrigin,
                })
              : plan.studioOrigin}
          </dd>
        </div>
        {plan.playerOrigins.map((origin) => (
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
      <NetworkChecks checks={plan.checks} />
      {!plan.ready ? (
        <Alert variant="destructive">
          <AlertDescription>{t("network.wizard.notReady")}</AlertDescription>
        </Alert>
      ) : null}
      {plan.requiresConfirmation ? (
        <Alert>
          <ShieldCheck aria-hidden="true" />
          <AlertTitle>{t("network.wizard.confirmationTitle")}</AlertTitle>
          <AlertDescription>
            {t("network.wizard.confirmation", { origin: plan.studioOrigin })}
          </AlertDescription>
        </Alert>
      ) : null}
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
            id="network-acknowledge-passkeys"
            checked={acknowledged}
            onCheckedChange={(checked) => setAcknowledged(checked === true)}
          />
          <div className="grid gap-0.5">
            <FieldLabel htmlFor="network-acknowledge-passkeys">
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
