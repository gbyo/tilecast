import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { apiErrorMessage, toast, usePluginTranslation } from "@tilecast/studio";
import { formsApi } from "../api";
import en from "../locales/en.json";
import type { FormDataSource, FormPreset, FormSchema } from "../types";
import { schemaText, type FormsT } from "./formSchema";
import {
  metadataOf,
  questionProblems,
  toDraft,
  toSchema,
  type FormDraft,
} from "./questionModel";

const AUTOSAVE_DELAY_MS = 800;

export const formQueryKey = (id: string | null) =>
  ["form-data-source", id] as const;

function normalizedText(schema: FormSchema, name: string, t: FormsT): string {
  return schemaText(toSchema(toDraft(schema, name, t), t));
}

export type FormDraftController = ReturnType<typeof useFormDraft>;

/**
 * Holds the form being edited and saves it as the author works. A new form
 * has no `form` until its first save, which creates it and calls `onCreated`.
 */
export function useFormDraft({
  form,
  starter,
  preset,
  csrf,
  onCreated,
}: {
  form?: FormDataSource;
  starter: FormSchema;
  /** The settings a new form starts with. */
  preset?: FormPreset;
  csrf: string;
  onCreated?: (form: FormDataSource) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<FormDraft>(() =>
    toDraft(form?.draftSchema ?? starter, form?.name ?? "", t),
  );
  // The text the Server holds, or the untouched starter of a new form.
  const [savedText, setSavedText] = useState(() =>
    schemaText(toSchema(draft, t)),
  );
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ text: string; message: string }>();

  const text = schemaText(toSchema(draft, t));
  const problems = useMemo(() => questionProblems(draft, t), [draft, t]);
  const dirty = text !== savedText;
  const failed = failure?.text === text;

  // Saves outlive the render that started them, so they read and write here.
  // serverText is the Server's own copy, which can differ from what was sent.
  const live = useRef({
    draft,
    form,
    savedText,
    failedText: "",
    serverText: savedText,
  });
  const running = useRef<Promise<unknown> | null>(null);
  const mounted = useRef(false);
  const discarded = useRef(false);

  const edit = useCallback((change: (current: FormDraft) => FormDraft) => {
    live.current.draft = change(live.current.draft);
    setDraft(live.current.draft);
  }, []);

  const storeForm = useCallback(
    (next: FormDataSource) => {
      live.current.form = next;
      live.current.serverText = normalizedText(next.draftSchema, next.name, t);
      queryClient.setQueryData(formQueryKey(next.id), next);
      void queryClient.invalidateQueries({ queryKey: ["forms"] });
      void queryClient.invalidateQueries({
        queryKey: ["data-source", next.id],
      });
      void queryClient.invalidateQueries({ queryKey: ["data-sources"] });
    },
    [queryClient, t],
  );

  const store = useCallback(async (): Promise<FormDataSource> => {
    const { form: current, draft: latest, savedText: before } = live.current;
    const schema = toSchema(latest, t);
    const submitted = schemaText(schema);
    if (current && submitted === before) return current;
    if (questionProblems(latest, t).size > 0) {
      throw new Error(t("builder.problems.summary"));
    }
    setSaving(true);
    try {
      const { name, description } = metadataOf(schema);
      let next: FormDataSource;
      if (!current) {
        next = await formsApi.createForm(
          { name, description, draftSchema: schema, preset },
          csrf,
        );
      } else {
        // An older read must not land on top of this save.
        await queryClient.cancelQueries({ queryKey: formQueryKey(current.id) });
        next = await formsApi.updateFormDraft(current.id, schema, csrf);
        // The form's name in Studio follows its title until someone gives it
        // a different one.
        const stored = metadataOf(
          toDraft(current.draftSchema, current.name, t),
        );
        const metadata = {
          name: current.name === stored.name ? name : current.name,
          description:
            current.description === stored.description
              ? description
              : current.description,
        };
        if (
          metadata.name !== current.name ||
          metadata.description !== current.description
        ) {
          next = await formsApi.updateFormMetadata(current.id, metadata, csrf);
        }
      }
      live.current.savedText = submitted;
      live.current.failedText = "";
      storeForm(next);
      if (mounted.current) {
        setSavedText(submitted);
        setFailure(undefined);
        if (!current) onCreated?.(next);
      }
      return next;
    } catch (error) {
      live.current.failedText = submitted;
      const message =
        error instanceof Error
          ? apiErrorMessage(error)
          : t("builder.draftFallback");
      if (mounted.current) setFailure({ text: submitted, message });
      else {
        toast.add({
          title: t("builder.draftError"),
          description: message,
          type: "error",
        });
      }
      throw error;
    } finally {
      setSaving(false);
    }
  }, [csrf, onCreated, queryClient, storeForm, t, preset]);

  /** Saves the latest edits, creating the form if it is new. One at a time. */
  const flush = useCallback(async (): Promise<FormDataSource> => {
    while (running.current) await running.current.catch(() => undefined);
    const attempt = store();
    running.current = attempt;
    try {
      return await attempt;
    } finally {
      running.current = null;
    }
  }, [store]);

  useEffect(() => {
    if (!dirty || failed || problems.size > 0) return;
    const timer = setTimeout(
      () => void flush().catch(() => undefined),
      AUTOSAVE_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [dirty, failed, flush, problems, text]);

  // Take a newer draft from the Server only when nothing here would be lost.
  useEffect(() => {
    if (!form) return;
    live.current.form = form;
    if (dirty || running.current) return;
    const incoming = normalizedText(form.draftSchema, form.name, t);
    if (incoming === live.current.serverText) return;
    live.current.serverText = incoming;
    live.current.savedText = incoming;
    setSavedText(incoming);
    edit(() => toDraft(form.draftSchema, form.name, t));
  }, [dirty, edit, form, t]);

  // A save cannot finish while the browser closes the page, so ask first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (!discarded.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const flushRef = useRef(flush);
  useLayoutEffect(() => {
    flushRef.current = flush;
  });
  // Leaving the page saves the last edits instead of asking about them.
  useEffect(() => {
    mounted.current = true;
    const state = live.current;
    return () => {
      mounted.current = false;
      const { draft: last, savedText: before, failedText } = state;
      const lastText = schemaText(toSchema(last, t));
      if (
        discarded.current ||
        lastText === before ||
        lastText === failedText ||
        questionProblems(last, t).size > 0
      ) {
        return;
      }
      void flushRef.current().catch(() => undefined);
    };
  }, [t]);

  const publishedText = form?.publishedRevision
    ? normalizedText(form.publishedRevision.schema, form.name, t)
    : null;

  const title = draft.title.trim() || t("create.untitled");
  const follows =
    !form ||
    form.name ===
      metadataOf({ title: form.draftSchema.title || form.name }).name;

  return {
    /** The form's name in Studio, with edits that are not saved yet. */
    name: follows ? title : form.name,
    draft,
    edit,
    flush,
    problems,
    dirty,
    saving,
    error: failed ? failure.message : "",
    /** Leaving now would lose edits, because they cannot be saved. */
    stuck: dirty && (failed || problems.size > 0),
    /** The published form does not have these edits yet. */
    unpublished: publishedText !== text,
    /** Drops unsaved edits, for a form that is being deleted. */
    discard: () => {
      discarded.current = true;
    },
    isDiscarded: () => discarded.current,
  };
}
