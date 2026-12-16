import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "../ui/alert";
import {
  useNativePresentation,
  usePresentationChrome,
} from "../../native-presentation/presentationContext";
import { TouchActionList } from "./ActionMenu";
import { actionMenuInput, type ActionMenuInput } from "./actionMenuInput";

/**
 * An action menu in a native sheet. It returns the chosen command to the
 * main page, which runs it; the sheet itself changes nothing.
 */
export function ActionMenuPresentation() {
  const presentation = useNativePresentation();
  const parsed = actionMenuInput.safeParse(presentation?.input ?? null);
  // Input is untrusted: the route also opens without one, from a link.
  if (presentation?.resultType !== "action-selection" || !parsed.success) {
    return <Unavailable />;
  }
  return <Menu input={parsed.data} />;
}

function Unavailable() {
  const { t } = useTranslation("common");
  usePresentationChrome({
    header: { title: t("actionMenu.title"), navigation: "cancel" },
    size: "compact",
  });
  return (
    <div className="p-4">
      <Alert variant="destructive">
        <AlertDescription>{t("actionMenu.unavailable")}</AlertDescription>
      </Alert>
    </div>
  );
}

function Menu({ input }: { input: ActionMenuInput }) {
  const { t } = useTranslation("common");
  const presentation = useNativePresentation();
  const [completing, setCompleting] = useState(false);
  const [failed, setFailed] = useState(false);
  usePresentationChrome({
    header: {
      title: input.title,
      navigation: "cancel",
      navigationLabel: t("actions.cancel"),
    },
    size: "compact",
  });
  const choose = (id: string, submenuId?: string) => {
    if (!presentation || completing) return;
    setCompleting(true);
    setFailed(false);
    void presentation
      .complete("action-selection", {
        id,
        ...(submenuId ? { submenuId } : {}),
      })
      .then((accepted) => {
        // An accepted choice ends the sheet. A refused one leaves it open.
        if (!accepted) {
          setCompleting(false);
          setFailed(true);
        }
      });
  };
  return (
    <div className="flex min-h-0 flex-col gap-3 pt-2">
      <TouchActionList
        groups={input.groups}
        onChoose={choose}
        disabled={completing}
      />
      {failed && (
        <Alert variant="destructive" className="mx-4">
          <AlertDescription>{t("actionMenu.notReturned")}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
