import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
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

function SetupSteps({
  managed,
  restoreAvailable,
}: {
  managed: boolean;
  restoreAvailable: boolean;
}) {
  const { t } = useTranslation(["auth", "common", "errors"]);
  const { setup, error, isSubmitting } = useAuth();
  const [step, setStep] = useState<Step>(managed ? "welcome" : "organization");
  const [editing, setEditing] = useState<keyof SetupForm>();
  const [restoring, setRestoring] = useState(false);
  const [recovery, setRecovery] = useState<RecoverySession>();
  const [setupCode, setSetupCode] = useState("");
  const [codeError, setCodeError] = useState<string>();
  const [checking, setChecking] = useState(false);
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
  const {
    register,
    control,
    trigger,
    handleSubmit,
    setValue,
    formState: { errors },
  } = useForm<SetupForm>({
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
    control,
    name: ["organizationName", "ownerName", "username"],
  });
  useEffect(() => {
    if (managed)
      writeSetupDraft({ organizationName, ownerName, username, timezone });
  }, [managed, organizationName, ownerName, username, timezone]);

  const reviewHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (step === "review") reviewHeading.current?.focus();
  }, [step]);

  // The Server checks the code again when it creates the Owner.
  const failedCode =
    error instanceof ApiError
      ? CODE_ERRORS.find((code) => code === error.code)
      : undefined;
  useEffect(() => {
    if (managed && failedCode) {
      setCodeError(t(`errors:codes.${failedCode}`));
      setStep("secure");
    }
  }, [managed, failedCode, t]);

  const verifyCode = async () => {
    const code = setupCode.trim();
    if (!code) {
      setCodeError(t("validation.setupCode"));
      return;
    }
    setChecking(true);
    setCodeError(undefined);
    try {
      if (restoring) {
        setRecovery(await openRecoverySession(code));
        return;
      }
      await api.verifySetupCode(code);
      setValue("setupCode", code);
      setStep("account");
    } catch (failure) {
      const reason =
        failure instanceof ApiError
          ? CODE_ERRORS.find((item) => item === failure.code)
          : undefined;
      setCodeError(
        reason ? t(`errors:codes.${reason}`) : apiErrorMessage(failure),
      );
    } finally {
      setChecking(false);
    }
  };

  if (recovery)
    return (
      <RecoveryWizard
        session={recovery}
        onExit={() => {
          setRecovery(undefined);
          setSetupCode("");
          setStep("welcome");
        }}
      />
    );

  if (step === "welcome")
    return (
      <WelcomeStep
        restoreAvailable={restoreAvailable}
        onStart={(restore) => {
          setRestoring(restore);
          setCodeError(undefined);
          setStep("secure");
        }}
      />
    );

  if (step === "secure")
    return (
      <SecureStep
        restoring={restoring}
        setupCode={setupCode}
        codeError={codeError}
        checking={checking}
        onChange={(value) => {
          setSetupCode(value);
          setCodeError(undefined);
        }}
        onBack={() => setStep("welcome")}
        onSubmit={() => void verifyCode()}
      />
    );

  const create = handleSubmit(
    async ({ organizationName, ownerName, username, password, setupCode }) => {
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
    },
  );

  const failure =
    error && !failedCode ? (
      <Alert variant="destructive" className="mb-4">
        <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
      </Alert>
    ) : null;
  const submitLabel = isSubmitting
    ? t("setup.review.submitting")
    : t("setup.review.submit");

  if (step === "review") {
    const rows = [
      [
        "organizationName",
        t("setup.review.organizationLabel"),
        organizationName,
      ],
      ["ownerName", t("setup.review.ownerLabel"), ownerName],
      ["username", t("setup.review.usernameLabel"), username],
    ] as const;
    return (
      <div className="grid gap-5">
        <header className="grid gap-1 text-center">
          <p className="text-xs font-medium text-muted-foreground">
            {t("setup.review.eyebrow")}
          </p>
          <h1
            ref={reviewHeading}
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
          {rows.map(([target, label, value]) => (
            <li
              key={label}
              className="flex items-center justify-between gap-3 py-3"
            >
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="font-medium">{value.trim()}</p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                disabled={isSubmitting}
                aria-label={`${t("common:actions.edit")} ${label}`}
                onClick={() => {
                  setEditing(target);
                  setStep(
                    target === "organizationName" ? "organization" : "account",
                  );
                }}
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
            disabled={isSubmitting}
            onChange={(event) => setTimezone(event.target.value)}
          >
            {zones.map((zone) => (
              <NativeSelectOption key={zone} value={zone}>
                {timezoneLabel(zone)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <Button disabled={isSubmitting} onClick={() => void create()}>
            {submitLabel}
          </Button>
          <FieldDescription className="text-center">
            {t("setup.review.passwordNote")}
          </FieldDescription>
        </Field>
      </div>
    );
  }

  const account = step === "account";
  const fields = account ? ACCOUNT_FIELDS : ORGANIZATION_FIELDS;
  const last = managed && !account;
  const advance = async () => {
    if (
      await trigger(
        fields.map(([name]) => name),
        { shouldFocus: true },
      )
    ) {
      setStep(
        editing
          ? "review"
          : account
            ? managed
              ? "organization"
              : "review"
            : "account",
      );
      setEditing(undefined);
    }
  };

  return (
    <form
      key={step}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!isSubmitting) void (last ? create() : advance());
      }}
    >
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
        <h1 className="text-xl font-semibold tracking-tight">
          {account
            ? t("setup.managed.account.title")
            : managed
              ? t("setup.managed.organization.title")
              : t("setup.title")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {account
            ? t("setup.managed.account.description")
            : managed
              ? t("setup.managed.organization.description")
              : t("setup.subtitle")}
        </p>
      </header>
      {last && failure}
      <FieldGroup>
        {fields.map(([name, labelKey, type, autoComplete], index) => {
          const hint =
            name === "password"
              ? t("setup.questions.password.hint")
              : name === "organizationName"
                ? t("setup.questions.organizationName.description")
                : undefined;
          const id = `setup-${name}`;
          const message = errors[name]?.message;
          return (
            <Field key={name} data-invalid={message ? true : undefined}>
              <FieldLabel htmlFor={id}>{t(labelKey)}</FieldLabel>
              <Input
                id={id}
                type={type}
                autoComplete={autoComplete}
                autoFocus={editing ? editing === name : index === 0}
                readOnly={isSubmitting}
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
                {...register(name)}
              />
              {hint && (
                <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription>
              )}
              <FieldError id={`${id}-error`}>{message}</FieldError>
            </Field>
          );
        })}
        {last && (
          <>
            <Field>
              <FieldLabel htmlFor="setup-timezone">
                {t("setup.managed.organization.timezone")}
              </FieldLabel>
              <NativeSelect
                id="setup-timezone"
                aria-describedby="timezone-hint"
                className="min-w-0 max-w-full"
                disabled={isSubmitting}
                value={timezone}
                onChange={(event) => setTimezone(event.target.value)}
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
            <p className="text-sm text-muted-foreground">
              {t("setup.review.passwordNote")}
            </p>
          </>
        )}
        <div className="flex flex-wrap justify-between gap-2">
          {!editing && (managed || account) && (
            <Button
              type="button"
              variant="ghost"
              disabled={isSubmitting}
              onClick={() =>
                setStep(last ? "account" : managed ? "secure" : "organization")
              }
            >
              {t("setup.previous")}
            </Button>
          )}
          <Button
            type="submit"
            className="ms-auto h-auto min-h-8 whitespace-normal"
            disabled={isSubmitting}
          >
            {last
              ? submitLabel
              : editing || (account && !managed)
                ? t("setup.reviewAction")
                : t("common:actions.next")}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
