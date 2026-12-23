import { useEffect, useMemo, useRef, useState } from "react";
import { Archive, Clock, MonitorPlay, PenLine, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import {
  apiErrorMessage,
  toast,
  useConfirm,
  useNavigationWarning,
  usePluginTranslation,
} from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import { Button } from "@tilecast/studio/ui/button";
import { FieldError } from "@tilecast/studio/ui/field";
import { Spinner } from "@tilecast/studio/ui/spinner";
import { formsApi } from "../api";
import en from "../locales/en.json";
import type { FormDataSource } from "../types";
import { useWorkflowSaved } from "./ReviewSettings";
import { StatusCard, type StatusCommand } from "./StatusCard";
import { formQueryKey } from "./useFormDraft";
import {
  addStatus,
  fromSteps,
  MAX_BUTTONS,
  MAX_STATUSES,
  moveToGroup,
  removeStatus,
  reorderStatus,
  setInitial,
  standardWorkflow,
  STATUS_GROUPS,
  stepEffects,
  stepProblems,
  stepWarnings,
  toSteps,
  update,
  viewsToSave,
  type StatusGroup,
  type StepStatus,
} from "./workflowModel";

const GROUP_ICONS = {
  submitter: PenLine,
  review: Clock,
  screens: MonitorPlay,
  closed: Archive,
};

/**
 * Every status of a form and the buttons in it. Nothing changes until Save
 * steps, because a save changes what is on screens at once.
 */
export function StepsEditor({
  form,
  csrf,
}: {
  form: FormDataSource;
  csrf: string;
}) {
  const { t } = usePluginTranslation("forms", en);
  const { t: commonT } = useTranslation("common");
  const queryClient = useQueryClient();
  const [, setSearchParams] = useSearchParams();
  const workflowSaved = useWorkflowSaved();
  const { confirm, dialog } = useConfirm();
  const root = useRef<HTMLDivElement>(null);
  const [initial] = useState(() => toSteps(form.workflow));
  const [steps, setSteps] = useState(initial);
  const [activeId, setActiveId] = useState<string | null>(null);
  // Problems of a status someone is still writing would only get in the way.
  const [checked, setChecked] = useState(false);
  const leaving = useRef(false);

  // Focus follows a change once the list that change produced has rendered.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current) return;
    root.current?.querySelector<HTMLElement>(focusNext.current)?.focus();
    focusNext.current = null;
  });

  const views = form.views;
  const mainView = views[0];
  const problems = useMemo(() => stepProblems(steps), [steps]);
  const warnings = useMemo(() => stepWarnings(steps, views), [steps, views]);
  const hasScreens = steps.some(({ eligible }) => eligible);
  const standard = useMemo(
    () =>
      standardWorkflow(form.workflow, {
        states: {
          draft: t("settings.steps.standard.draft"),
          submitted: t("settings.steps.standard.submitted"),
          changes_requested: t("settings.steps.standard.changesRequested"),
          approved: t("settings.steps.standard.approved"),
          rejected: t("settings.steps.standard.rejected"),
          expired: t("settings.steps.standard.expired"),
        },
        moves: {
          "draft submitted": t("settings.steps.standard.submit"),
          "submitted approved": t("settings.steps.standard.approve"),
          "submitted rejected": t("settings.steps.standard.reject"),
          "submitted changes_requested": t(
            "settings.review.requestChangesLabel",
          ),
          "changes_requested submitted": t("settings.steps.standard.resubmit"),
          "approved expired": t("settings.steps.standard.expire"),
        },
      }),
    [form.workflow, t],
  );
  const dirty = useMemo(
    () =>
      steps !== initial &&
      (steps.some(({ addToView }) => addToView) ||
        JSON.stringify(fromSteps(steps)) !==
          JSON.stringify(fromSteps(initial))),
    [initial, steps],
  );

  const leave = () =>
    setSearchParams({ tab: "settings" }, { preventScrollReset: true });
  const guard = useNavigationWarning({
    dirty,
    title: t("settings.steps.leaveTitle"),
    body: t("settings.steps.leaveBody"),
    shouldBlock: () => !leaving.current,
  });

  const save = useMutation({
    mutationFn: async () => {
      const updated = await formsApi.configureFormWorkflow(
        form.id,
        fromSteps(steps),
        csrf,
      );
      // The steps are saved now. A view that fails must not undo that.
      let viewSaved = true;
      const changed = viewsToSave(steps, views);
      for (const view of changed) {
        try {
          await formsApi.upsertFormView(form.id, view, csrf);
        } catch {
          viewSaved = false;
        }
      }
      return { updated, viewSaved, viewsChanged: changed.length > 0 };
    },
    onSuccess: ({ updated, viewSaved, viewsChanged }) => {
      workflowSaved(updated);
      if (viewsChanged) {
        void queryClient.invalidateQueries({ queryKey: formQueryKey(form.id) });
      }
      toast.add(
        viewSaved
          ? { title: t("settings.steps.saved"), type: "success" }
          : {
              title: t("settings.steps.viewError"),
              description: t("settings.steps.viewErrorBody"),
              type: "error",
            },
      );
      leaving.current = true;
      leave();
    },
  });

  const requestSave = async () => {
    setChecked(true);
    const [first] = problems.keys();
    if (first) {
      setActiveId(first);
      focusNext.current = `[data-status="${first}"] [aria-invalid="true"]`;
      return;
    }
    if (!hasScreens) {
      focusNext.current = '[data-add-status="screens"]';
      return;
    }
    const effects = stepEffects(form.workflow, steps).map((effect) => {
      if (effect.kind === "unreviewed") {
        return [
          t("settings.review.directBody"),
          ...(form.everyoneCanSubmit
            ? [t("settings.review.directEveryone")]
            : []),
        ].join(" ");
      }
      return t(`settings.steps.effects.${effect.kind}`, {
        count: effect.count,
        status: effect.label,
      });
    });
    if (effects.length > 0) {
      const ok = await confirm({
        title: t("settings.steps.confirmTitle"),
        body: effects.join(" "),
        action: t("settings.steps.confirmAction"),
      });
      if (!ok) return;
    }
    save.mutate();
  };

  const open = (uid: string) => {
    setActiveId(uid);
    focusNext.current = `[data-status="${uid}"] [data-status-name]`;
  };
  const close = (uid: string) => {
    setActiveId(null);
    focusNext.current = `[data-status="${uid}"] [data-slot="status-open"]`;
  };
  const add = (group: StatusGroup) => {
    const added = addStatus(steps, group, mainView?.id);
    setSteps(added.steps);
    open(added.status.uid);
  };
  const run = (status: StepStatus, command: StatusCommand) => {
    switch (command) {
      case "start":
        return setSteps((current) => setInitial(current, status.uid));
      case "up":
        return setSteps((current) => reorderStatus(current, status.uid, -1));
      case "down":
        return setSteps((current) => reorderStatus(current, status.uid, 1));
      case "delete":
        setSteps((current) => removeStatus(current, status.uid));
        if (activeId === status.uid) setActiveId(null);
        focusNext.current = `[data-add-status="${status.group}"]`;
        return;
    }
  };

  const buttonCount = steps.reduce(
    (sum, { buttons }) => sum + buttons.length,
    0,
  );
  const showScreensProblem = checked && !hasScreens;
  const start = steps.find((step) => step.initial);

  return (
    <div ref={root} className="mx-auto grid w-full max-w-3xl gap-6">
      {guard}
      {dialog}
      <div>
        <h2 className="text-lg font-semibold">{t("settings.steps.title")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("settings.steps.description")}
        </p>
      </div>
      {save.isError && (
        <Alert variant="destructive">
          <AlertTitle>{t("settings.steps.error")}</AlertTitle>
          <AlertDescription>{apiErrorMessage(save.error)}</AlertDescription>
        </Alert>
      )}
      {/* A save must not be overtaken by an edit. */}
      <fieldset disabled={save.isPending} className="grid min-w-0 gap-6">
        {STATUS_GROUPS.map((group) => {
          const Icon = GROUP_ICONS[group];
          const members = steps.filter((step) => step.group === group);
          const name = t(`settings.steps.groups.${group}`);
          return (
            <section
              key={group}
              aria-labelledby={`status-group-${group}`}
              className="grid min-w-0 gap-3"
            >
              <div className="flex items-start gap-3">
                <Icon
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <h3
                    id={`status-group-${group}`}
                    className="text-sm font-medium"
                  >
                    {name}
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    {t(`settings.steps.groups.${group}Hint`)}
                  </p>
                </div>
                {steps.length < MAX_STATUSES && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-add-status={group}
                    aria-label={t("settings.steps.addStatusTo", {
                      group: name,
                    })}
                    onClick={() => add(group)}
                  >
                    <Plus data-icon="inline-start" aria-hidden="true" />
                    {t("settings.steps.addStatus")}
                  </Button>
                )}
              </div>
              {group === "screens" && showScreensProblem && (
                <FieldError>
                  {t("settings.steps.problems.noScreens")}
                </FieldError>
              )}
              {members.length > 0 && (
                <ul className="grid list-none gap-3">
                  {members.map((status, index) => (
                    <li key={status.uid} className="min-w-0">
                      <StatusCard
                        status={status}
                        steps={steps}
                        views={views}
                        active={status.uid === activeId}
                        first={index === 0}
                        last={index === members.length - 1}
                        // Drafts would lose the status they started with.
                        canStart={!start?.records}
                        removable={
                          form.workflow.states.find(
                            ({ key }) => key === status.key,
                          )?.removable !== false
                        }
                        canAddButton={buttonCount < MAX_BUTTONS}
                        problems={
                          checked ? (problems.get(status.uid) ?? []) : []
                        }
                        warnings={warnings.get(status.uid) ?? []}
                        onOpen={() => open(status.uid)}
                        onClose={() => close(status.uid)}
                        onChange={(patch) =>
                          setSteps((current) =>
                            update(current, status.uid, patch),
                          )
                        }
                        onGroup={(next) => {
                          setSteps((current) =>
                            moveToGroup(
                              current,
                              status.uid,
                              next,
                              mainView?.id,
                            ),
                          );
                          // The card moves to another list, so it is drawn anew.
                          focusNext.current = `[data-status="${status.uid}"] [data-status-group]`;
                        }}
                        onCommand={(command) => run(status, command)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </fieldset>
      <div
        data-slot="studio-bottom-actions"
        className="sticky bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-20 flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3 shadow-lg"
      >
        {standard && (
          <Button
            type="button"
            variant="ghost"
            disabled={save.isPending}
            onClick={() => {
              setActiveId(null);
              setSteps(toSteps(standard));
            }}
          >
            {t("settings.steps.useStandard")}
          </Button>
        )}
        <span
          role="status"
          className="ms-auto text-sm text-muted-foreground max-sm:sr-only"
        >
          {dirty ? t("settings.steps.unsaved") : ""}
        </span>
        <Button
          type="button"
          variant="outline"
          className="max-sm:ms-auto"
          disabled={save.isPending}
          onClick={leave}
        >
          {commonT("actions.cancel")}
        </Button>
        <Button
          type="button"
          disabled={!dirty || save.isPending}
          aria-busy={save.isPending || undefined}
          onClick={() => void requestSave()}
        >
          {save.isPending && <Spinner aria-hidden="true" />}
          {t("settings.steps.save")}
        </Button>
      </div>
    </div>
  );
}
