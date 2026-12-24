import { useQueries } from "@tanstack/react-query";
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
import { formsApi } from "../api";
import type { FormDataSource, FormField, FormRecord } from "../types";
import { answerFields, answerText } from "./answers";
import { formToneBadgeProps } from "./formBadge";
import { stateLabel, stateTone } from "./formStatus";
import { TimeAgo } from "./TimeAgo";

/**
 * The questions as each response was asked them. Publishing can change the
 * label of an option, and an older response keeps the one it was given. The
 * list names only the revision, so one response of each older revision is read
 * in full.
 */
function useQuestionsOf(form: FormDataSource, records: FormRecord[]) {
  const older = new Map<string, string>();
  for (const { id, revisionId } of records)
    if (revisionId !== form.publishedRevision?.id) older.set(revisionId, id);
  const revisions = useQueries({
    queries: [...older].map(([revisionId, recordId]) => ({
      queryKey: ["form-revision", form.id, revisionId],
      queryFn: async () =>
        (await formsApi.getFormRecord(form.id, recordId)).revision ?? null,
      staleTime: Infinity,
    })),
  });
  const fields = new Map(
    [...older.keys()].map((revisionId, index) => [
      revisionId,
      revisions[index]?.data?.schema.fields,
    ]),
  );
  return (record: FormRecord, field: FormField) =>
    fields.get(record.revisionId)?.find(({ key }) => key === field.key) ??
    field;
}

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
  const questionOf = useQuestionsOf(form, records);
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
                  : answerText(questionOf(record, field), value, t, locale);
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
