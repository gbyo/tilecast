import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PluginManifestV3 } from "@tilecast/plugin-sdk/manifest";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ConfirmDialog";
import { apiErrorMessage } from "@/i18n";
import { useStudioSession } from "../../session";
import { webhooksClient, webhooksKey, type PluginWebhookState } from "./api";
import { publicCapability } from "./model";

/**
 * A public webhook takes anonymous submissions into a moderation queue. It
 * stays off until an Owner enables it; other accounts see only its state.
 */
export function PublicWebhookControl({
  pluginId,
  manifest,
  webhook,
}: {
  pluginId: string;
  manifest: PluginManifestV3;
  webhook: PluginWebhookState;
}) {
  const { t } = useTranslation("plugins");
  const session = useStudioSession();
  const queryClient = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const enabled = Boolean(webhook.publicEnabledAt);
  const queue =
    manifest.moderation?.find((item) => item.id === webhook.queue)?.title ??
    webhook.queue ??
    "";
  const change = useMutation({
    mutationFn: (value: boolean) =>
      webhooksClient(pluginId).setPublic(webhook.id, value, session.csrfToken),
    onSuccess: (_, value) => {
      void queryClient.invalidateQueries({ queryKey: webhooksKey(pluginId) });
      toast.add({
        title: value
          ? t("hosted.webhooks.public.enabledToast")
          : t("hosted.webhooks.public.disabledToast"),
        type: "success",
      });
    },
  });
  const canChange = session.can(publicCapability);
  const enable = async () => {
    const ok = await confirm({
      title: t("hosted.webhooks.public.enableTitle"),
      body: t("hosted.webhooks.public.enableBody", { queue }),
      action: t("hosted.webhooks.public.enable"),
    });
    if (ok) change.mutate(true);
  };
  return (
    <div className="flex flex-col gap-2">
      {dialog}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant={enabled ? "secondary" : "outline"}>
          {enabled
            ? t("hosted.webhooks.public.on")
            : t("hosted.webhooks.public.off")}
        </Badge>
        <span>
          {enabled
            ? t("hosted.webhooks.public.enabled", { queue })
            : t("hosted.webhooks.public.disabled")}
        </span>
      </div>
      {canChange ? (
        <div>
          {enabled ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={change.isPending}
              onClick={() => change.mutate(false)}
            >
              {t("hosted.webhooks.public.disable")}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={change.isPending}
              onClick={() => void enable()}
            >
              {t("hosted.webhooks.public.enable")}
            </Button>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("hosted.webhooks.public.ownerOnly")}
        </p>
      )}
      {change.error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{apiErrorMessage(change.error)}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
