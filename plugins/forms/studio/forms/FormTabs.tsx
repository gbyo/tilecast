import { useEffect, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { usePluginTranslation } from "@tilecast/studio";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@tilecast/studio/ui/tabs";
import en from "../locales/en.json";
import type { FormDataSource } from "../types";
import { AccessPanel } from "./AccessPanel";
import { canManageForm, canViewResponses } from "./capabilities";
import { OutputsPanel } from "./OutputsPanel";
import { ResponsesTab } from "./ResponsesTab";
import { ViewsEditor } from "./ViewsEditor";
import { WorkflowEditor } from "./WorkflowEditor";

const TAB_LABELS = {
  form: "detail.tabs.form",
  responses: "detail.tabs.responses",
  workflow: "detail.tabs.workflow",
  views: "detail.tabs.views",
  outputs: "detail.tabs.outputs",
  access: "detail.tabs.access",
} as const;

type TabValue = keyof typeof TAB_LABELS;

const TABS = Object.keys(TAB_LABELS) as TabValue[];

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
    workflow: canManage,
    views: canManage,
    outputs: canViewAll,
    access: canManage,
  };

  const recordParam = searchParams.get("record");
  const tabParam = searchParams.get("tab");
  const requested = recordParam && canViewAll ? "responses" : tabParam;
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

  const openTab = (tab: TabValue, record?: string | null) => {
    if (!form) return;
    const next = new URLSearchParams({ tab });
    if (record) next.set("record", record);
    // The page that created this form has no other tabs of its own.
    void navigate(`/plugins/forms/${form.id}?${next}`, { replace: true });
  };

  return (
    <Tabs
      value={activeTab}
      onValueChange={(value) => openTab(value as TabValue)}
      className="grid min-w-0 gap-4"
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
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={activeTab} className="grid min-w-0 gap-4">
        {!form || activeTab === "form" ? (
          questions
        ) : activeTab === "responses" ? (
          <ResponsesTab
            form={form}
            csrf={csrf}
            selectedRecordId={recordParam}
            onSelectRecord={(record) => openTab("responses", record)}
          />
        ) : activeTab === "workflow" ? (
          <WorkflowEditor form={form} csrf={csrf} />
        ) : activeTab === "views" ? (
          <ViewsEditor form={form} csrf={csrf} />
        ) : activeTab === "outputs" ? (
          <OutputsPanel form={form} csrf={csrf} canManage={canManage} />
        ) : (
          <AccessPanel form={form} csrf={csrf} />
        )}
      </TabsContent>
    </Tabs>
  );
}
