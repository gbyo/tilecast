import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { type PhoneSetupCode, sendPhoneSetup } from "./phoneSetup";

/** A separately confirmed delivery; actual enrollment still uses pairing approval. */
export function PhoneSetupDelivery({
  setup,
  onCancel,
  onSent,
}: {
  setup: PhoneSetupCode;
  onCancel: () => void;
  onSent: () => void;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const identity = useQuery({
    queryKey: ["systemIdentity"],
    queryFn: api.systemIdentity,
  });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<"expired" | "failed">();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const secure =
    window.isSecureContext && window.location.protocol === "https:";
  const send = async () => {
    if (active.current || !identity.data?.pairingEnabled || !secure) return;
    const controller = new AbortController();
    active.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    setSending(true);
    setError(undefined);
    try {
      const result = await sendPhoneSetup(
        setup,
        identity.data.installationId,
        controller.signal,
      );
      if (result === "accepted") onSent();
      else setError(result);
    } catch {
      setError("failed");
    } finally {
      window.clearTimeout(timeout);
      active.current = null;
      setSending(false);
    }
  };
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">{t("phoneSetup.title")}</h2>
      <p className="text-sm text-muted-foreground">{t("phoneSetup.body")}</p>
      <div className="rounded-md border p-3 break-all text-sm">
        <p className="font-medium">{identity.data?.organizationName}</p>
        {window.location.origin}
      </div>
      {(!secure ||
        identity.isError ||
        identity.data?.pairingEnabled === false ||
        error) && (
        <Alert variant="destructive">
          <AlertDescription>
            {!secure
              ? t("phoneSetup.httpsRequired")
              : error === "expired"
                ? t("phoneSetup.expired")
                : t("phoneSetup.failed")}
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" type="button" onClick={onCancel}>
          {t("common:actions.cancel")}
        </Button>
        <Button
          type="button"
          disabled={
            sending ||
            !secure ||
            !identity.data?.pairingEnabled ||
            error === "expired"
          }
          onClick={() => void send()}
        >
          {t("phoneSetup.send")}
        </Button>
      </div>
    </div>
  );
}
