import { useTranslation } from "react-i18next";
import {
  presentationPath,
  useOpenNativeWorkflow,
} from "./openNativePresentation";

export function useOpenQuickPresent() {
  const { t } = useTranslation("alerts");
  const open = useOpenNativeWorkflow();
  return (targetType: "screen" | "group", id: string, fallback: () => void) =>
    open(
      {
        path: presentationPath("quick-present", targetType, id),
        title: t("quickPresent.title"),
        size: "full",
      },
      fallback,
    );
}
