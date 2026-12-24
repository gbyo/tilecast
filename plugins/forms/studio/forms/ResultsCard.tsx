import { useFormatLocale, usePluginTranslation } from "@tilecast/studio";
import { Badge } from "@tilecast/studio/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tilecast/studio/ui/table";
import en from "../locales/en.json";
import type { FormOutputView } from "../types";
import { formToneBadgeProps } from "./formBadge";

/** The field keys of a result, as plugins/forms/server/results.go writes them. */
const CHOICE = "result-choice";
const RESPONSES = "result-responses";
const PERCENT = "result-percent";

/** How many responses picked each choice of one question. */
export function ResultsCard({ result }: { result: FormOutputView }) {
  const { t } = usePluginTranslation("forms", en);
  const locale = useFormatLocale();
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 0,
  });
  return (
    <section
      className="grid gap-3 rounded-xl border border-border p-4"
      aria-label={t("outputs.resultsOf", { question: result.name })}
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <h4 className="text-base font-semibold">{result.name}</h4>
        {result.usage.widgets > 0 && (
          <Badge {...formToneBadgeProps("info")}>
            {t("outputs.usedByWidgets", { count: result.usage.widgets })}
          </Badge>
        )}
      </header>
      {result.usage.names.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("outputs.referencedBy", { names: result.usage.names.join(", ") })}
        </p>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t("outputs.choice")}</TableHead>
            <TableHead scope="col" className="text-right">
              {t("outputs.responses")}
            </TableHead>
            <TableHead scope="col" className="text-right">
              {t("outputs.percent")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {result.previewRecords.map(({ id, values }) => (
            <TableRow key={id}>
              <TableCell className="whitespace-normal">
                {values[CHOICE]}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {Number(values[RESPONSES]).toLocaleString(locale)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {percent.format(Number(values[PERCENT]))}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}
