import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import {
  ActionMenuButton,
  ApiError,
  FormField,
  PluginPage,
  apiErrorMessage,
  toast,
  useConfirm,
  useNavigationWarning,
  useOrganizationRegionalProfile,
  usePluginTranslation,
  useStudioSession,
} from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import { Button } from "@tilecast/studio/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@tilecast/studio/ui/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@tilecast/studio/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@tilecast/studio/ui/native-select";
import { Skeleton } from "@tilecast/studio/ui/skeleton";
import { Switch } from "@tilecast/studio/ui/switch";
import { api, queryKeys } from "./api";
import { BarSection } from "./BarSection";
import { CalendarSection } from "./CalendarSection";
import { DayTypesSection } from "./DayTypesSection";
import { timezones } from "./format";
import {
  bodyOf,
  defaultBar,
  draftOf,
  newKey,
  planDay,
  problemsOf,
  type ProblemCode,
  type ScheduleDraft,
} from "./model";
import { RotationSection } from "./RotationSection";
import type { SchoolDocument } from "./types";
import en from "./locales/en.json";

const route = "/plugins/bell-schedule";

/** Creates and edits one schedule. */
export function ScheduleEditorPage() {
  const { t } = usePluginTranslation("bell_schedule", en);
  const { id } = useParams();
  const regional = useOrganizationRegionalProfile();
  const saved = useQuery({
    queryKey: queryKeys.school(id ?? ""),
    queryFn: () => api.school(id!),
    enabled: Boolean(id),
  });
  return (
    <PluginPage
      pluginId="bell_schedule"
      title={id ? (saved.data?.name ?? t("editor.edit")) : t("editor.create")}
      description={t("editor.description")}
    >
      {saved.isError && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{apiErrorMessage(saved.error)}</AlertDescription>
        </Alert>
      )}
      {regional.ready && (!id || saved.data) ? (
        <ScheduleForm
          key={id ?? "new"}
          initial={saved.data}
          timezone={regional.timezone}
          reload={async () => (await saved.refetch()).data}
        />
      ) : (
        !saved.isError && <Skeleton className="h-96 w-full rounded-xl" />
      )}
    </PluginPage>
  );
}

function useNewDraft() {
  const { t } = usePluginTranslation("bell_schedule", en);
  return (timezone: string): ScheduleDraft => ({
    bar: {
      ...defaultBar(),
      endsText: t("bar.defaultEnds"),
      startsText: t("bar.defaultStarts"),
      nextText: t("bar.defaultNext"),
    },
    name: "",
    enabled: true,
    timezone,
    closedLabel: t("day.closed"),
    dayTypes: [
      {
        key: newKey(),
        name: t("editor.regular"),
        weekdays: [1, 2, 3, 4, 5],
        periods:
          planDay(
            {
              start: "08:00",
              end: "15:00",
              classes: 7,
              passing: 5,
              lunchAfter: 4,
              lunchMinutes: 30,
            },
            {
              period: (number) => t("editor.periodName", { number }),
              lunch: t("kinds.lunch"),
            },
          ) ?? [],
      },
    ],
    rotates: false,
    rotation: [],
    rotationStart: "",
    rotationDays: [1, 2, 3, 4, 5],
    calendar: [],
  });
}

