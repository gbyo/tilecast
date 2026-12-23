import { useQuery } from "@tanstack/react-query";
import { SquarePen } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { layoutQueries } from "../../data/layouts";
import { playlistQueries } from "../../data/playlists";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "../ui/combobox";
import { Field, FieldDescription, FieldLabel } from "../ui/field";

type Target = { id: string; name: string; published: boolean };

/** Chooses the Layout that a tap opens. */
export function LayoutTarget({
  label,
  disabled,
  currentLayoutId,
  recordDataSourceId,
  value,
  onChange,
  open,
}: {
  label?: string;
  disabled?: boolean;
  /**
   * Lists the details pages for items of this source. Without it the list has
   * the other Layouts, because only a selected item opens a details page.
   */
  recordDataSourceId?: string;
  /** An action that opens the page it is on does nothing. */
  currentLayoutId?: string;
  value?: string;
  onChange: (id: string) => void;
  open: (path: string) => void;
}) {
  const { t } = useTranslation("layouts");
  const query = useQuery(layoutQueries.list());
  return (
    <TargetPicker
      label={label ?? t("tap.layout")}
      disabled={disabled}
      value={value}
      targets={query.data?.items
        .filter(
          (layout) =>
            layout.id !== currentLayoutId &&
            layout.recordDataSourceId === recordDataSourceId,
        )
        .map((layout) => ({
          id: layout.id,
          name: layout.name,
          published: Boolean(layout.publishedRevision),
        }))}
      failed={query.isError}
      retry={() => void query.refetch()}
      onChange={onChange}
      onEdit={(id) => open(`/layouts/${id}`)}
    />
  );
}

/** Chooses the playlist that a tap opens. */
export function PlaylistTarget({
  value,
  onChange,
  open,
}: {
  value?: string;
  onChange: (id: string) => void;
  open: (path: string) => void;
}) {
  const { t } = useTranslation("layouts");
  const query = useQuery(playlistQueries.list());
  return (
    <TargetPicker
      label={t("tap.playlist")}
      value={value}
      targets={query.data?.items.map((playlist) => ({
        id: playlist.id,
        name: playlist.name,
        published: Boolean(playlist.publishedRevision),
      }))}
      failed={query.isError}
      retry={() => void query.refetch()}
      onChange={onChange}
      onEdit={(id) => open(`/playlists/${id}`)}
    />
  );
}

function TargetPicker({
  label,
  disabled,
  value,
  targets,
  failed,
  retry,
  onChange,
  onEdit,
}: {
  label: string;
  disabled?: boolean;
  value?: string;
  targets?: Target[];
  failed: boolean;
  retry: () => void;
  onChange: (id: string) => void;
  onEdit: (id: string) => void;
}) {
  const { t } = useTranslation(["layouts", "common"]);
  const id = useId();
  const selected = targets?.find((target) => target.id === value) ?? null;
  const missing = Boolean(value && targets && !selected);
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Combobox
        items={targets ?? []}
        value={selected}
        isItemEqualToValue={(a: Target, b: Target) => a.id === b.id}
        itemToStringLabel={(target: Target) => target.name}
        onValueChange={(next: Target | null) => {
          if (next) onChange(next.id);
        }}
      >
        <ComboboxTrigger
          render={
            <Button
              id={id}
              type="button"
              variant="outline"
              disabled={disabled}
              className="w-full justify-between gap-2 font-normal"
              aria-label={selected ? `${label}: ${selected.name}` : label}
            />
          }
        >
          <span className="truncate">{selected?.name ?? t("tap.choose")}</span>
        </ComboboxTrigger>
        <ComboboxContent>
          <ComboboxInput
            showTrigger={false}
            placeholder={t("tap.search")}
            aria-label={t("tap.search")}
          />
          {failed ? (
            <div className="grid gap-2 p-3">
              <p role="alert" className="text-sm text-destructive">
                {t("tap.loadFailed")}
              </p>
              <Button type="button" variant="outline" size="sm" onClick={retry}>
                {t("common:actions.retry")}
              </Button>
            </div>
          ) : !targets ? (
            <p
              role="status"
              className="py-4 text-center text-sm text-muted-foreground"
            >
              {t("tap.loading")}
            </p>
          ) : (
            <>
              <ComboboxEmpty>{t("tap.empty")}</ComboboxEmpty>
              <ComboboxList>
                {(target: Target) => (
                  <ComboboxItem key={target.id} value={target}>
                    <span className="grid min-w-0 flex-1 gap-0.5 text-start">
                      <span className="truncate">{target.name}</span>
                      {!target.published && (
                        <span className="truncate text-xs text-muted-foreground">
                          {t("tap.notPublished")}
                        </span>
                      )}
                    </span>
                  </ComboboxItem>
                )}
              </ComboboxList>
            </>
          )}
        </ComboboxContent>
      </Combobox>
      {missing && (
        <p role="status" className="text-sm text-destructive">
          {t("tap.targetMissing")}
        </p>
      )}
      {selected && !selected.published && (
        <FieldDescription>{t("tap.targetUnpublished")}</FieldDescription>
      )}
      {selected && (
        <Button
          type="button"
          variant="secondary"
          onClick={() => onEdit(selected.id)}
        >
          <SquarePen size={16} aria-hidden="true" />
          {t("tap.editTarget")}
        </Button>
      )}
    </Field>
  );
}
