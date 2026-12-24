/**
 * The frame every Data Source editor shares: its data beside its settings,
 * with the name, save state, and actions in the Studio header.
 *
 * On its own route the data and settings are a resizable split, or two tabs
 * when there is no room for both. Inside an overlay (connecting data from a
 * Widget or a Layout) they are one column with Save below them. Only one
 * arrangement is mounted, so no control exists twice.
 */
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { DataSourceDefinition } from "../../api/types";
import {
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../components/studio/StudioCollapsible";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "../../components/ui/resizable";
import { Spinner } from "../../components/ui/spinner";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../components/ui/tabs";
import { Textarea } from "../../components/ui/textarea";
import { useDesktopLayout } from "../../hooks/use-desktop-layout";
import { useSaveShortcut } from "../../hooks/use-save-shortcut";
import { useSavedPanelSize } from "../../hooks/use-saved-panel-size";
import { apiErrorMessage } from "../../i18n";
import { useNavigationWarning } from "../../settings/useNavigationWarning";
import {
  localizedSetup,
  providerLabel,
  sourceIcon,
} from "../dataSourceProviderMeta";
import { DataSourceEditorHeader } from "./DataSourceEditorHeader";
import type { DataSourceSession } from "./useDataSourceDraft";

const SETTINGS_SIZE_KEY = "tilecast.dataSourceEditor.settingsSize";

// The Server's limits.
const MAX_NAME_LENGTH = 180;
const MAX_DESCRIPTION_LENGTH = 2000;

type WorkspaceProps = {
  session: DataSourceSession;
  definition?: DataSourceDefinition;
  /** Whether a setting is missing or invalid, so saving would fail. */
  saveBlocked?: boolean;
  /** The records: a preview of them, or the table where they are entered. */
  data?: ReactNode;
  /** Whether the data is what an author enters, rather than its result. */
  dataEntry?: boolean;
  /** The provider's own settings, below the shared name. */
  children: ReactNode;
  /** Settings that work as they are for most sources, folded away. */
  moreOptions?: ReactNode;
  /** Whether one of them is in use, so the fold starts open. */
  moreOptionsInUse?: boolean;
};

export function DataSourceWorkspace({
  session,
  definition,
  saveBlocked = false,
  data,
  dataEntry = false,
  children,
  moreOptions,
  moreOptionsInUse = false,
}: WorkspaceProps) {
  const nameRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState("setup");
  const [nameRequired, setNameRequired] = useState(false);
  // Counts requests to focus the name. The Setup tab may have to appear
  // first, so focus moves after the render that shows it.
  const [nameFocus, setNameFocus] = useState(0);
  useEffect(() => {
    if (nameFocus > 0) nameRef.current?.focus();
  }, [nameFocus]);
  const focusName = () => {
    setTab("setup");
    setNameFocus((current) => current + 1);
  };

  const { edited, onEditedChange } = session;
  useEffect(() => {
    onEditedChange?.(edited);
  }, [edited, onEditedChange]);

  const canSave =
    !session.readOnly && session.dirty && !session.saving && !saveBlocked;
  const save = () => {
    if (!canSave) return;
    if (!session.name.trim()) {
      setNameRequired(true);
      focusName();
      return;
    }
    session.save();
  };

  const settings = (
    <Fragment key={session.epoch}>
      <DataSourceDetails
        session={session}
        definition={definition}
        nameRef={nameRef}
        nameMissing={nameRequired && !session.name.trim()}
      />
      {!session.page && dataEntry && data}
      {children}
      <MoreOptions session={session} defaultOpen={moreOptionsInUse}>
        {moreOptions}
      </MoreOptions>
      {!session.page && !dataEntry && data}
    </Fragment>
  );

  if (!session.page)
    return (
      <EmbeddedEditor session={session} canSave={canSave} onSave={save}>
        {settings}
      </EmbeddedEditor>
    );
  return (
    <EditorPage
      session={session}
      definition={definition}
      canSave={canSave}
      onSave={save}
      onRename={focusName}
      tab={tab}
      onTabChange={setTab}
      settings={settings}
      data={data && <Fragment key={session.epoch}>{data}</Fragment>}
    />
  );
}

function EditorPage({
  session,
  definition,
  canSave,
  onSave,
  onRename,
  tab,
  onTabChange,
  settings,
  data,
}: {
  session: DataSourceSession;
  definition?: DataSourceDefinition;
  canSave: boolean;
  onSave: () => void;
  onRename: () => void;
  tab: string;
  onTabChange: (tab: string) => void;
  settings: ReactNode;
  data: ReactNode;
}) {
  const { t } = useTranslation(["content", "common"]);
  const desktop = useDesktopLayout();
  const [settingsSize, saveSettingsSize] = useSavedPanelSize(
    SETTINGS_SIZE_KEY,
    { fallback: 40, min: 30, max: 60 },
  );
  useSaveShortcut(onSave, session.readOnly);
  const type = typeLabel(session, definition, t);
  const displayName =
    session.name.trim() || t("dataSources.editor.newName", { name: type });
  const navigationDialog = useNavigationWarning({
    dirty: session.edited,
    title: t("dataSources.editor.discard.title"),
    body: t("dataSources.editor.discard.body", { name: displayName }),
    cancel: t("dataSources.editor.discard.keepEditing"),
    shouldBlock: session.shouldWarn,
  });
  const settingsPane = (
    <div className="@container h-full overflow-y-auto">
      <div className="mx-auto grid w-full max-w-3xl gap-5 p-4 @xl:p-6">
        {settings}
      </div>
    </div>
  );
  const dataPane = data && (
    <div className="@container h-full overflow-y-auto">
      <div className="grid gap-5 p-4 @xl:p-6">{data}</div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <h1 className="sr-only">
        {t("dataSources.editor.heading", { name: displayName, type })}
      </h1>
      <DataSourceEditorHeader
        session={session}
        displayName={displayName}
        canSave={canSave}
        onSave={onSave}
        onRename={onRename}
      />
      {session.saveError && (
        <Alert
          variant="destructive"
          className="shrink-0 rounded-none border-x-0 border-t-0"
        >
          <AlertTitle>{t("dataSources.editor.status.failed")}</AlertTitle>
          <AlertDescription>
            {apiErrorMessage(session.saveError)}
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canSave}
              onClick={onSave}
            >
              {t("common:actions.retry")}
            </Button>
          </AlertAction>
        </Alert>
      )}
      {!dataPane ? (
        <section
          aria-label={t("dataSources.editor.settings")}
          className="min-h-0 flex-1"
        >
          {settingsPane}
        </section>
      ) : desktop ? (
        <ResizablePanelGroup
          orientation="horizontal"
          className="min-h-0 flex-1"
          onLayoutChanged={(layout) => {
            const size = layout["data-source-settings"];
            if (size) saveSettingsSize(size);
          }}
        >
          <ResizablePanel id="data-source-data" minSize="40%">
            <section
              aria-label={t("dataSources.editor.data")}
              className="h-full min-h-0"
            >
              {dataPane}
            </section>
          </ResizablePanel>
          <ResizableHandle
            withHandle
            aria-label={t("dataSources.editor.resize")}
          />
          <ResizablePanel
            id="data-source-settings"
            defaultSize={`${settingsSize}%`}
            minSize="30%"
            maxSize="60%"
          >
            <section
              aria-label={t("dataSources.editor.settings")}
              className="h-full min-h-0"
            >
              {settingsPane}
            </section>
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : (
        <Tabs
          value={tab}
          onValueChange={(next) => onTabChange(String(next))}
          className="min-h-0 flex-1 gap-0"
        >
          <div className="shrink-0 border-b border-border px-4 py-2">
            <TabsList className="w-full sm:w-fit">
              <TabsTrigger value="setup">
                {t("dataSources.editor.setup")}
              </TabsTrigger>
              <TabsTrigger value="data">
                {t("dataSources.editor.data")}
              </TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="setup" keepMounted className="min-h-0">
            {settingsPane}
          </TabsContent>
          <TabsContent value="data" keepMounted className="min-h-0">
            {dataPane}
          </TabsContent>
        </Tabs>
      )}
      {navigationDialog}
    </div>
  );
}

function EmbeddedEditor({
  session,
  canSave,
  onSave,
  children,
}: {
  session: DataSourceSession;
  canSave: boolean;
  onSave: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation(["content", "common"]);
  return (
    <div className="@container grid min-w-0 gap-5">
      {children}
      {session.saveError && (
        <Alert variant="destructive">
          <AlertDescription>
            {apiErrorMessage(session.saveError)}
          </AlertDescription>
        </Alert>
      )}
      {!session.readOnly && (
        // The overlay pads its scroller, so the bar also covers the strip below it.
        <footer className="sticky bottom-0 z-10 border-t border-border bg-popover py-3 after:absolute after:inset-x-0 after:top-full after:h-6 after:bg-popover">
          <Button
            type="button"
            disabled={!canSave}
            aria-busy={session.saving || undefined}
            onClick={onSave}
          >
            {session.saving && <Spinner aria-hidden="true" />}
            {session.saving
              ? t("common:actions.saving")
              : t("dataSources.editor.save")}
          </Button>
        </footer>
      )}
    </div>
  );
}

function typeLabel(
  session: DataSourceSession,
  definition: DataSourceDefinition | undefined,
  t: Parameters<typeof providerLabel>[1],
) {
  return definition?.name ?? providerLabel(session.provider, t);
}

/** What this Data Source is, and the name every one has. */
function DataSourceDetails({
  session,
  definition,
  nameRef,
  nameMissing,
}: {
  session: DataSourceSession;
  definition?: DataSourceDefinition;
  nameRef: React.RefObject<HTMLInputElement | null>;
  nameMissing: boolean;
}) {
  const { t } = useTranslation(["content", "common"]);
  const locked = session.readOnly || (session.isNew && session.saving);
  const setup = localizedSetup(session.provider, definition);
  return (
    <>
      <div className="flex items-start gap-3">
        <span className="shrink-0 text-muted-foreground" aria-hidden="true">
          {sourceIcon(session.provider, definition, 20)}
        </span>
        <div className="grid min-w-0 gap-1">
          {/* An overlay already names the type in its title. */}
          {session.page && (
            <h2 className="text-sm font-medium">
              {typeLabel(session, definition, t)}
            </h2>
          )}
          <p className="text-sm text-muted-foreground">{setup.description}</p>
        </div>
      </div>
      {session.isNew && <SetupHelp steps={setup.steps} tip={setup.tip} />}
      <Field data-invalid={nameMissing || undefined}>
        <FieldLabel htmlFor="data-source-name">
          {t("dataSources.editor.name")}
        </FieldLabel>
        <Input
          ref={nameRef}
          id="data-source-name"
          value={session.name}
          disabled={locked}
          maxLength={MAX_NAME_LENGTH}
          aria-invalid={nameMissing || undefined}
          aria-describedby={nameMissing ? "data-source-name-error" : undefined}
          onChange={(event) => session.setName(event.target.value)}
        />
        {nameMissing && (
          <FieldError id="data-source-name-error">
            {t("dataSources.editor.nameRequired")}
          </FieldError>
        )}
      </Field>
    </>
  );
}

/** The settings most sources never change, with the notes for colleagues. */
function MoreOptions({
  session,
  defaultOpen,
  children,
}: {
  session: DataSourceSession;
  defaultOpen: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation("content");
  const locked = session.readOnly || (session.isNew && session.saving);
  return (
    <Collapsible
      defaultOpen={defaultOpen}
      className="border-t border-border pt-3"
    >
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg py-2 text-start text-base font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 any-pointer-coarse:min-h-11">
        {t("dataSources.editor.moreOptions")}
        <CollapsibleChevron size={16} className="text-muted-foreground" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="grid gap-4 pt-2">
          {children}
          <Field>
            <FieldLabel htmlFor="data-source-description">
              {t("dataSources.editor.description")}
            </FieldLabel>
            <Textarea
              id="data-source-description"
              value={session.description}
              disabled={locked}
              maxLength={MAX_DESCRIPTION_LENGTH}
              rows={2}
              aria-describedby="data-source-description-hint"
              onChange={(event) => session.setDescription(event.target.value)}
            />
            <FieldDescription id="data-source-description-hint">
              {t("dataSources.editor.descriptionHint")}
            </FieldDescription>
          </Field>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function SetupHelp({ steps, tip }: { steps: string[]; tip: string }) {
  const { t } = useTranslation("content");
  if (steps.length === 0 && !tip) return null;
  return (
    <Collapsible className="rounded-lg border">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-start text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 any-pointer-coarse:min-h-11">
        {t("dataSources.editor.setupHelp")}
        <CollapsibleChevron size={16} className="text-muted-foreground" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="grid gap-2 px-3 pb-3 text-sm text-muted-foreground">
          {steps.length > 0 && (
            <ol className="grid list-decimal gap-1 ps-5">
              {steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          )}
          {tip && <p>{tip}</p>}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
