import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowRight } from "lucide-react";
import { Button } from "../../components/ui/button";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleX,
  RefreshCw,
  Unplug,
} from "lucide-react";
import type { InstallationStatus } from "../../api/domains/installation";
import { installationQueries, isReconnecting } from "../../data/installation";
import { apiErrorMessage } from "../../i18n";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Skeleton } from "../../components/ui/skeleton";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";

export type Tone = "success" | "warning" | "danger" | "neutral" | "info";

const toneText: Record<Tone, string> = {
  success: "text-[var(--tc-status-success)]",
  warning: "text-[var(--tc-status-warning)]",
  danger: "text-[var(--tc-status-danger)]",
  neutral: "text-[var(--tc-status-neutral)]",
  info: "text-[var(--tc-status-info)]",
};

const toneIcon: Record<Tone, typeof CircleCheck> = {
  success: CircleCheck,
  warning: CircleAlert,
  danger: CircleX,
  neutral: CircleDashed,
  info: CircleDashed,
};

/** A status in text with a matching icon. Color is never the only cue. */
export function StatusText({
  tone,
  children,
  className,
}: {
  tone: Tone;
  children: ReactNode;
  className?: string;
}) {
  const Icon = toneIcon[tone];
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <Icon
        aria-hidden="true"
        className={cn("size-4 shrink-0", toneText[tone])}
      />
      <span>{children}</span>
    </span>
  );
}

/** A titled part of a System page. It has no border of its own. */
export function SystemSection({
  title,
  description,
  action,
  children,
  id,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section aria-labelledby={headingId} className="grid gap-3">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div className="grid gap-0.5">
          <h3 id={headingId} className="text-sm font-semibold">
            {title}
          </h3>
          {description ? (
            <p className="max-w-prose text-sm text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

export type Fact = { label: string; value: ReactNode; hint?: ReactNode };

/** Label and value pairs separated by hairlines. */
export function FactList({ facts }: { facts: Fact[] }) {
  return (
    <dl className="divide-y divide-border rounded-xl bg-muted/40 px-4">
      {facts.map((fact) => (
        <div
          key={fact.label}
          className="grid gap-1 py-3 sm:grid-cols-[minmax(8rem,11rem)_1fr] sm:gap-4"
        >
          <dt className="min-w-0 wrap-anywhere text-sm text-muted-foreground">
            {fact.label}
          </dt>
          <dd className="grid min-w-0 gap-0.5 text-sm">
            <span className="wrap-anywhere font-medium">{fact.value}</span>
            {fact.hint ? (
              <span className="text-xs text-muted-foreground">{fact.hint}</span>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function FactListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="grid gap-2 rounded-xl bg-muted/40 p-4">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-5 w-full" />
      ))}
    </div>
  );
}

/** The installation status, shared by every System page. */
export function useInstallationStatus() {
  return useQuery(installationQueries.status());
}

/**
 * Explains why the installation cannot show live information: the Server
 * is reconnecting, the Supervisor is away, or it speaks another protocol.
 * Returns nothing when everything is reachable.
 */
export function ConnectionNotice({
  status,
  error,
}: {
  status: InstallationStatus | undefined;
  error: unknown;
}) {
  const { t } = useTranslation("system");
  if (error && isReconnecting(error))
    return (
      <Alert role="status">
        <RefreshCw aria-hidden="true" className="motion-safe:animate-spin" />
        <AlertTitle>{t("connection.reconnecting.title")}</AlertTitle>
        <AlertDescription>
          {t("connection.reconnecting.description")}
        </AlertDescription>
      </Alert>
    );
  if (error)
    return (
      <Alert variant="destructive">
        <CircleX aria-hidden="true" />
        <AlertTitle>{t("connection.failed")}</AlertTitle>
        <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
      </Alert>
    );
  const connection = status?.connection;
  if (!connection || connection.state === "connected") return null;
  const key =
    connection.state === "incompatible"
      ? "incompatible"
      : connection.reason === "credential_rejected"
        ? "rejected"
        : "unavailable";
  return (
    <Alert role="status">
      <Unplug aria-hidden="true" />
      <AlertTitle>{t(`connection.${key}.title`)}</AlertTitle>
      <AlertDescription>{t(`connection.${key}.description`)}</AlertDescription>
    </Alert>
  );
}

/** A short pending state with the name of what is loading. */
export function Loading({ label }: { label: string }) {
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

/** Shown in place of an action that only an Owner may take. */
export function OwnerOnly({ children }: { children?: ReactNode }) {
  const { t } = useTranslation("system");
  return (
    <p className="text-sm text-muted-foreground">
      {children ?? t("common.ownerOnly")}
    </p>
  );
}

/** A command an administrator runs on the host, ready to copy. */
export function HostCommand({ command }: { command: string }) {
  return (
    <code className="block w-fit max-w-full overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs">
      {command}
    </code>
  );
}

/** A quiet link that moves to another System page. */
export function PageLink({
  to,
  children,
}: {
  to: string;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      nativeButton={false}
      render={<Link to={to} />}
    >
      {children}
      <ArrowRight aria-hidden="true" />
    </Button>
  );
}
