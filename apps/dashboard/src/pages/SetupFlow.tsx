import { zodResolver } from "@hookform/resolvers/zod";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import {
  useForm,
  useWatch,
  type UseFormRegisterReturn,
  type UseFormReturn,
} from "react-hook-form";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { ApiError } from "../api/errors";
import {
  openRecoverySession,
  type RecoverySession,
} from "../api/domains/recovery";
import { startFirstRunGuide } from "../components/overview/firstRunPreference";
import { useAuth } from "../auth/AuthProvider";
import { makeSetupSchema, type SetupForm } from "../auth/schemas";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "../components/ui/field";
import { Input } from "../components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "../components/ui/native-select";
import { apiErrorMessage } from "../i18n";
import { timezoneLabel, timezoneOptions } from "../settings/settingValues";
import { SecureStep, WelcomeStep } from "./ManagedSetupFlow";
import { RecoveryWizard } from "./RecoveryWizard";
import {
  beginOnboarding,
  setPendingOrganizationTimezone,
} from "./onboardingHandoff";
import {
  browserTimezone,
  clearSetupDraft,
  readSetupDraft,
  writeSetupDraft,
  type SetupAnswers,
} from "./setupDraft";

const ACCOUNT_FIELDS = [
  ["ownerName", "setup.questions.ownerName.label", "text", "name"],
  ["username", "fields.username", "text", "username"],
  ["password", "fields.password", "password", "new-password"],
  [
    "confirmPassword",
    "setup.questions.confirmPassword.label",
    "password",
    "new-password",
  ],
] as const;

const ORGANIZATION_FIELDS = [
  [
    "organizationName",
    "setup.questions.organizationName.label",
    "text",
    "organization",
  ],
] as const;

const CODE_ERRORS = [
  "setup_code_required",
  "setup_code_invalid",
  "setup_code_expired",
  "setup_code_locked",
] as const;
type Step = "welcome" | "secure" | "account" | "organization" | "review";

export function SetupFlow() {
  const { status, error } = useAuth();
  const { t } = useTranslation("common");
  if (!status)
    return error ? (
      <Alert variant="destructive">
        <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
        <Button variant="outline" onClick={() => window.location.reload()}>
          {t("actions.retry")}
        </Button>
      </Alert>
    ) : null;
  if (!status.setupRequired) return null;
  const managed = status.setupCodeRequired === true;
  return (
    <SetupSteps
      key={String(managed)}
      managed={managed}
      restoreAvailable={Boolean(status.restoreAvailable)}
    />
  );
}

/** The step after the account or organization details. */
function nextDetailsStep({
  account,
  managed,
  editing,
}: {
  account: boolean;
  managed: boolean;
  editing: boolean;
}): Step {
  if (editing) return "review";
  if (!account) return "account";
  return managed ? "organization" : "review";
}

function previousDetailsStep({
  last,
  managed,
}: {
  last: boolean;
  managed: boolean;
}): Step {
  if (last) return "account";
  return managed ? "secure" : "organization";
}

function SetupFailure({ error }: { error: unknown }) {
  return (
    <Alert variant="destructive" className="mb-4">
      <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
    </Alert>
  );
}

function DetailsHeader({
  managed,
  account,
}: {
  managed: boolean;
  account: boolean;
}) {
  const { t } = useTranslation("auth");
  let title = t("setup.title");
  let description = t("setup.subtitle");
  if (account) {
    title = t("setup.managed.account.title");
    description = t("setup.managed.account.description");
  } else if (managed) {
    title = t("setup.managed.organization.title");
    description = t("setup.managed.organization.description");
  }
  return (
    <header className="mb-6 grid gap-1 text-center">
      <p className="text-xs font-medium text-muted-foreground">
        {managed
          ? t("setup.managed.stepOf", { current: account ? 2 : 3, total: 3 })
          : t("setup.stepOf", {
              step: account ? 2 : 1,
              phase: t(
                account
                  ? "setup.phases.ownerAccount"
                  : "setup.phases.organization",
              ),
            })}
      </p>
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      <p className="text-sm text-muted-foreground">{description}</p>
    </header>
  );
}

