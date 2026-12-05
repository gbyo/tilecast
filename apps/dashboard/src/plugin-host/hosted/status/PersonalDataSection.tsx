import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PluginManifestV3 } from "@tilecast/plugin-sdk/manifest";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ConfirmDialog";
import { apiErrorMessage } from "@/i18n";
import { useStudioSession } from "../../session";
import { personalDataClient } from "./api";
import { privacyCapability } from "./model";
import { moderationQueuesKey } from "../moderation/api";
import { feedsKey } from "../feeds/api";
import { statusKey } from "./api";

/**
 * An Owner's export and erasure of one person's data, for a plugin that
 * declares a personal data subject. Other accounts do not see it. The
 * subject goes in the request body, never the URL.
 */
export function PersonalDataSection({
  pluginId,
  manifest,
}: {
  pluginId: string;
  manifest: PluginManifestV3;
}) {
  const { t } = useTranslation("plugins");
  const session = useStudioSession();
  const queryClient = useQueryClient();
  const inputId = useId();
  const [subject, setSubject] = useState("");
  const { confirm, dialog } = useConfirm();
  const client = personalDataClient(pluginId);
  const declared = manifest.personalData?.subject;
  const exporting = useMutation({
    mutationFn: (value: string) =>
      client.exportSubject(value, session.csrfToken),
    onSuccess: (data) => {
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: "application/json",
      });
      const link = Object.assign(window.document.createElement("a"), {
        href: URL.createObjectURL(blob),
        download: `${pluginId}-personal-data.json`,
      });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    },
  });
  const erasing = useMutation({
    mutationFn: (value: string) => client.erase(value, session.csrfToken),
    onSuccess: (erased) => {
      void queryClient.invalidateQueries({
        queryKey: moderationQueuesKey(pluginId),
      });
      void queryClient.invalidateQueries({ queryKey: feedsKey(pluginId) });
      void queryClient.invalidateQueries({
        queryKey: ["plugin-feed-records", pluginId],
      });
      void queryClient.invalidateQueries({ queryKey: statusKey(pluginId) });
      setSubject("");
      toast.add({
        title: t("hosted.status.personal.erasedToast", {
          count: erased.moderation + erased.feeds + erased.plugin,
        }),
        type: "success",
      });
    },
  });
  if (!declared || !session.can(privacyCapability)) return null;
  const value = subject.trim();
  const busy = exporting.isPending || erasing.isPending;
  const failed = exporting.error ?? erasing.error;
  const confirmErase = async () => {
    const ok = await confirm({
      title: t("hosted.status.personal.eraseTitle"),
      body: t("hosted.status.personal.eraseBody"),
      action: t("hosted.status.personal.erase"),
      destructive: true,
    });
    if (ok) erasing.mutate(value);
  };
  return (
    <section className="flex flex-col gap-2" aria-labelledby="personal-title">
      {dialog}
      <h2 id="personal-title" className="text-sm font-medium">
        {t("hosted.status.personal.title")}
      </h2>
      <p className="text-sm text-muted-foreground">
        {t("hosted.status.personal.description")}
      </p>
      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          if (value) exporting.mutate(value);
        }}
      >
        <Field className="sm:max-w-sm">
          <FieldLabel htmlFor={inputId}>{declared.label}</FieldLabel>
          <Input
            id={inputId}
            value={subject}
            maxLength={254}
            autoComplete="off"
            onChange={(event) => setSubject(event.target.value)}
          />
          <FieldDescription>
            {t("hosted.status.personal.subjectHint")}
          </FieldDescription>
        </Field>
        <div className="flex gap-2">
          <Button type="submit" variant="outline" disabled={busy || !value}>
            {t("hosted.status.personal.export")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={busy || !value}
            onClick={() => void confirmErase()}
          >
            {t("hosted.status.personal.erase")}
          </Button>
        </div>
      </form>
      {failed && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{apiErrorMessage(failed)}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}