function ScheduleForm({
  initial,
  timezone,
  reload,
}: {
  initial?: SchoolDocument;
  timezone: string;
  reload: () => Promise<SchoolDocument | undefined>;
}) {
  const { t } = usePluginTranslation("bell_schedule", en);
  const session = useStudioSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const newDraft = useNewDraft();
  const [baseline, setBaseline] = useState(initial);
  const [draft, setDraft] = useState(() =>
    initial ? draftOf(initial) : newDraft(timezone),
  );
  const [dirty, setDirty] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const leaving = useRef(false);
  const readOnly = !session.canManage;
  const problems = problemsOf(draft);
  const problemAt = (at: string): string | undefined => {
    if (!revealed) return undefined;
    const code: ProblemCode | undefined = problems.find(
      (problem) => problem.at === at,
    )?.code;
    return code && t(`problems.${code}`);
  };
  const update = (change: Partial<ScheduleDraft>) => {
    setDraft((current) => ({ ...current, ...change }));
    setDirty(true);
  };
  const load = (document: SchoolDocument) => {
    setBaseline(document);
    setDraft(draftOf(document));
    setDirty(false);
    setRevealed(false);
  };

  const navigationDialog = useNavigationWarning({
    dirty: dirty && !readOnly,
    title: t("editor.leaveTitle"),
    body: t("editor.leaveBody"),
    shouldBlock: () => !leaving.current,
  });
  const leave = () => {
    leaving.current = true;
    void queryClient.invalidateQueries({ queryKey: ["bell-schedule"] });
    void navigate(route);
  };
  const save = useMutation({
    mutationFn: () =>
      baseline
        ? api.update(
            baseline.id,
            bodyOf(draft, baseline.revision),
            session.csrfToken,
          )
        : api.create(bodyOf(draft), session.csrfToken),
    onSuccess: () => {
      toast.add({ title: t("editor.saved"), type: "success" });
      leave();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.remove(baseline!.id, session.csrfToken),
    onSuccess: () => {
      toast.add({ title: t("editor.deleted"), type: "success" });
      leave();
    },
  });
  const conflict =
    save.error instanceof ApiError &&
    save.error.code === "plugin_instance_revision_conflict";

  return (
    <form
      className="grid max-w-4xl gap-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setRevealed(true);
        if (readOnly || save.isPending || problems.length > 0) return;
        save.mutate();
      }}
    >
      {navigationDialog}
      {dialog}
      <fieldset className="contents" disabled={readOnly}>
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>{t("editor.school")}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  id="schedule-name"
                  label={t("editor.name")}
                  placeholder={t("editor.namePlaceholder")}
                  value={draft.name}
                  maxLength={120}
                  error={problemAt("name")}
                  onChange={(event) => update({ name: event.target.value })}
                />
                <Field>
                  <FieldLabel htmlFor="schedule-timezone">
                    {t("editor.timezone")}
                  </FieldLabel>
                  <NativeSelect
                    id="schedule-timezone"
                    className="w-full"
                    value={draft.timezone}
                    onChange={(event) =>
                      update({ timezone: event.target.value })
                    }
                  >
                    {timezones(draft.timezone).map((zone) => (
                      <NativeSelectOption key={zone} value={zone}>
                        {zone.replaceAll("_", " ")}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <FormField
                  id="schedule-closed"
                  label={t("editor.closedLabel")}
                  maxLength={60}
                  value={draft.closedLabel}
                  onChange={(event) =>
                    update({ closedLabel: event.target.value })
                  }
                />
              </div>
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldLabel htmlFor="schedule-enabled">
                    {t("editor.enabled")}
                  </FieldLabel>
                  <FieldDescription>{t("editor.enabledHint")}</FieldDescription>
                </FieldContent>
                <Switch
                  id="schedule-enabled"
                  checked={draft.enabled}
                  onCheckedChange={(enabled) => update({ enabled })}
                />
              </Field>
            </FieldGroup>
          </CardContent>
        </Card>
        <DayTypesSection
          dayTypes={draft.dayTypes}
          problemAt={problemAt}
          onChange={(dayTypes) =>
            update({
              dayTypes,
              // A removed day type leaves the rotation and the calendar.
              rotation: draft.rotation.filter((key) =>
                dayTypes.some((dayType) => dayType.key === key),
              ),
              calendar: draft.calendar.filter(
                (entry) =>
                  !entry.dayType ||
                  dayTypes.some((dayType) => dayType.key === entry.dayType),
              ),
            })
          }
        />
        <RotationSection
          draft={draft}
          problemAt={problemAt}
          onChange={update}
        />
        <CalendarSection
          draft={draft}
          problemAt={problemAt}
          onChange={update}
        />
        <BarSection
          bar={draft.bar}
          dayTypes={draft.dayTypes}
          problemAt={problemAt}
          onChange={(bar) => update({ bar: { ...draft.bar, ...bar } })}
        />
      </fieldset>
      {conflict && (
        <Alert variant="destructive" role="alert">
          <AlertTitle>{t("editor.conflictTitle")}</AlertTitle>
          <AlertDescription>
            <p>{t("editor.conflictBody")}</p>
            <Button
              type="button"
              size="sm"
              className="mt-3"
              onClick={() => {
                void reload().then((next) => {
                  if (!next) return;
                  load(next);
                  save.reset();
                });
              }}
            >
              {t("editor.conflictReload")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {(save.isError || remove.isError) && !conflict && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            {apiErrorMessage(save.error ?? remove.error)}
          </AlertDescription>
        </Alert>
      )}
      {revealed && problems.length > 0 && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            {t("editor.problems", { count: problems.length })}
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!readOnly && (
          <Button type="submit" size="lg" disabled={save.isPending}>
            {t("actions.save")}
          </Button>
        )}
        <Button
          type="button"
          size="lg"
          variant="outline"
          onClick={() => void navigate(route)}
        >
          {t("actions.cancel")}
        </Button>
        {baseline && !readOnly && (
          <div className="ms-auto">
            <ActionMenuButton
              label={t("editor.more", { name: baseline.name })}
              actions={[
                {
                  actions: [
                    {
                      id: "delete",
                      label: t("editor.delete"),
                      icon: "trash",
                      role: "destructive",
                      onSelect: () => {
                        void confirm({
                          title: t("editor.deleteTitle", {
                            name: baseline.name,
                          }),
                          body: t("editor.deleteBody"),
                          action: t("editor.delete"),
                          destructive: true,
                        }).then((yes) => yes && remove.mutate());
                      },
                    },
                  ],
                },
              ]}
            />
          </div>
        )}
      </div>
    </form>
  );
}
