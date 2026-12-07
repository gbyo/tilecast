import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ExternalLink } from "lucide-react";
import { api } from "../../api/client";
import { configureGitHubReleases } from "../../api/domains/system";
import type { GitHubAuthStatus, GitHubDeviceStart } from "../../api/types";
import { useAuth } from "../../auth/AuthProvider";
import { apiErrorMessage } from "../../i18n";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button, buttonVariants } from "../../components/ui/button";
import {
  WorkflowDialog,
  WorkflowContent,
  WorkflowDescription,
  WorkflowFooter,
  WorkflowHeader,
  WorkflowTitle,
} from "@/native-presentation/WorkflowDialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "../../components/ui/field";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group";
import { Input } from "../../components/ui/input";
import { Spinner } from "../../components/ui/spinner";
import { toast } from "../../components/ui/toast";

// OAuth device flow uses a public client identifier, not a client secret.
const officialClientId = "Ov23liZiqb6Mw5SZQZzz";
type ReleaseSourceMode = "default" | "authenticated" | "advanced";

export function ReleaseSourceDialog({
  embedded = false,
  github,
  onClose,
}: {
  embedded?: boolean;
  github: GitHubAuthStatus;
  onClose: () => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const auth = useAuth();
  const client = useQueryClient();
  const csrf = auth.status?.csrfToken ?? "";
  const [clientId, setClientId] = useState("");
  const [mode, setMode] = useState<ReleaseSourceMode>("default");
  const [flow, setFlow] = useState<
    GitHubDeviceStart & { retryAfterSeconds: number }
  >();
  const [error, setError] = useState("");
  const start = useMutation({
    mutationFn: async () => {
      if (mode === "authenticated") {
        await configureGitHubReleases(officialClientId, csrf);
      } else if (mode === "advanced" && clientId.trim()) {
        await configureGitHubReleases(clientId.trim(), csrf);
      }
      return api.startGitHubDeviceAuthorization(csrf);
    },
    onSuccess: (result) => {
      setFlow({ ...result, retryAfterSeconds: result.pollIntervalSeconds });
      void client.invalidateQueries({ queryKey: ["player-releases"] });
    },
    onError: (error) => {
      const message = apiErrorMessage(error);
      setError(message);
      toast.add({ title: message, type: "error" });
    },
  });
  const disconnect = useMutation({
    mutationFn: () => api.disconnectGitHub(csrf),
    onSuccess: () => {
      toast.add({
        title: t("updates.panel.githubDisconnected"),
        type: "success",
      });
      void client.invalidateQueries({ queryKey: ["player-releases"] });
      onClose();
    },
    onError: (error) => setError(apiErrorMessage(error)),
  });
  useEffect(() => {
    if (!flow) return;
    let disposed = false;
    const timer = window.setTimeout(() => {
      void api
        .pollGitHubDeviceAuthorization(flow.flowId, csrf)
        .then((result) => {
          if (disposed) return;
          if (result.status === "connected") {
            toast.add({
              title: t("updates.panel.githubConnected", {
                login: result.login ?? t("updates.panel.defaultLogin"),
              }),
              type: "success",
            });
            void client.invalidateQueries({ queryKey: ["player-releases"] });
            onClose();
          } else if (
            result.status === "denied" ||
            result.status === "expired"
          ) {
            setFlow(undefined);
            const message =
              result.status === "denied"
                ? t("updates.panel.githubDeclined")
                : t("updates.panel.githubExpired");
            setError(message);
            toast.add({ title: message, type: "error" });
          } else
            setFlow((current) =>
              current
                ? {
                    ...current,
                    retryAfterSeconds:
                      result.retryAfterSeconds ?? current.pollIntervalSeconds,
                  }
                : current,
            );
        })
        .catch((error) => {
          if (!disposed) {
            setFlow(undefined);
            setError(apiErrorMessage(error));
            toast.add({ title: apiErrorMessage(error), type: "error" });
          }
        });
    }, flow.retryAfterSeconds * 1000);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [flow, csrf, client, t, onClose]);
  return (
    <WorkflowDialog
      embedded={embedded}
      title={
        flow
          ? t("updates.setup.authTitle")
          : t("updates.console.configureSource")
      }
      busy={start.isPending || disconnect.isPending}
      open
      onOpenChange={(open) => {
        if (!open && !start.isPending && !disconnect.isPending) onClose();
      }}
    >
      <WorkflowContent className="max-h-[90dvh] overflow-y-auto">
        <WorkflowHeader>
          <WorkflowTitle>
            {flow
              ? t("updates.setup.authTitle")
              : t("updates.console.configureSource")}
          </WorkflowTitle>
          <WorkflowDescription>
            {flow
              ? t("updates.setup.authBody")
              : t("updates.console.sourceHint")}
          </WorkflowDescription>
        </WorkflowHeader>
        <ReleaseSourceBody
          github={github}
          mode={mode}
          clientId={clientId}
          flow={flow}
          busy={start.isPending}
          onModeChange={setMode}
          onClientIdChange={setClientId}
        />
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <ReleaseSourceFooter
          github={github}
          mode={mode}
          clientId={clientId}
          flow={flow}
          startPending={start.isPending}
          disconnectPending={disconnect.isPending}
          onCancel={onClose}
          onStart={() => {
            setError("");
            start.mutate();
          }}
          onDisconnect={() => disconnect.mutate()}
        />
      </WorkflowContent>
    </WorkflowDialog>
  );
}

function ReleaseSourceBody({
  github,
  mode,
  clientId,
  flow,
  busy,
  onModeChange,
  onClientIdChange,
}: {
  github: GitHubAuthStatus;
  mode: ReleaseSourceMode;
  clientId: string;
  flow?: GitHubDeviceStart & { retryAfterSeconds: number };
  busy: boolean;
  onModeChange: (mode: ReleaseSourceMode) => void;
  onClientIdChange: (value: string) => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  if (flow) {
    return (
      <div className="grid gap-3">
        <Field>
          <FieldLabel>{t("updates.panel.oneTimeCode")}</FieldLabel>
          <strong className="select-all font-mono text-xl tracking-widest">
            {flow.userCode}
          </strong>
        </Field>
        <a
          href={flow.verificationUri}
          target="_blank"
          rel="noreferrer"
          className={buttonVariants({ variant: "default" })}
        >
          <ExternalLink aria-hidden="true" />
          {t("updates.panel.openGitHub")}
        </a>
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Spinner />
          {t("updates.panel.waitingAuth")}
        </p>
      </div>
    );
  }
  if (github.connected) {
    return (
      <p className="text-sm">
        {github.login
          ? t("updates.panel.authorizedAs", { login: github.login })
          : t("updates.panel.authorizedToken")}
      </p>
    );
  }
  return (
    <div className="grid gap-4">
      <FieldSet>
        <FieldLegend variant="label">
          {t("updates.console.configureSource")}
        </FieldLegend>
        <RadioGroup
          value={mode}
          disabled={busy}
          onValueChange={(value) => {
            if (
              value === "default" ||
              value === "authenticated" ||
              value === "advanced"
            ) {
              onModeChange(value);
            }
          }}
          aria-label={t("updates.console.configureSource")}
        >
          {(
            [
              [
                "default",
                "updates.sourceMode.default",
                "updates.sourceMode.defaultDescription",
              ],
              [
                "authenticated",
                "updates.sourceMode.authenticated",
                "updates.sourceMode.authenticatedDescription",
              ],
              [
                "advanced",
                "updates.sourceMode.advanced",
                "updates.sourceMode.advancedDescription",
              ],
            ] as const
          ).map(([option, label, description]) => (
            <Field key={option} orientation="horizontal">
              <RadioGroupItem
                id={`release-source-${option}`}
                value={option}
                aria-labelledby={`release-source-${option}-label`}
                aria-describedby={`release-source-${option}-description`}
              />
              <FieldContent>
                <FieldLabel
                  id={`release-source-${option}-label`}
                  htmlFor={`release-source-${option}`}
                >
                  {t(label)}
                </FieldLabel>
                <FieldDescription
                  id={`release-source-${option}-description`}
                >
                  {t(description)}
                </FieldDescription>
              </FieldContent>
            </Field>
          ))}
        </RadioGroup>
      </FieldSet>
      {mode === "advanced" && (
        <Field>
          <FieldLabel htmlFor="github-client-id">
            {t("updates.setup.clientIdLabel")}
          </FieldLabel>
          <FieldDescription>{t("updates.setup.intro")}</FieldDescription>
          <a
            className="text-sm underline"
            href="https://github.com/settings/developers"
            target="_blank"
            rel="noreferrer"
          >
            {t("updates.setup.openApps")}
          </a>
          <Input
            id="github-client-id"
            value={clientId}
            disabled={busy}
            onChange={(event) => onClientIdChange(event.target.value)}
            autoComplete="off"
          />
          <FieldDescription>
            {t("updates.console.deviceFlowHint")}
          </FieldDescription>
          {github.available && (
            <FieldDescription>
              {t("updates.sourceMode.existingClient")}
            </FieldDescription>
          )}
        </Field>
      )}
    </div>
  );
}

function ReleaseSourceFooter({
  github,
  mode,
  clientId,
  flow,
  startPending,
  disconnectPending,
  onCancel,
  onStart,
  onDisconnect,
}: {
  github: GitHubAuthStatus;
  mode: ReleaseSourceMode;
  clientId: string;
  flow?: GitHubDeviceStart & { retryAfterSeconds: number };
  startPending: boolean;
  disconnectPending: boolean;
  onCancel: () => void;
  onStart: () => void;
  onDisconnect: () => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const clientIdReady =
    mode === "authenticated" ||
    (mode === "advanced" &&
      (clientId.trim()
        ? /^[A-Za-z0-9._-]{8,128}$/.test(clientId.trim())
        : github.available));
  return (
    <WorkflowFooter>
      <Button
        variant="ghost"
        disabled={startPending || disconnectPending}
        onClick={onCancel}
      >
        {mode === "default" && !flow && !github.connected
          ? t("common:actions.close")
          : t("common:actions.cancel")}
      </Button>
      {!flow && github.canDisconnect && (
        <Button
          variant="outline"
          disabled={disconnectPending}
          onClick={onDisconnect}
        >
          {disconnectPending && <Spinner />}
          {t("updates.panel.disconnect")}
        </Button>
      )}
      {!flow &&
        !github.canDisconnect &&
        !github.connected &&
        mode !== "default" && (
          <Button disabled={startPending || !clientIdReady} onClick={onStart}>
            {startPending && <Spinner />}
            {t("updates.panel.connect")}
          </Button>
        )}
    </WorkflowFooter>
  );
}
