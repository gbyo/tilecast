/**
 * The one owner of a Data Source editing session. Every editor, whatever its
 * provider, keeps its name, description, and configuration here, so saving,
 * change tracking, and discarding work the same way in all of them.
 *
 * Three copies are kept. `stored` is what the Server has. `settled` is that
 * plus the changes the editor made by itself: regional defaults and detected
 * field mappings. `draft` is what the form shows. Save follows `stored`, so an
 * automatic change can be saved; the unsaved-changes warning follows
 * `settled`, so only a person's own edits raise it.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import type {
  DataSourceDetail,
  DataSourceInput,
  DataSourceProvider,
  SavedDataSource,
} from "../../api/types";
import { stableSerialize } from "../../components/content/widget-editor/widgetEditorModel";
import { toast } from "../../components/ui/toast";

/** What every Data Source editor receives from the surface that hosts it. */
export type DataSourceEditorProps = {
  /** The saved Data Source; absent while creating one. */
  dataSource?: DataSourceDetail;
  csrf: string;
  readOnly?: boolean;
  onClose: () => void;
  onSaved: (dataSource: SavedDataSource) => void;
  /** Whether the editor owns the route. Otherwise it sits inside an overlay. */
  page?: boolean;
  /** Reports whether closing now would lose someone's edits. */
  onEditedChange?: (edited: boolean) => void;
};

type DataSourceConfiguration = DataSourceInput["configuration"];

type DraftContent<Configuration extends DataSourceConfiguration> = {
  name: string;
  description: string;
  configuration: Configuration;
};

type ConfigurationUpdate<Configuration> =
  Configuration | ((current: Configuration) => Configuration);

function sameContent<Configuration extends DataSourceConfiguration>(
  a: DraftContent<Configuration>,
  b: DraftContent<Configuration>,
) {
  if (a.name !== b.name || a.description !== b.description) return false;
  if (a.configuration === b.configuration) return true;
  const left = a.configuration as Record<string, unknown>;
  const right = b.configuration as Record<string, unknown>;
  // Compared key by key, so an uploaded file that did not change is never
  // serialized while someone types in another field.
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every(
    (key) =>
      left[key] === right[key] ||
      stableSerialize(left[key]) === stableSerialize(right[key]),
  );
}

export function useDataSourceDraft<
  Configuration extends DataSourceConfiguration,
>(
  {
    dataSource,
    csrf,
    readOnly = false,
    onClose,
    onSaved,
    page = false,
    onEditedChange,
  }: DataSourceEditorProps,
  provider: DataSourceProvider,
  initial: () => DraftContent<Configuration>,
) {
  const { t } = useTranslation(["content", "common"]);
  const queryClient = useQueryClient();
  const [stored, setStored] = useState(initial);
  const [settled, setSettled] = useState(stored);
  const [draft, setDraft] = useState(stored);
  // Counts discards, so a field's own state starts over with the draft.
  const [epoch, setEpoch] = useState(0);
  const isNew = !dataSource;

  const edited = useMemo(
    () => !readOnly && !sameContent(draft, settled),
    [draft, readOnly, settled],
  );
  const dirty = useMemo(
    () => isNew || !sameContent(draft, stored),
    [draft, isNew, stored],
  );

  const setName = useCallback(
    (name: string) => setDraft((current) => ({ ...current, name })),
    [],
  );
  const setDescription = useCallback(
    (description: string) =>
      setDraft((current) => ({ ...current, description })),
    [],
  );
  const setConfiguration = useCallback(
    (update: ConfigurationUpdate<Configuration>) =>
      setDraft((current) => ({
        ...current,
        configuration:
          typeof update === "function" ? update(current.configuration) : update,
      })),
    [],
  );
  /** A change the editor makes by itself, which is not an unsaved edit. */
  const adjustConfiguration = useCallback(
    (update: (current: Configuration) => Configuration) => {
      const apply = (current: DraftContent<Configuration>) => {
        const configuration = update(current.configuration);
        return configuration === current.configuration
          ? current
          : { ...current, configuration };
      };
      setSettled(apply);
      setDraft(apply);
    },
    [],
  );

  // Set once the draft no longer needs protecting: it was just created, or
  // its Data Source was deleted.
  const finished = useRef(false);
  const finish = useCallback(() => {
    finished.current = true;
  }, []);
  const shouldWarn = useCallback(() => !finished.current, []);

  const save = useMutation({
    mutationFn: (sent: DraftContent<Configuration>) => {
      const input = { provider, ...sent };
      return dataSource
        ? api.updateDataSource(dataSource.id, input, csrf)
        : api.createDataSource(input, csrf);
    },
    onSuccess: (saved, sent) => {
      // Edits made while the request was in flight stay in the draft.
      setStored(sent);
      setSettled(sent);
      toast.add({
        title: dataSource
          ? t("dataSources.saved.updated")
          : t("dataSources.saved.created"),
        type: "success",
      });
      void queryClient.invalidateQueries({ queryKey: ["data-sources"] });
      void queryClient.invalidateQueries({
        queryKey: ["data-source", saved.id],
      });
      if (isNew) finish();
      onSaved(saved);
    },
  });
  const discard = () => {
    setDraft(settled);
    setEpoch((current) => current + 1);
    save.reset();
  };

  return {
    configuration: draft.configuration,
    setConfiguration,
    adjustConfiguration,
    // A new Data Source opens on its own route once it exists, so its fields
    // hold still while it is created rather than losing what is typed.
    locked: readOnly || (isNew && save.isPending),
    // The saved source to preview while its stored copy is what the form shows.
    // A reader never has any other.
    unchangedId: dataSource && (readOnly || !dirty) ? dataSource.id : undefined,
    session: {
      provider,
      dataSource,
      csrf,
      page,
      readOnly,
      isNew,
      name: draft.name,
      setName,
      description: draft.description,
      setDescription,
      epoch,
      edited,
      dirty,
      saving: save.isPending,
      saveError: save.error,
      save: () => save.mutate(draft),
      discard,
      finish,
      shouldWarn,
      onClose,
      onEditedChange,
    },
  };
}

export type DataSourceSession = ReturnType<
  typeof useDataSourceDraft
>["session"];
