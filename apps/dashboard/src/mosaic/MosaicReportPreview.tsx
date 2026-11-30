import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ChevronRightIcon } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { mosaicQueries } from "@/data/mosaic";
import { apiErrorMessage, useFormatLocale } from "@/i18n";
import type { MosaicCategories } from "@/api/domains/mosaic";

/**
 * The report preview. The Server builds it with the same code that sends
 * reports, so what is shown here is exactly what would be transmitted.
 * It loads only when opened.
 */
export function MosaicReportPreview({
  categories,
  defaultOpen = false,
}: {
  /** Preview this selection instead of the saved one. */
  categories?: MosaicCategories;
  defaultOpen?: boolean;
}) {
  const { t } = useTranslation("settings");
  const locale = useFormatLocale();
  const formatter = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "kilobyte",
        maximumFractionDigits: 1,
      }),
    [locale],
  );
  const [open, setOpen] = useState(defaultOpen);
  const preview = useQuery({
    ...mosaicQueries.preview(categories),
    enabled: open,
  });
  const nothingSelected = categories !== undefined && !categories.installation;
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="group/preview flex min-h-10 w-full items-center gap-2 rounded-lg border border-border px-3 py-2 text-start text-sm font-medium text-foreground outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50">
        <ChevronRightIcon
          aria-hidden="true"
          className="size-4 shrink-0 transition-transform group-data-[panel-open]/preview:rotate-90 motion-reduce:transition-none"
        />
        {t("mosaic.preview.toggle")}
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2 grid gap-2">
        {nothingSelected ? (
          <p className="text-sm text-muted-foreground">
            {t("mosaic.preview.nothing")}
          </p>
        ) : preview.error ? (
          <Alert variant="destructive">
            <AlertDescription>
              {t("mosaic.preview.error", {
                error: apiErrorMessage(preview.error),
              })}
            </AlertDescription>
          </Alert>
        ) : !preview.data ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner aria-hidden="true" />
            {t("mosaic.preview.loading")}
          </p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              {t("mosaic.preview.summary", {
                size: formatter.format(preview.data.bytes / 1024),
                destination: preview.data.destination,
              })}
            </p>
            <pre
              tabIndex={0}
              aria-label={t("mosaic.preview.label")}
              className="max-h-72 overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs leading-relaxed text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {JSON.stringify(preview.data.report, null, 2)}
            </pre>
          </>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
