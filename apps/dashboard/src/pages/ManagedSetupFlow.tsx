import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Copy, KeyRound, ShieldCheck } from "lucide-react";
import { copyText } from "../lib/clipboard";
import { Button } from "../components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "../components/ui/field";
import { Input } from "../components/ui/input";

const RECOVERY_COMMAND = "sudo tilecast-admin setup-code"; // i18n-ignore: host command

export function WelcomeStep({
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

export function SecureStep({
  restoring,
  setupCode,
  codeError,
  checking,
  onChange,
  onBack,
  onSubmit,
}: {
  restoring: boolean;
  setupCode: string;
  codeError?: string;
  checking: boolean;
  onChange: (value: string) => void;
  onBack: () => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation(["auth", "common", "system"]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (codeError) input.current?.focus();
  }, [codeError, checking]);
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!checking) onSubmit();
      }}
    >
      <header className="mb-6 grid gap-1 text-center">
        <p className="text-xs font-medium text-muted-foreground">
          {restoring
            ? t("setup.restore.eyebrow")
            : t("setup.managed.stepOf", { current: 1, total: 3 })}
        </p>
        <h1 className="text-xl font-semibold tracking-tight">
          {t("setup.managed.secure.title")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t("setup.managed.secure.description")}
        </p>
      </header>
      <FieldGroup>
        <Field data-invalid={codeError ? true : undefined}>
          <FieldLabel htmlFor="setup-code">
            {t("setup.questions.setupCode.label")}
          </FieldLabel>
          <Input
            id="setup-code"
            ref={input}
            readOnly={checking}
            aria-describedby={codeError ? "code-hint code-error" : "code-hint"}
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            autoFocus
            placeholder="XXXX-XXXX-XXXX" // i18n-ignore: code format
            className="font-mono tracking-widest uppercase"
            aria-invalid={codeError ? true : undefined}
            value={setupCode}
            onChange={(event) => onChange(event.target.value)}
          />
          <FieldDescription id="code-hint">
            {t("setup.managed.secure.where")}
          </FieldDescription>
          <FieldError id="code-error">{codeError}</FieldError>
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
            <code className="min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere] rounded-md bg-background px-2 py-1.5 font-mono text-xs">
              {RECOVERY_COMMAND}
            </code>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("setup.managed.secure.copy")}
              onClick={() =>
                void copyText(RECOVERY_COMMAND, {
                  success: t("system:network.copied"),
                  failure: t("system:network.copyFailed"),
                })
              }
            >
              <Copy aria-hidden="true" />
            </Button>
          </div>
        </div>
        <div className="flex justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={checking}
            onClick={onBack}
          >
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
