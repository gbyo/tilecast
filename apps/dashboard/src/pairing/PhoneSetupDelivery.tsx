import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { type PhoneSetupCode, sendPhoneSetup } from "./phoneSetup";

export type PhoneSetupProgress = "sent" | "check";

/** A separately confirmed delivery; actual enrollment still uses pairing approval. */
export function PhoneSetupDelivery({
  setup,
  onContinue,
}: {
  setup: PhoneSetupCode;
  onContinue: (progress: PhoneSetupProgress) => void;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const identity = useQuery({
    queryKey: ["systemIdentity"],
    queryFn: api.systemIdentity,
  });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<"expired" | "failed">();
  const active = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, []);
  const secure =
    window.isSecureContext &&
    Boolean(window.crypto?.subtle) &&
    window.location.protocol === "https:";
  const send = async () => {
    if (active.current || !identity.data?.pairingEnabled || !secure) return;
    const controller = new AbortController();
    active.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    setSending(true);
    setError(undefined);
    let accepted = false;
    try {
      const result = await sendPhoneSetup(
        setup,
        identity.data.installationId,
        controller.signal,
      );
      if (active.current !== controller) return;
      if (result === "accepted") {
        accepted = true;
        onContinue("sent");
      } else setError(result);
    } catch {
      if (active.current === controller) setError("failed");
    } finally {
      window.clearTimeout(timeout);
      if (active.current === controller) {
        active.current = null;
        if (!accepted) setSending(false);
      }
    }
  };
  const problem = !secure
    ? t("phoneSetup.httpsRequired")
    : identity.isError
      ? t("phoneSetup.identityError")
      : identity.data?.pairingEnabled === false
        ? t("phoneSetup.pairingDisabled")
        : error === "expired"
          ? t("phoneSetup.expired")
          : error
            ? t("phoneSetup.failed")
            : undefined;
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {t("phoneSetup.connectStep")}
        </p>
        <h2
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold outline-none"
        >
          {t("phoneSetup.title")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("phoneSetup.body")}</p>
      </div>
      <div className="space-y-1 rounded-lg border p-3 text-sm">
        <p className="font-medium">
          {identity.data?.organizationName ?? t("phoneSetup.serverAddress")}
        </p>
        <p className="break-all text-muted-foreground">
          {window.location.origin}
        </p>
      </div>
      {identity.isPending && secure && (
        <div
          className="flex items-center gap-2 text-sm text-muted-foreground"
          role="status"
        >
          <Spinner aria-hidden="true" role="presentation" />
          {t("phoneSetup.checking")}
        </div>
      )}
      {problem && (
        <Alert variant="destructive">
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        <Button
          variant="outline"
          type="button"
          disabled={sending}
          onClick={() => onContinue("check")}
        >
          {t("phoneSetup.useCode")}
        </Button>
        {identity.isError && secure ? (
          <Button
            type="button"
            disabled={identity.isFetching}
            onClick={() => void identity.refetch()}
          >
            {t("common:actions.retry")}
          </Button>
        ) : (
          error !== "expired" && (
            <Button
              type="button"
              disabled={sending || !secure || !identity.data?.pairingEnabled}
              onClick={() => void send()}
            >
              {sending && <Spinner aria-hidden="true" role="presentation" />}
              {t(
                sending
                  ? "phoneSetup.sending"
                  : error === "failed"
                    ? "phoneSetup.retry"
                    : "phoneSetup.send",
              )}
            </Button>
          )
        )}
      </div>
    </div>
  );
}
