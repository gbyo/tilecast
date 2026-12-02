import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Copy, KeyRound, ShieldCheck } from "lucide-react";
import { api } from "../api/client";
import { ApiError } from "../api/errors";
import { useAuth } from "../auth/AuthProvider";
import {
  openRecoverySession,
  type RecoverySession,
} from "../api/domains/recovery";
import { RecoveryWizard } from "./RecoveryWizard";
import { makeSetupSchema } from "../auth/schemas";
import { apiErrorMessage } from "../i18n";
import { writeTextToClipboard } from "../lib/clipboard";
import { timezoneLabel, timezoneOptions } from "../settings/settingValues";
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
import { setPendingOrganizationTimezone } from "./onboardingHandoff";

const STEPS = ["welcome", "secure", "account", "organization"] as const;
type Step = (typeof STEPS)[number];

type Answers = {
  ownerName: string;
  username: string;
  password: string;
  confirmPassword: string;
  organizationName: string;
  timezone: string;
};

// Progress that may survive a reload of this tab. The setup code and the
// password are never stored: they live only in memory.
const DRAFT_KEY = "tilecast.setup.draft";
type Draft = Pick<
  Answers,
  "ownerName" | "username" | "organizationName" | "timezone"
>;

function readDraft(): Partial<Draft> {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const draft: Partial<Draft> = {};
    for (const key of [
      "ownerName",
      "username",
      "organizationName",
      "timezone",
    ] as const) {
      const value = (parsed as Record<string, unknown>)[key];
      if (typeof value === "string" && value.length <= 254) draft[key] = value;
    }
    return draft;
  } catch {
    return {};
  }
}

function writeDraft(answers: Answers) {
  try {
    const draft: Draft = {
      ownerName: answers.ownerName,
      username: answers.username,
      organizationName: answers.organizationName,
      timezone: answers.timezone,
    };
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Without storage the flow still works; only a reload loses answers.
  }
}

/** Forgets the setup answers once the Owner exists. */
export function clearSetupDraft() {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Nothing to clear.
  }
}

function browserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

const SETUP_CODE_ERRORS = [
  "setup_code_required",
  "setup_code_invalid",
  "setup_code_expired",
  "setup_code_locked",
] as const;

const RECOVERY_COMMAND = "sudo tilecast-admin setup-code"; // i18n-ignore: host command

/**
 * First-run setup of a Tilecast Managed installation: welcome, the setup
 * code the installer printed on the host, the Owner account, and the
 * organization. It uses the same setup request, password policy, and
 * setup-code checks as every installation; Tilecast Container keeps the
 * original questionnaire.
 */
