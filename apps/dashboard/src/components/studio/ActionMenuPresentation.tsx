import { useLayoutEffect, useState } from "react";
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

/**
 * A menu sheet holds still: the page never pans sideways, bounces, or
 * zooms. Only a menu taller than the sheet scrolls, and only vertically.
 */
function useFixedSheetPage() {
  useLayoutEffect(() => {
    const elements = [document.documentElement, document.body];
    const saved = elements.map((element) => element.getAttribute("style"));
    for (const element of elements) {
      element.style.overflow = "hidden";
      element.style.overscrollBehavior = "none";
      element.style.touchAction = "pan-y";
    }
    return () => {
      elements.forEach((element, index) => {
        const style = saved[index];
        if (style == null) element.removeAttribute("style");
        else element.setAttribute("style", style);
      });
    };
  }, []);
}

const fixedSheet =
  "h-dvh overflow-x-hidden overflow-y-auto overscroll-none touch-pan-y";

function Unavailable() {
  const { t } = useTranslation("common");
  useFixedSheetPage();
  usePresentationChrome({
    header: {
      title: t("actionMenu.title"),
      navigation: "close",
      navigationLabel: t("actions.close"),
    },
    size: "compact",
  });
  return (
    <div className={`${fixedSheet} p-4`}>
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
  useFixedSheetPage();
  usePresentationChrome({
    header: {
      title: input.title,
      navigation: "close",
      navigationLabel: t("actions.close"),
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
    <div className={`${fixedSheet} flex flex-col gap-3 pt-2`}>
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
