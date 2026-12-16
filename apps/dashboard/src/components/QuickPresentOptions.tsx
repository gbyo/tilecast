import { screenKeys } from "../data/screens";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { Checkbox } from "./ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import { toast } from "./ui/toast";

type QuickPresentDuration = 0 | 5 | 15 | 30 | 60;

export type QuickPresentRequest = {
  targetType: "screen" | "group";
  targetId: string;
  contentType: "playlist" | "layout" | "asset";
  contentId: string;
};

/** How long a session lasts, whether it wakes the display, and starting it. */
export function useQuickPresent({
  csrfToken,
  onStarted,
}: {
  csrfToken: string;
  onStarted: () => void;
}) {
  const { t } = useTranslation("alerts");
  const queryClient = useQueryClient();
  const [durationMinutes, setDurationMinutes] =
    useState<QuickPresentDuration>(15);
  const [wakeDisplay, setWakeDisplay] = useState(false);
  const present = useMutation({
    mutationFn: (request: QuickPresentRequest) =>
      api.createPresentationOverride(
        { ...request, durationMinutes, afterAction: "resume", wakeDisplay },
        csrfToken,
      ),
    onSuccess: async () => {
      toast.add({ title: t("quickPresent.started"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: ["presentation-overrides"],
      });
      if (__PUBLIC_DEMO__)
        await queryClient.invalidateQueries({ queryKey: screenKeys.all });
      onStarted();
    },
  });
  return {
    present,
    options: {
      durationMinutes,
      setDurationMinutes,
      wakeDisplay,
      setWakeDisplay,
    },
  };
}

export function QuickPresentOptions({
  options: { durationMinutes, setDurationMinutes, wakeDisplay, setWakeDisplay },
}: {
  options: ReturnType<typeof useQuickPresent>["options"];
}) {
  const { t } = useTranslation("alerts");
  const durations = [
    { value: "5", label: t("quickPresent.durations.fiveMinutes") },
    { value: "15", label: t("quickPresent.durations.fifteenMinutes") },
    { value: "30", label: t("quickPresent.durations.thirtyMinutes") },
    { value: "60", label: t("quickPresent.durations.oneHour") },
    { value: "0", label: t("quickPresent.durations.untilStopped") },
  ];
  return (
    <>
      <div className="grid gap-2 text-sm font-medium">
        <span>{t("quickPresent.durationLabel")}</span>
        <Select
          items={durations}
          value={String(durationMinutes)}
          onValueChange={(value) => {
            if (value)
              setDurationMinutes(Number(value) as QuickPresentDuration);
          }}
        >
          <SelectTrigger
            className="w-full"
            aria-label={t("quickPresent.durationLabel")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {durations.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {!__PUBLIC_DEMO__ && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={wakeDisplay}
            onCheckedChange={(checked) => setWakeDisplay(checked === true)}
          />
          {t("quickPresent.wakeDisplay")}
        </label>
      )}
    </>
  );
}
