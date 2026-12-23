import { Link } from "react-router";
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
import type { FormDataSource, FormRecord } from "../types";
import { answerFields, answerText } from "./answers";
import { formToneBadgeProps } from "./formBadge";
import { stateLabel, stateTone } from "./formStatus";
import { TimeAgo } from "./TimeAgo";

/** Every answer side by side, to compare responses. */
export function ResponsesTable({
  form,
  records,
  hrefOf,
}: {
  form: FormDataSource;
  records: FormRecord[];
  hrefOf: (id: string) => string;
}) {
  const { t } = usePluginTranslation("forms", en);
  const locale = useFormatLocale();
  const fields = answerFields(
    form.publishedRevision?.schema ?? form.draftSchema,
  );
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead scope="col">{t("responses.table.response")}</TableHead>
          <TableHead scope="col">{t("responses.table.from")}</TableHead>
          <TableHead scope="col">{t("responses.table.status")}</TableHead>
          <TableHead scope="col">{t("responses.table.received")}</TableHead>
          {fields.map((field) => (
            <TableHead key={field.key} scope="col">
              <span className="block max-w-56 truncate" title={field.label}>
                {field.label}
              </span>
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {records.map((record) => (
          <TableRow key={record.id}>
            <TableCell>
              <Link
                to={hrefOf(record.id)}
                className="block max-w-56 truncate font-medium underline-offset-4 hover:underline"
              >
                {record.displayTitle || t("detail.untitled")}
              </Link>
            </TableCell>
            <TableCell className="whitespace-nowrap">
              {record.submitterName || t("detail.unknown")}
            </TableCell>
            <TableCell>
              <Badge
                {...formToneBadgeProps(stateTone(form.workflow, record.state))}
              >
                {stateLabel(form.workflow, record.state)}
              </Badge>
            </TableCell>
            <TableCell className="whitespace-nowrap">
              <TimeAgo iso={record.createdAt} />
            </TableCell>
            {fields.map((field) => {
              const value = record.values[field.key];
              const text =
                field.control === "image"
                  ? value
                    ? t("controls.image.label")
                    : ""
                  : answerText(field, value, t, locale);
              return (
                <TableCell key={field.key}>
                  <span className="block max-w-56 truncate" title={text}>
                    {text}
                  </span>
                </TableCell>
              );
            })}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