export function ManagedSetupFlow() {
  const { t } = useTranslation(["auth", "common", "errors"]);
  const { setup, error, isSubmitting, status } = useAuth();
  // Setup code failures are explained from the catalog, in the reader's
  // language, rather than with the Server's message.
  const codeMessage = useCallback(
    (failure: unknown) => {
      const code =
        failure instanceof ApiError
          ? SETUP_CODE_ERRORS.find((candidate) => candidate === failure.code)
          : undefined;
      return code ? t(`errors:codes.${code}`) : apiErrorMessage(failure);
    },
    [t],
  );
  const [step, setStep] = useState<Step>("welcome");
  // Restoring an existing installation uses the same setup code step and
  // then hands over to the restore wizard. The session lives in memory.
  const restoring = useRef(false);
  const [recovery, setRecovery] = useState<RecoverySession>();
  const [setupCode, setSetupCode] = useState("");
  const [codeError, setCodeError] = useState<string>();
  const [checkingCode, setCheckingCode] = useState(false);
  const [answers, setAnswers] = useState<Answers>(() => {
    const draft = readDraft();
    return {
      ownerName: draft.ownerName ?? "",
      username: draft.username ?? "",
      password: "",
      confirmPassword: "",
      organizationName: draft.organizationName ?? "",
      timezone: draft.timezone ?? browserTimezone(),
    };
  });
  const [errors, setErrors] = useState<Partial<Record<keyof Answers, string>>>(
    {},
  );
  const schema = useMemo(
    () => makeSetupSchema(t, { setupCodeRequired: true }),
    [t],
  );
  const zones = useMemo(
    () => timezoneOptions(answers.timezone),
    [answers.timezone],
  );
  const index = STEPS.indexOf(step);

  useEffect(() => writeDraft(answers), [answers]);

  // A setup request that the code no longer passes returns to the code step.
  useEffect(() => {
    if (error instanceof ApiError && error.code.startsWith("setup_code_")) {
      setCodeError(codeMessage(error));
      setStep("secure");
    }
  }, [error, codeMessage]);

  const update = (key: keyof Answers, value: string) => {
    setAnswers((previous) => ({ ...previous, [key]: value }));
    setErrors((previous) => ({ ...previous, [key]: undefined }));
  };

  const problemsFor = (fields: (keyof Answers)[]) => {
    const parsed = schema.safeParse({
      ...answers,
      setupCode: setupCode || "-",
    });
    const found: Partial<Record<keyof Answers, string>> = {};
    if (!parsed.success)
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as keyof Answers;
        if (fields.includes(key) && !found[key]) found[key] = issue.message;
      }
    return found;
  };

  const verifyCode = async () => {
    if (!setupCode.trim()) {
      setCodeError(t("validation.setupCode"));
      return;
    }
    setCheckingCode(true);
    setCodeError(undefined);
    try {
      if (restoring.current) {
        setRecovery(await openRecoverySession(setupCode.trim()));
        return;
      }
      await api.verifySetupCode(setupCode.trim());
      setStep("account");
    } catch (failure) {
      setCodeError(codeMessage(failure));
    } finally {
      setCheckingCode(false);
    }
  };

  const nextFromAccount = () => {
    const found = problemsFor([
      "ownerName",
      "username",
      "password",
      "confirmPassword",
    ]);
    setErrors(found);
    if (Object.keys(found).length === 0) setStep("organization");
  };

  const create = () => {
    const found = problemsFor(["organizationName"]);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setPendingOrganizationTimezone(answers.timezone);
    void setup({
      organizationName: answers.organizationName.trim(),
      ownerName: answers.ownerName.trim(),
      username: answers.username.trim(),
      password: answers.password,
      setupCode: setupCode.trim(),
    });
  };

  const header = (titleKey: "secure" | "account" | "organization") => (
    <header className="mb-6 grid gap-1 text-center">
      <p className="text-xs font-medium text-muted-foreground">
        {t("setup.managed.stepOf", { current: index, total: STEPS.length - 1 })}
      </p>
      <h1 className="text-xl font-semibold tracking-tight">
        {t(`setup.managed.${titleKey}.title`)}
      </h1>
      <p className="text-sm text-muted-foreground">
        {t(`setup.managed.${titleKey}.description`)}
      </p>
    </header>
  );

  if (recovery)
    return (
      <RecoveryWizard
        session={recovery}
        onExit={() => {
          setRecovery(undefined);
          restoring.current = false;
          setSetupCode("");
          setStep("welcome");
        }}
      />
    );

  if (step === "welcome")
    return (
      <WelcomeStep
        restoreAvailable={Boolean(status?.restoreAvailable)}
        onStart={(restore) => {
          restoring.current = restore;
          setStep("secure");
        }}
      />
    );

  if (step === "secure")
    return (
      <SetupCodeStep
        header={header("secure")}
        value={setupCode}
        error={codeError}
        checking={checkingCode}
        onChange={(value) => {
          setSetupCode(value);
          setCodeError(undefined);
        }}
        onSubmit={() => void verifyCode()}
        onBack={() => setStep("welcome")}
      />
    );

  if (step === "account")
    return (
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          nextFromAccount();
        }}
      >
        {header("account")}
        <FieldGroup>
          {(
            [
              ["ownerName", "setup.questions.ownerName.label", "text", "name"],
              ["username", "fields.username", "text", "username"],
              ["password", "fields.password", "password", "new-password"],
              [
                "confirmPassword",
                "setup.questions.confirmPassword.label",
                "password",
                "new-password",
              ],
            ] as const
          ).map(([name, labelKey, type, autoComplete], position) => (
            <Field key={name} data-invalid={errors[name] ? true : undefined}>
              <FieldLabel htmlFor={`setup-${name}`}>{t(labelKey)}</FieldLabel>
              <Input
                id={`setup-${name}`}
                type={type}
                autoComplete={autoComplete}
                autoFocus={position === 0}
                aria-invalid={errors[name] ? true : undefined}
                value={answers[name]}
                onChange={(event) => update(name, event.target.value)}
              />
              {name === "password" ? (
                <FieldDescription>
                  {t("setup.questions.password.hint")}
                </FieldDescription>
              ) : null}
              <FieldError>{errors[name]}</FieldError>
            </Field>
          ))}
          <div className="flex justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setStep("secure")}
            >
              {t("setup.previous")}
            </Button>
            <Button type="submit">{t("common:actions.next")}</Button>
          </div>
        </FieldGroup>
      </form>
    );

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        create();
      }}
    >
      {header("organization")}
      {error &&
      !(error instanceof ApiError && error.code.startsWith("setup_code_")) ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
        </Alert>
      ) : null}
      <FieldGroup>
        <Field data-invalid={errors.organizationName ? true : undefined}>
          <FieldLabel htmlFor="setup-organization">
            {t("setup.questions.organizationName.label")}
          </FieldLabel>
          <Input
            id="setup-organization"
            autoComplete="organization"
            autoFocus
            aria-invalid={errors.organizationName ? true : undefined}
            value={answers.organizationName}
            onChange={(event) => update("organizationName", event.target.value)}
          />
          <FieldDescription>
            {t("setup.questions.organizationName.description")}
          </FieldDescription>
          <FieldError>{errors.organizationName}</FieldError>
        </Field>
        <Field>
          <FieldLabel htmlFor="setup-timezone">
            {t("setup.managed.organization.timezone")}
          </FieldLabel>
          <NativeSelect
            id="setup-timezone"
            value={answers.timezone}
            onChange={(event) => update("timezone", event.target.value)}
          >
            {zones.map((zone) => (
              <NativeSelectOption key={zone} value={zone}>
                {timezoneLabel(zone)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <FieldDescription>
            {t("setup.managed.organization.timezoneHint")}
          </FieldDescription>
        </Field>
        <p className="text-sm text-muted-foreground">
          {t("setup.review.passwordNote")}
        </p>
        <div className="flex justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={isSubmitting}
            onClick={() => setStep("account")}
          >
            {t("setup.previous")}
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting
              ? t("setup.review.submitting")
              : t("setup.review.submit")}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}

function WelcomeStep({
  restoreAvailable,
  onStart,
}: {
  restoreAvailable: boolean;
  /** Starts setup, or a restore of an existing installation. */
  onStart: (restore: boolean) => void;
}) {
  const { t } = useTranslation("auth");
  return (
    <div className="grid gap-6 py-2 text-center">
      <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-muted">
        <ShieldCheck aria-hidden="true" className="size-6" />
      </div>
      <div className="grid gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          {t("setup.managed.welcome.title")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t("setup.managed.welcome.description")}
        </p>
      </div>
      <Button size="lg" onClick={() => onStart(false)} autoFocus>
        {t("setup.managed.welcome.start")}
      </Button>
      {restoreAvailable ? (
        <div className="grid gap-2">
          <Button variant="outline" onClick={() => onStart(true)}>
            {t("setup.restore.offer")}
          </Button>
          <p className="text-xs text-muted-foreground">
            {t("setup.restore.offerHint")}
          </p>
        </div>
      ) : null}
    </div>
  );
}

function SetupCodeStep({
  header,
  value,
  error,
  checking,
  onChange,
  onSubmit,
  onBack,
}: {
  header: ReactNode;
  value: string;
  error?: string;
  checking: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onBack: () => void;
}) {
  const { t } = useTranslation(["auth", "common"]);
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {header}
      <FieldGroup>
        <Field data-invalid={error ? true : undefined}>
          <FieldLabel htmlFor="setup-code">
            {t("setup.questions.setupCode.label")}
          </FieldLabel>
          <Input
            id="setup-code"
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            autoFocus
            placeholder="XXXX-XXXX-XXXX" // i18n-ignore: code format
            className="font-mono tracking-widest uppercase"
            aria-invalid={error ? true : undefined}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
          <FieldDescription>{t("setup.managed.secure.where")}</FieldDescription>
          <FieldError>{error}</FieldError>
        </Field>
        <div className="grid gap-2 rounded-lg bg-muted/60 p-3 text-sm">
          <p className="flex items-center gap-2 font-medium">
            <KeyRound aria-hidden="true" className="size-4" />
            {t("setup.managed.secure.lostTitle")}
          </p>
          <p className="text-muted-foreground">
            {t("setup.managed.secure.lostDescription")}
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 overflow-x-auto rounded-md bg-background px-2 py-1.5 font-mono text-xs">
              {RECOVERY_COMMAND}
            </code>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("setup.managed.secure.copy")}
              onClick={() => void writeTextToClipboard(RECOVERY_COMMAND)}
            >
              <Copy aria-hidden="true" />
            </Button>
          </div>
        </div>
        <div className="flex justify-between gap-2">
          <Button type="button" variant="ghost" onClick={onBack}>
            {t("setup.previous")}
          </Button>
          <Button type="submit" disabled={checking}>
            {checking
              ? t("setup.managed.secure.checking")
              : t("common:actions.next")}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
