import { useId, useMemo, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Cloud,
  Copy,
  Globe,
  House,
  Network,
  Router,
  ShieldCheck,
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
import { Loading } from "../shared";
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

const setupIcons: Record<Setup, typeof House> = {
  local: House,
  mixed: Network,
  "cloudflare-tunnel": Cloud,
  "managed-https": ShieldCheck,
  "external-proxy": Router,
};

type Step = "choose" | "details" | "review";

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
 */
export function NetworkWizard({
  view,
  onClose,
  onStarted,
  onApplying,
}: {
  view: ManagedNetworkView;
  onClose: () => void;
  onStarted: () => void;
  onApplying: (origin: string) => void;
}) {
  const { t } = useTranslation("system");
  const interfaces = useQuery(installationQueries.interfaces());
  if (interfaces.isPending)
    return <Loading label={t("network.wizard.loadingInterfaces")} />;
  return (
    <WizardBody
      view={view}
      report={interfaces.data}
      interfacesError={interfaces.error}
      onClose={onClose}
      onStarted={onStarted}
      onApplying={onApplying}
    />
  );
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

function WizardBody({
  view,
  report,
  interfacesError,
  onClose,
  onStarted,
  onApplying,
}: {
  view: ManagedNetworkView;
  report: Parameters<typeof initialState>[1];
  interfacesError: unknown;
  onClose: () => void;
  onStarted: () => void;
  onApplying: (origin: string) => void;
}) {
  const { t } = useTranslation(["system", "common"]);
  const auth = useAuth();
  const client = useQueryClient();
  const headingId = useId();
  const [step, setStep] = useState<Step>("choose");
  const [state, setState] = useState<WizardState>(() =>
    initialState(view, report),
  );
  const [errors, setErrors] = useState<Errors>({});
  const [acknowledged, setAcknowledged] = useState(false);
  const choices = useMemo(() => addressChoices(report), [report]);
  const proxyChoices = useMemo(() => proxyAddressChoices(report), [report]);
  const set = <K extends keyof WizardState>(key: K, value: WizardState[K]) =>
    setState((current) => ({ ...current, [key]: value }));
  const mode = remoteModeOf(state);
  const tokenStored =
    view.network.remote.mode === "cloudflare-tunnel" &&
    view.network.remote.tokenSet === true;

  const plan = useMutation({
    mutationFn: () =>
      api.planManagedNetwork(
        buildRequest(view, state),
        auth.status?.csrfToken ?? "",
      ),
  });
  const apply = useMutation({
    mutationFn: () =>
      api.changeManagedNetwork(
        { ...buildRequest(view, state), acknowledgePasskeys: acknowledged },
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

  const validate = (): boolean => {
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
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const review = () => {
    if (!validate()) return;
    setAcknowledged(false);
    setStep("review");
    plan.mutate();
  };

  return (
    <Card>
      <CardContent className="grid gap-6 py-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid gap-1">
            <p className="text-xs font-medium text-muted-foreground">
              {t("network.wizard.step", {
                current: step === "choose" ? 1 : step === "details" ? 2 : 3,
                total: 3,
              })}
            </p>
            <h3 id={headingId} className="text-base font-semibold">
              {t(`network.wizard.${step}Title`)}
            </h3>
          </div>
          <Button
            variant="ghost"
            size="sm"
            disabled={apply.isPending}
            onClick={onClose}
          >
            {t("common:actions.cancel")}
          </Button>
        </header>

        {step === "choose" ? (
          <ChooseStep state={state} set={set} view={view} />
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

        <footer className="flex flex-wrap justify-between gap-2">
          {step !== "choose" ? (
            <Button
              variant="outline"
              disabled={apply.isPending}
              onClick={() => setStep(step === "review" ? "details" : "choose")}
            >
              <ArrowLeft aria-hidden="true" />
              {t("common:actions.back")}
            </Button>
          ) : (
            <span />
          )}
          {step === "choose" ? (
            <Button onClick={() => setStep("details")}>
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
                plan.isPending ||
                apply.isPending ||
                !plan.data?.plan.ready ||
                plan.data.passkeys.blocked ||
                (plan.data.passkeys.changes &&
                  plan.data.passkeys.affectedUsers > 0 &&
                  !acknowledged)
              }
              onClick={() => {
                if (!plan.data?.plan.ready) return;
                onApplying(plan.data.plan.studioOrigin);
                apply.mutate();
              }}
            >
              {t("network.wizard.apply")}
            </Button>
          ) : null}
        </footer>
      </CardContent>
    </Card>
  );
}

function ChooseStep({
  state,
  set,
  view,
}: {
  state: WizardState;
  set: <K extends keyof WizardState>(key: K, value: WizardState[K]) => void;
  view: ManagedNetworkView;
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
        value={state.setup}
        onValueChange={(value) => set("setup", value as Setup)}
        aria-label={t("network.wizard.chooseTitle")}
        className="grid gap-2"
      >
        {SETUPS.map((setup) => {
          const Icon = setupIcons[setup];
          const disabled = setup !== "mixed" && !available(setup);
          return (
            <FieldLabel
              key={setup}
              htmlFor={`network-setup-${setup}`}
              className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-data-checked:border-primary has-data-checked:bg-primary/5"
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
                  {t(`network.setups.${setup}.title`)}
                  {setup === "local" ? (
                    <span className="ms-2 text-xs font-normal text-muted-foreground">
                      {t("network.setups.simplest")}
                    </span>
                  ) : null}
                </span>
                <span className="text-sm font-normal text-muted-foreground">
                  {disabled
                    ? t("network.setups.unavailable")
                    : t(`network.setups.${setup}.description`)}
                </span>
              </span>
            </FieldLabel>
          );
        })}
      </RadioGroup>
      {state.setup === "mixed" ? (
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

function DetailsStep({
  state,
  set,
  errors,
  choices,
  proxyChoices,
  interfacesError,
  view,
  tokenStored,
}: {
  state: WizardState;
  set: <K extends keyof WizardState>(key: K, value: WizardState[K]) => void;
  errors: Errors;
  choices: ReturnType<typeof addressChoices>;
  proxyChoices: ReturnType<typeof proxyAddressChoices>;
  interfacesError: unknown;
  view: ManagedNetworkView;
  tokenStored: boolean;
}) {
  const { t } = useTranslation("system");
  const mode = remoteModeOf(state);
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
    <FieldGroup>
      {interfacesError ? (
        <Alert>
          <AlertDescription>
            {apiErrorMessage(interfacesError)}
          </AlertDescription>
        </Alert>
      ) : null}
      {usesLocal(state) ? (
        <FieldSet>
          <FieldLegend>{t("network.wizard.localLegend")}</FieldLegend>
          <FieldDescription>
            {state.setup === "mixed"
              ? t("network.wizard.localMixedHint")
              : t("network.wizard.localHint")}
          </FieldDescription>
          <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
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
                <FieldDescription>
                  {t("network.wizard.dhcpHint")}
                </FieldDescription>
              ) : null}
              {selected?.vpn ? (
                <FieldDescription>
                  {t("network.wizard.vpnHint")}
                </FieldDescription>
              ) : null}
              <FieldError>{errors.localAddress}</FieldError>
            </Field>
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
      ) : null}

      {mode !== "none" ? (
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
                        checked={state.proxyAddresses.includes(choice.address)}
                        onCheckedChange={(checked) =>
                          set(
                            "proxyAddresses",
                            checked
                              ? [...state.proxyAddresses, choice.address].slice(
                                  0,
                                  4,
                                )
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
                <FieldDescription>
                  {t("network.wizard.acmeEmailHint")}
                </FieldDescription>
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
          ) : null}

          {mode === "cloudflare-tunnel" ? (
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
      ) : null}
    </FieldGroup>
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
