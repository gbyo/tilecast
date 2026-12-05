import { useState } from "react";
import type { ConfigField } from "@tilecast/config-schema";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { useFormatLocale } from "@/i18n";
import type { ContentDefinitionField } from "../../../api/types";
import { moderationMediaUrl, type ModerationItem } from "./api";

/**
 * One moderation item: its fields, its images, and the actions its state
 * allows. Field values and images are gone 7 days after the decision.
 */
export function ModerationItemCard({
  pluginId,
  queue,
  fields,
  item,
  selected,
  onSelect,
  onDecide,
  onTakeDown,
  busy,
}: {
  pluginId: string;
  queue: string;
  fields: ContentDefinitionField[];
  item: ModerationItem;
  selected: boolean;
  onSelect: (selected: boolean) => void;
  onDecide: (decision: "approved" | "rejected", note: string) => void;
  onTakeDown: (note: string) => void;
  busy: boolean;
}) {
  const { t } = useTranslation("plugins");
  const locale = useFormatLocale();
  const [note, setNote] = useState("");
  const pending = item.state === "pending";
  const approved = item.state === "approved";
  const checkboxId = `moderation-${queue}-${item.itemId}`;
  const noteId = `${checkboxId}-note`;
  const display = (value: unknown) => {
    if (value === undefined || value === null || value === "") return "—";
    if (typeof value === "boolean")
      return value ? t("hosted.moderation.yes") : t("hosted.moderation.no");
    if (typeof value === "string" || typeof value === "number")
      return String(value);
    return JSON.stringify(value);
  };
  return (
    <Item variant="outline" className="items-start">
      {pending && (
        <Checkbox
          id={checkboxId}
          checked={selected}
          disabled={busy}
          aria-label={t("hosted.moderation.select", { item: item.itemId })}
          onCheckedChange={(on) => onSelect(on === true)}
        />
      )}
      <ItemContent className="min-w-0 gap-3">
        <ItemTitle className="flex flex-wrap items-center gap-2 break-all">
          {item.itemId}
          {item.source && <Badge variant="outline">{item.source}</Badge>}
          {item.takedownPending && (
            <Badge variant="destructive">
              {t("hosted.moderation.takedownPending")}
            </Badge>
          )}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {t("hosted.moderation.submitted", {
            when: new Date(item.submittedAt).toLocaleString(locale),
          })}
          {item.decidedAt &&
            ` · ${t("hosted.moderation.decided", {
              when: new Date(item.decidedAt).toLocaleString(locale),
            })}`}
        </ItemDescription>
        {item.contentPurged ? (
          <p className="text-sm text-muted-foreground">
            {t("hosted.moderation.contentPurged")}
          </p>
        ) : (
          <>
            <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[minmax(8rem,auto)_1fr]">
              {fields.map((field) => (
                <div key={field.key} className="contents">
                  <dt className="flex items-center gap-1 text-muted-foreground">
                    {field.label}
                    {(field as ConfigField).personal && (
                      <Badge variant="secondary">
                        {t("hosted.moderation.personal")}
                      </Badge>
                    )}
                  </dt>
                  <dd className="break-words">
                    {display(item.fields?.[field.key])}
                  </dd>
                </div>
              ))}
            </dl>
            {item.media.length > 0 && (
              <ul className="flex flex-wrap gap-2">
                {item.media.map((image) => (
                  <li key={image.position}>
                    {image.status === "ready" ? (
                      <Dialog>
                        <DialogTrigger
                          render={
                            <button
                              type="button"
                              className="rounded-md focus-visible:outline-2 focus-visible:outline-ring"
                            />
                          }
                        >
                          <img
                            src={moderationMediaUrl(
                              pluginId,
                              queue,
                              item.itemId,
                              image.position,
                            )}
                            alt={t("hosted.moderation.image", {
                              position: image.position + 1,
                            })}
                            className="size-32 rounded-md border object-contain"
                          />
                        </DialogTrigger>
                        <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-4xl">
                          <DialogTitle>
                            {t("hosted.moderation.image", {
                              position: image.position + 1,
                            })}
                          </DialogTitle>
                          <img
                            src={moderationMediaUrl(
                              pluginId,
                              queue,
                              item.itemId,
                              image.position,
                            )}
                            alt={t("hosted.moderation.image", {
                              position: image.position + 1,
                            })}
                            className="max-h-[75dvh] w-full object-contain"
                          />
                        </DialogContent>
                      </Dialog>
                    ) : (
                      <span className="flex size-32 items-center justify-center rounded-md border p-2 text-center text-xs text-muted-foreground">
                        {image.status === "failed"
                          ? t("hosted.moderation.imageFailed")
                          : t("hosted.moderation.imageImporting")}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {item.note && (
              <p className="text-sm">
                {t("hosted.moderation.noteShown", { note: item.note })}
              </p>
            )}
            {(pending || approved) && (
              <Field>
                <FieldLabel htmlFor={noteId}>
                  {t("hosted.moderation.note")}
                </FieldLabel>
                <Input
                  id={noteId}
                  value={note}
                  maxLength={500}
                  disabled={busy}
                  onChange={(event) => setNote(event.target.value)}
                />
              </Field>
            )}
          </>
        )}
      </ItemContent>
      {(pending || approved) && (
        <ItemActions className="flex-wrap">
          {pending && (
            <>
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => onDecide("approved", note)}
              >
                {t("hosted.moderation.approve")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onDecide("rejected", note)}
              >
                {t("hosted.moderation.reject")}
              </Button>
            </>
          )}
          {approved && (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => onTakeDown(note)}
            >
              {t("hosted.moderation.takeDown")}
            </Button>
          )}
        </ItemActions>
      )}
    </Item>
  );
}
