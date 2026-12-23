import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useFormatLocale } from "../i18n";

const NAMED_LAYOUTS = 3;

/**
 * Adds the Layouts and playlists where a tap opens the content to a delete
 * confirmation. The Server allows the deletion, and those actions then do
 * nothing.
 */
export function useLinkedFromNotice() {
  const { t } = useTranslation("layouts");
  const locale = useFormatLocale();
  const list = useMemo(() => new Intl.ListFormat(locale), [locale]);
  return (body: string, linkedFrom: { name: string }[] = []): string => {
    if (!linkedFrom.length) return body;
    const rest = linkedFrom.length - NAMED_LAYOUTS;
    const names = list.format([
      ...linkedFrom.slice(0, NAMED_LAYOUTS).map((layout) => layout.name),
      ...(rest > 0 ? [t("tap.moreLayouts", { count: rest })] : []),
    ]);
    return `${body} ${t("tap.deleteLinked", { names })}`;
  };
}