function SetupField({
  name,
  label,
  type,
  autoComplete,
  autoFocus,
  readOnly,
  message,
  registration,
}: {
  name: keyof SetupForm;
  label: string;
  type: string;
  autoComplete: string;
  autoFocus: boolean;
  readOnly: boolean;
  message?: string;
  registration: UseFormRegisterReturn;
}) {
  const { t } = useTranslation("auth");
  let hint: string | undefined;
  if (name === "password") hint = t("setup.questions.password.hint");
  else if (name === "organizationName")
    hint = t("setup.questions.organizationName.description");
  const id = `setup-${name}`;
  return (
    <Field data-invalid={message ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type={type}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        readOnly={readOnly}
        required
        {...(name === "username"
          ? { autoCapitalize: "none", spellCheck: false }
          : {})}
        aria-invalid={message ? true : undefined}
        aria-describedby={
          [hint && `${id}-hint`, message && `${id}-error`]
            .filter(Boolean)
            .join(" ") || undefined
        }
        {...registration}
      />
      {hint && <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription>}
      <FieldError id={`${id}-error`}>{message}</FieldError>
    </Field>
  );
}

function TimezoneField({
  timezone,
  zones,
  disabled,
  onChange,
}: {
  timezone: string;
  zones: readonly string[];
  disabled: boolean;
  onChange: (timezone: string) => void;
}) {
  const { t } = useTranslation("auth");
  return (
    <Field>
      <FieldLabel htmlFor="setup-timezone">
        {t("setup.managed.organization.timezone")}
      </FieldLabel>
      <NativeSelect
        id="setup-timezone"
        aria-describedby="timezone-hint"
        className="min-w-0 max-w-full"
        disabled={disabled}
        value={timezone}
        onChange={(event) => onChange(event.target.value)}
      >
        {zones.map((zone) => (
          <NativeSelectOption key={zone} value={zone}>
            {timezoneLabel(zone)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <FieldDescription id="timezone-hint">
        {t("setup.managed.organization.timezoneHint")}
      </FieldDescription>
    </Field>
  );
}

type ReviewTarget = "organizationName" | "ownerName" | "username";

function ReviewStep({
  headingRef,
  failure,
  answers,
  timezone,
  zones,
  submitting,
  submitLabel,
  onTimezone,
  onEdit,
  onCreate,
}: {
  headingRef: Ref<HTMLHeadingElement>;
  failure: ReactNode;
  answers: Record<ReviewTarget, string>;
  timezone: string;
  zones: readonly string[];
  submitting: boolean;
  submitLabel: string;
  onTimezone: (timezone: string) => void;
  onEdit: (target: ReviewTarget) => void;
  onCreate: () => void;
}) {
  const { t } = useTranslation(["auth", "common"]);
  const rows = [
    ["organizationName", t("setup.review.organizationLabel")],
    ["ownerName", t("setup.review.ownerLabel")],
    ["username", t("setup.review.usernameLabel")],
  ] as const;
  return (
    <div className="grid gap-5">
      <header className="grid gap-1 text-center">
        <p className="text-xs font-medium text-muted-foreground">
          {t("setup.review.eyebrow")}
        </p>
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="text-xl font-semibold tracking-tight outline-none"
        >
          {t("setup.review.title")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t("setup.review.description")}
        </p>
      </header>
      {failure}
      <ul className="divide-y divide-border rounded-lg bg-muted/50 px-3">
        {rows.map(([target, label]) => (
          <li
            key={label}
            className="flex items-center justify-between gap-3 py-3"
          >
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <p className="text-xs text-muted-foreground">{label}</p>
              <p className="font-medium">{answers[target].trim()}</p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              disabled={submitting}
              aria-label={`${t("common:actions.edit")} ${label}`}
              onClick={() => onEdit(target)}
            >
              {t("common:actions.edit")}
            </Button>
          </li>
        ))}
      </ul>
      <Field>
        <FieldLabel htmlFor="setup-review-timezone">
          {t("setup.review.timezoneLabel")}
        </FieldLabel>
        <NativeSelect
          id="setup-review-timezone"
          value={timezone}
          disabled={submitting}
          onChange={(event) => onTimezone(event.target.value)}
        >
          {zones.map((zone) => (
            <NativeSelectOption key={zone} value={zone}>
              {timezoneLabel(zone)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <Field>
        <Button disabled={submitting} onClick={onCreate}>
          {submitLabel}
        </Button>
        <FieldDescription className="text-center">
          {t("setup.review.passwordNote")}
        </FieldDescription>
      </Field>
    </div>
  );
}

/**
 * The Managed setup code step: the code is checked before the account is
 * created, or opens a recovery session when restoring.
 */
function useSetupCodeCheck({
  onVerified,
}: {
  onVerified: (code: string) => void;
}) {
  const { t } = useTranslation(["auth", "errors"]);
  const [restoring, setRestoring] = useState(false);
  const [recovery, setRecovery] = useState<RecoverySession>();
  const [setupCode, setSetupCode] = useState("");
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const verify = async () => {
    const code = setupCode.trim();
    if (!code) {
      setError(t("validation.setupCode"));
      return;
    }
    setChecking(true);
    setError(undefined);
    try {
      if (restoring) {
        setRecovery(await openRecoverySession(code));
        return;
      }
      await api.verifySetupCode(code);
      // Keep the form the Server compares, so a code pasted with extra
      // separators still fits the account request.
      onVerified(code.toUpperCase().replace(/[- \t]/g, ""));
    } catch (failure) {
      const reason =
        failure instanceof ApiError
          ? CODE_ERRORS.find((item) => item === failure.code)
          : undefined;
      setError(reason ? t(`errors:codes.${reason}`) : apiErrorMessage(failure));
    } finally {
      setChecking(false);
    }
  };
  return {
    restoring,
    recovery,
    setupCode,
    error,
    checking,
    setError,
    verify,
    start: (restore: boolean) => {
      setRestoring(restore);
      setError(undefined);
    },
    change: (value: string) => {
      setSetupCode(value);
      setError(undefined);
    },
    reset: () => {
      setRecovery(undefined);
      setSetupCode("");
    },
  };
}

function DetailsFooter({
  last,
  showBack,
  submitting,
  submitLabel,
  timezone,
  zones,
  onTimezone,
  onBack,
}: {
  last: boolean;
  showBack: boolean;
  submitting: boolean;
  submitLabel: string;
  timezone: string;
  zones: readonly string[];
  onTimezone: (timezone: string) => void;
  onBack: () => void;
}) {
  const { t } = useTranslation("auth");
  return (
    <>
      {last && (
        <>
          <TimezoneField
            timezone={timezone}
            zones={zones}
            disabled={submitting}
            onChange={onTimezone}
          />
          <p className="text-sm text-muted-foreground">
            {t("setup.review.passwordNote")}
          </p>
        </>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        {showBack && (
          <Button
            type="button"
            variant="ghost"
            disabled={submitting}
            onClick={onBack}
          >
            {t("setup.previous")}
          </Button>
        )}
        <Button
          type="submit"
          className="ms-auto h-auto min-h-8 whitespace-normal max-sm:flex-1"
          disabled={submitting}
        >
          {submitLabel}
        </Button>
      </div>
    </>
  );
}

function useCreateOwner(managed: boolean, timezone: string) {
  const { setup } = useAuth();
  return async ({
    organizationName,
    ownerName,
    username,
    password,
    setupCode,
  }: SetupForm) => {
    const session = await setup({
      organizationName,
      ownerName,
      username,
      password,
      ...(managed ? { setupCode } : { timezone }),
    });
    if (session) {
      clearSetupDraft();
      beginOnboarding(session.user.id);
      if (managed) setPendingOrganizationTimezone(timezone);
      startFirstRunGuide(session.user.id);
    }
  };
}

function CodeStep({
  step,
  code,
  restoreAvailable,
  onStep,
}: {
  step: Step;
  code: ReturnType<typeof useSetupCodeCheck>;
  restoreAvailable: boolean;
  onStep: (step: Step) => void;
}) {
  if (code.recovery)
    return (
      <RecoveryWizard
        session={code.recovery}
        onExit={() => {
          code.reset();
          onStep("welcome");
        }}
      />
    );
  if (step === "welcome")
    return (
      <WelcomeStep
        restoreAvailable={restoreAvailable}
        onStart={(restore) => {
          code.start(restore);
          onStep("secure");
        }}
      />
    );
  return (
    <SecureStep
      restoring={code.restoring}
      setupCode={code.setupCode}
      codeError={code.error}
      checking={code.checking}
      onChange={code.change}
      onBack={() => onStep("welcome")}
      onSubmit={() => void code.verify()}
    />
  );
}

function DetailsForm({
  form,
  account,
  managed,
  editing,
  failure,
  submitLabel,
  timezone,
  zones,
  onTimezone,
  onCreate,
  onStep,
}: {
  form: UseFormReturn<SetupForm>;
  account: boolean;
  managed: boolean;
  editing?: keyof SetupForm;
  failure: ReactNode;
  submitLabel: string;
  timezone: string;
  zones: readonly string[];
  onTimezone: (timezone: string) => void;
  onCreate: () => void;
  onStep: (step: Step) => void;
}) {
  const { t } = useTranslation(["auth", "common"]);
  const {
    register,
    trigger,
    formState: { errors },
  } = form;
  const { isSubmitting } = useAuth();
  const fields = account ? ACCOUNT_FIELDS : ORGANIZATION_FIELDS;
  const last = managed && !account;
  const advance = async () => {
    if (
      await trigger(
        fields.map(([name]) => name),
        { shouldFocus: true },
      )
    )
      onStep(nextDetailsStep({ account, managed, editing: Boolean(editing) }));
  };
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (isSubmitting) return;
        if (last) onCreate();
        else void advance();
      }}
    >
      <DetailsHeader managed={managed} account={account} />
      {last && failure}
      <FieldGroup>
        {fields.map(([name, labelKey, type, autoComplete], index) => (
          <SetupField
            key={name}
            name={name}
            label={t(labelKey)}
            type={type}
            autoComplete={autoComplete}
            autoFocus={editing ? editing === name : index === 0}
            readOnly={isSubmitting}
            message={errors[name]?.message}
            registration={register(name)}
          />
        ))}
        <DetailsFooter
          last={last}
          showBack={!editing && (managed || account)}
          submitting={isSubmitting}
          submitLabel={
            last
              ? submitLabel
              : t(
                  editing || (account && !managed)
                    ? "setup.reviewAction"
                    : "common:actions.next",
                )
          }
          timezone={timezone}
          zones={zones}
          onTimezone={onTimezone}
          onBack={() => onStep(previousDetailsStep({ last, managed }))}
        />
      </FieldGroup>
    </form>
  );
}

/**
 * The account and organization answers. A Managed installation keeps a draft
 * without the password, so a reload does not lose them.
 */
function useSetupAnswers(managed: boolean) {
  const { t } = useTranslation("auth");
  const [draft] = useState<Partial<SetupAnswers>>(() =>
    managed ? readSetupDraft() : {},
  );
  const [detectedTimezone] = useState(browserTimezone);
  const [timezone, setTimezone] = useState(draft.timezone ?? detectedTimezone);
  const zones = useMemo(
    () => timezoneOptions(detectedTimezone, timezone),
    [detectedTimezone, timezone],
  );
  const schema = useMemo(
    () => makeSetupSchema(t, { setupCodeRequired: managed }),
    [t, managed],
  );
  const form = useForm<SetupForm>({
    resolver: zodResolver(schema),
    defaultValues: {
      organizationName: draft.organizationName ?? "",
      ownerName: draft.ownerName ?? "",
      username: draft.username ?? "",
      password: "",
      confirmPassword: "",
    },
  });
  const [organizationName, ownerName, username] = useWatch({
    control: form.control,
    name: ["organizationName", "ownerName", "username"],
  });
  useEffect(() => {
    if (managed)
      writeSetupDraft({ organizationName, ownerName, username, timezone });
  }, [managed, organizationName, ownerName, username, timezone]);
  return {
    form,
    timezone,
    setTimezone,
    zones,
    answers: { organizationName, ownerName, username },
  };
}

function SetupSteps({
  managed,
  restoreAvailable,
}: {
  managed: boolean;
  restoreAvailable: boolean;
}) {
  const { t } = useTranslation(["auth", "common", "errors"]);
  const { error, isSubmitting } = useAuth();
  const [step, setStep] = useState<Step>(managed ? "welcome" : "organization");
  const [editing, setEditing] = useState<keyof SetupForm>();
  const { form, timezone, setTimezone, zones, answers } =
    useSetupAnswers(managed);
  const createOwner = useCreateOwner(managed, timezone);
  const code = useSetupCodeCheck({
    onVerified: (value) => {
      form.setValue("setupCode", value);
      setStep("account");
    },
  });
  const { recovery } = code;
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (step === "review") reviewHeading.current?.focus();
  }, [step]);

  // The Server checks the code again when it creates the Owner. A refused
  // code returns to the code step once per failure.
  const failedCode =
    error instanceof ApiError
      ? CODE_ERRORS.find((item) => item === error.code)
      : undefined;
  const [shownFailure, setShownFailure] = useState<unknown>();
  if (managed && failedCode && error !== shownFailure) {
    setShownFailure(error);
    code.setError(t(`errors:codes.${failedCode}`));
    setStep("secure");
  }

  if (recovery || step === "welcome" || step === "secure")
    return (
      <CodeStep
        step={step}
        code={code}
        restoreAvailable={restoreAvailable}
        onStep={setStep}
      />
    );

  const create = form.handleSubmit(createOwner);

  const failure = error && !failedCode ? <SetupFailure error={error} /> : null;
  const submitLabel = isSubmitting
    ? t("setup.review.submitting")
    : t("setup.review.submit");

  if (step === "review")
    return (
      <ReviewStep
        headingRef={reviewHeading}
        failure={failure}
        answers={answers}
        timezone={timezone}
        zones={zones}
        submitting={isSubmitting}
        submitLabel={submitLabel}
        onTimezone={setTimezone}
        onEdit={(target) => {
          setEditing(target);
          setStep(target === "organizationName" ? "organization" : "account");
        }}
        onCreate={() => void create()}
      />
    );

  return (
    <DetailsForm
      key={step}
      form={form}
      account={step === "account"}
      managed={managed}
      editing={editing}
      failure={failure}
      submitLabel={submitLabel}
      timezone={timezone}
      zones={zones}
      onTimezone={setTimezone}
      onCreate={() => void create()}
      onStep={(next) => {
        setStep(next);
        setEditing(undefined);
      }}
    />
  );
}
