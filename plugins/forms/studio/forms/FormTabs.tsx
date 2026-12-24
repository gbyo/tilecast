import { useEffect, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router";
import { useFormatLocale, usePluginTranslation } from "@tilecast/studio";
import { Badge } from "@tilecast/studio/ui/badge";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@tilecast/studio/ui/tabs";
import { formsApi } from "../api";
import en from "../locales/en.json";
import type { FormDataSource } from "../types";
import { canManageForm, canReviewForm, canViewResponses } from "./capabilities";
import { reviewStates } from "./formStatus";
import { OutputsPanel } from "./OutputsPanel";
import { ResponsesTab } from "./ResponsesTab";
import { SettingsTab } from "./SettingsTab";
import { ViewsEditor } from "./ViewsEditor";

const TAB_LABELS = {
  form: "detail.tabs.form",
  responses: "detail.tabs.responses",
  views: "detail.tabs.views",
  outputs: "detail.tabs.outputs",
  settings: "detail.tabs.settings",
} as const;

type TabValue = keyof typeof TAB_LABELS;

const TABS = Object.keys(TAB_LABELS) as TabValue[];

/** Tabs that are part of Settings now. Their links still open the right one. */
const MOVED_TABS: Record<string, TabValue | undefined> = {
  workflow: "settings",
  access: "settings",
};

const isTab = (value: string | null): value is TabValue =>
  TABS.some((tab) => tab === value);

/**
 * The parts of a form. A form that is not saved yet has only its questions.
 * Which tabs a person sees follows the form's own grants, never their role.
 */
export function FormTabs({
  form,
  csrf,
  questions,
}: {
  form?: FormDataSource;
  csrf: string;
  questions: ReactNode;
}) {
  const { t } = usePluginTranslation("forms", en);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const canManage = !form || canManageForm(form.grantedCapabilities);
  const canViewAll = !form || canViewResponses(form.grantedCapabilities);
  const permitted: Record<TabValue, boolean> = {
    form: true,
    responses: canViewAll,
    views: canManage,
    outputs: canViewAll,
    settings: canManage,
  };

  const recordParam = searchParams.get("record");
  const tabParam = searchParams.get("tab");
  const requested =
    recordParam && canViewAll
      ? "responses"
      : ((tabParam && MOVED_TABS[tabParam]) ?? tabParam);
  const activeTab =
    form && isTab(requested) && permitted[requested] ? requested : "form";

  // The address must name the tab shown, so a copied link opens the same one.
  useEffect(() => {
    if (!form) return;
    const staleRecord = Boolean(recordParam) && !canViewAll;
    const staleTab = tabParam !== null && tabParam !== activeTab;
    const recordForcesResponses =
      Boolean(recordParam) && canViewAll && tabParam !== "responses";
    if (!staleRecord && !staleTab && !recordForcesResponses) return;
    const next = new URLSearchParams(searchParams);
    next.set("tab", activeTab);
    if (staleRecord) next.delete("record");
    setSearchParams(next, { replace: true });
  }, [
    activeTab,
    canViewAll,
    form,
    recordParam,
    searchParams,
    setSearchParams,
    tabParam,
  ]);

  const openTab = (tab: TabValue) => {
    if (!form) return;
    const next = new URLSearchParams({ tab });
    // The page that created this form has no other tabs of its own.
    void navigate(`/plugins/forms/${form.id}?${next}`, { replace: true });
  };

  return (
    <Tabs
      value={activeTab}
      onValueChange={(value) => openTab(value as TabValue)}
      className="grow gap-4"
    >
      <TabsList
        variant="line"
        aria-label={t("detail.sectionsLabel")}
        className="min-h-10 w-full justify-start gap-4 overflow-x-auto rounded-none border-b border-border p-0"
      >
        {TABS.filter((tab) => permitted[tab]).map((tab) => (
          <TabsTrigger
            key={tab}
            value={tab}
            disabled={!form && tab !== "form"}
            className="flex-none"
          >
            {t(TAB_LABELS[tab])}
            {tab === "responses" && form && <ToReviewCount form={form} />}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent
        value={activeTab}
        // Responses fill the window. The other tabs are as tall as they are.
        className={
          activeTab === "responses"
            ? "flex flex-col"
            : "grid content-start gap-4"
        }
      >
        {!form || activeTab === "form" ? (
          questions
        ) : activeTab === "responses" ? (
          <ResponsesTab form={form} csrf={csrf} />
        ) : activeTab === "views" ? (
          <ViewsEditor form={form} csrf={csrf} />
        ) : activeTab === "outputs" ? (
          <OutputsPanel form={form} csrf={csrf} canManage={canManage} />
        ) : (
          <SettingsTab form={form} csrf={csrf} />
        )}
      </TabsContent>
    </Tabs>
  );
}

/** How many responses wait for the caller. Nothing while there are none. */
function ToReviewCount({ form }: { form: FormDataSource }) {
  const { t } = usePluginTranslation("forms", en);
  const locale = useFormatLocale();
  const states = reviewStates(form.workflow);
  const { data } = useQuery({
    queryKey: ["form-records", form.id, "to-review"],
    queryFn: () => formsApi.listFormRecords(form.id, { states, pageSize: 1 }),
    enabled: states.length > 0 && canReviewForm(form.grantedCapabilities),
  });
  if (!data?.total) return null;
  return (
    <Badge
      variant="secondary"
      aria-label={t("responses.toReviewCount", { count: data.total })}
    >
      {data.total.toLocaleString(locale)}
    </Badge>
  );
}
