/**
 * The editor's controls in the shared Studio header: Back, what uses the
 * Data Source, the save state, Save, and its other actions.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Users } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { api } from "../../api/client";
import type { DataSourceDetail } from "../../api/types";
import { useCapabilities } from "../../auth/capabilities";
import { useConfirm } from "../../components/ConfirmDialog";
import { EditorSidePanel } from "../../components/content/widget-editor/EditorSidePanel";
import { useNarrowHeader } from "../../components/content/widget-editor/header/useNarrowHeader";
import {
  ActionMenuButton,
  type StudioAction,
} from "../../components/studio/ActionMenu";
import {
  EditorHeaderPortal,
  useEditorHeaderRename,
  useEditorHeaderTitle,
} from "../../components/studio/EditorHeaderSlots";
import { EditorSaveStatus } from "../../components/studio/EditorSaveStatus";
import { Button } from "../../components/ui/button";
import { Kbd } from "../../components/ui/kbd";
import { Separator } from "../../components/ui/separator";
import { Spinner } from "../../components/ui/spinner";
import { toast } from "../../components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../../components/ui/tooltip";
import { usePhoneLayout } from "../../hooks/use-phone-layout";
import { shortcutLabel } from "../../hooks/use-save-shortcut";
import { apiErrorMessage } from "../../i18n";
import { UsedByPanel } from "../UsedByPanel";
import type { DataSourceSession } from "./useDataSourceDraft";

type HeaderProps = {
  session: DataSourceSession;
  displayName: string;
  canSave: boolean;
  onSave: () => void;
  onRename: () => void;
};

export function DataSourceEditorHeader({
  session,
  displayName,
  canSave,
  onSave,
  onRename,
}: HeaderProps) {
  const { t } = useTranslation(["content", "common"]);
  const phone = usePhoneLayout();
  const narrowHeader = useNarrowHeader();
  const compact = phone || narrowHeader;
  const [usageOpen, setUsageOpen] = useState(false);
  const dataSource = session.dataSource;
  const usage =
    (dataSource?.widgetUsage.length ?? 0) +
    (dataSource?.bindingUsage.length ?? 0);
  const usageLabel =
    usage > 0
      ? t("dataSources.editor.usage.button", { count: usage })
      : t("dataSources.editor.usage.unused");
  const actions = useHeaderActions(session, {
    compact,
    usageLabel,
    onUsage: () => setUsageOpen(true),
  });
  useEditorHeaderTitle(displayName);
  const backLabel = t("dataSources.detail.backButton");

  return (
    <>
      {!session.readOnly && <HeaderRename onRename={onRename} />}
      <EditorHeaderPortal
        back={
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={backLabel}
                  onClick={session.onClose}
                />
              }
            >
              <ArrowLeft aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent>{backLabel}</TooltipContent>
          </Tooltip>
        }
        right={
          <div className="flex shrink-0 items-center gap-2 max-[360px]:gap-1">
            {dataSource && !compact && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-haspopup="dialog"
                  onClick={() => setUsageOpen(true)}
                >
                  <Users aria-hidden="true" />
                  {usageLabel}
                </Button>
                <Separator
                  orientation="vertical"
                  className="h-4 data-vertical:self-center"
                />
              </>
            )}
            <HeaderStatus
              session={session}
              compact={compact}
              canSave={canSave}
              onSave={onSave}
            />
            {actions.sections.some((section) => section.actions.length > 0) && (
              <ActionMenuButton
                label={t("dataSources.editor.actions")}
                variant="ghost"
                size="icon-sm"
                actions={actions.sections}
              />
            )}
          </div>
        }
      />
      {dataSource && (
        <DataSourceUsagePanel
          dataSource={dataSource}
          open={usageOpen}
          onOpenChange={setUsageOpen}
        />
      )}
      {actions.dialog}
    </>
  );
}

function HeaderRename({ onRename }: { onRename: () => void }) {
  useEditorHeaderRename(onRename);
  return null;
}

/** The save state and the Save button, or the view-only note. */
function HeaderStatus({
  session,
  compact,
  canSave,
  onSave,
}: {
  session: DataSourceSession;
  compact: boolean;
  canSave: boolean;
  onSave: () => void;
}) {
  const { t } = useTranslation("content");
  const labels = {
    saved: t("dataSources.editor.status.saved"),
    unsaved: session.isNew
      ? t("dataSources.editor.status.notSaved")
      : t("dataSources.editor.status.unsaved"),
    saving: t("dataSources.editor.status.saving"),
    error: t("dataSources.editor.status.failed"),
    readOnly: t("dataSources.editor.status.viewOnly"),
  };
  if (session.readOnly)
    return (
      <EditorSaveStatus state="readOnly" compact={compact} labels={labels} />
    );
  const state = session.saving
    ? "saving"
    : session.saveError
      ? "error"
      : session.dirty
        ? "unsaved"
        : "saved";
  const saveLabel = compact
    ? t("dataSources.editor.saveShort")
    : session.isNew
      ? t("dataSources.editor.save")
      : t("dataSources.editor.saveChanges");
  return (
    <>
      <EditorSaveStatus state={state} compact={compact} labels={labels} />
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="sm"
              disabled={!canSave}
              aria-busy={session.saving || undefined}
              aria-keyshortcuts="Control+S Meta+S"
              onClick={onSave}
            />
          }
        >
          {session.saving && <Spinner aria-hidden="true" />}
          {saveLabel}
        </TooltipTrigger>
        <TooltipContent>
          {saveLabel} <Kbd>{shortcutLabel()}</Kbd>
        </TooltipContent>
      </Tooltip>
    </>
  );
}

/** What the overflow menu offers, and the operations behind it. */
function useHeaderActions(
  session: DataSourceSession,
  {
    compact,
    usageLabel,
    onUsage,
  }: { compact: boolean; usageLabel: string; onUsage: () => void },
) {
  const { t } = useTranslation(["content", "common"]);
  const { can } = useCapabilities();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const { dataSource, csrf } = session;
  const failed = (error: Error) =>
    toast.add({
      title: t("dataSources.list.actionError"),
      description: apiErrorMessage(error),
      type: "error",
    });
  const duplicate = useMutation({
    mutationFn: (id: string) => api.duplicateDataSource(id, csrf),
    onSuccess: (copy) => {
      toast.add({ title: t("dataSources.duplicated"), type: "success" });
      void queryClient.invalidateQueries({ queryKey: ["data-sources"] });
      void navigate(`/data-sources/${copy.id}`);
    },
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteDataSource(id, csrf),
    onSuccess: () => {
      toast.add({ title: t("dataSources.deleteSuccess"), type: "success" });
      void queryClient.invalidateQueries({ queryKey: ["data-sources"] });
      session.finish();
      session.onClose();
    },
    onError: failed,
  });
  const requestDelete = async (source: DataSourceDetail) => {
    const confirmed = await confirm({
      title: t("dataSources.list.deleteTitle", { name: source.name }),
      body: t("dataSources.list.deleteDescription"),
      action: t("common:actions.delete"),
      destructive: true,
    });
    if (confirmed) remove.mutate(source.id);
  };

  const primary: StudioAction[] = [];
  const draft: StudioAction[] = [];
  const destructive: StudioAction[] = [];
  if (dataSource && can("widget.edit"))
    primary.push({
      id: "use-in-widget",
      label: t("dataSources.editor.useInWidget"),
      onSelect: () => {
        const query = new URLSearchParams({
          by: "data-source",
          source: dataSource.id,
          returnTo: `/data-sources/${dataSource.id}`,
        });
        void navigate(`/widgets/new?${query.toString()}`);
      },
    });
  if (dataSource && compact)
    primary.push({ id: "usage", label: usageLabel, onSelect: onUsage });
  if (dataSource && !session.readOnly)
    primary.push({
      id: "duplicate",
      label: t("dataSources.list.duplicateAction"),
      icon: "duplicate",
      disabled: duplicate.isPending,
      onSelect: () => duplicate.mutate(dataSource.id),
    });
  if (session.edited)
    draft.push({
      id: "discard",
      label: t("dataSources.editor.discard.action"),
      icon: "restore",
      disabled: session.saving,
      onSelect: session.discard,
    });
  if (dataSource && !session.readOnly && can("datasource.manage"))
    destructive.push({
      id: "delete",
      label: t("common:actions.delete"),
      icon: "delete",
      role: "destructive",
      disabled: remove.isPending,
      onSelect: () => void requestDelete(dataSource),
    });
  return {
    sections: [
      { actions: primary },
      { actions: draft },
      { actions: destructive },
    ],
    dialog,
  };
}

/** Everything that reads this Data Source, so a save has no surprises. */
function DataSourceUsagePanel({
  dataSource,
  open,
  onOpenChange,
}: {
  dataSource: DataSourceDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("content");
  return (
    <EditorSidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={t("dataSources.editor.usage.title")}
      description={t("dataSources.editor.usage.description")}
    >
      <UsedByPanel
        emptyMessage={t("dataSources.detail.usedByEmpty")}
        groups={[
          {
            label: t("dataSources.detail.usedByWidgets"),
            items: dataSource.widgetUsage,
            to: (id) => `/widgets/${id}`,
          },
          {
            label: t("dataSources.detail.usedByBindings"),
            // A Layout may bind several fields of one source, so the field
            // is the hint and the Layout is what the entry links to.
            items: dataSource.bindingUsage.map((usage) => ({
              id: usage.layoutId,
              name: usage.layoutName,
              hint: usage.field,
            })),
            to: (id) => `/layouts/${id}`,
          },
        ]}
      />
    </EditorSidePanel>
  );
}
