import type { WidgetDataDocument } from "@tilecast/widget-sdk";
import { useQuery } from "@tanstack/react-query";
import { Pointer, TriangleAlert } from "lucide-react";
import { layoutQueries } from "../data/layouts";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  formatStudioTitle,
  useDocumentTitle,
} from "../navigation/documentTitle";
import { useTranslation } from "react-i18next";
import { Navigate, useLocation, useParams } from "react-router";
import { useAuth } from "../auth/AuthProvider";
import { DateInput } from "../components/date-picker";
import { LayoutPreviewCanvas } from "../components/layout-editor/LayoutPreviewCanvas";
import {
  useHasRecord,
  useLinkedRecords,
} from "../components/layout-editor/recordLinks";
import {
  usePreviewPage,
  type ShownPage,
} from "../components/layout-editor/usePreviewPage";
import { useHiddenGroups } from "../components/layout-editor/useHiddenGroups";
import { useVisitorSession } from "../components/layout-editor/useVisitorSession";
import { sampleItems } from "../components/layout-editor/sourceRecords";
import { VisitorLayer } from "../components/layout-editor/VisitorLayer";
import { VisitorWidgets } from "../components/layout-editor/visitorWidgets";
import { isTapControl } from "../components/layout-editor/tapActions";
import { Button } from "../components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Toggle } from "../components/ui/toggle";
import type { Layout, LayoutDocument, LayoutPlacement } from "../api/types";
import { NativePresentationContext } from "../native-presentation/presentationContext";
import { useOrganizationRegionalProfile } from "../settings/regionalProfile";
import { PlaylistPreviewPage } from "./PlaylistPreviewPage";
import { localDateInputValue } from "../lib/dateTime";
import {
  useNativePresentation,
  usePresentationChrome,
} from "../native-presentation/presentationContext";

function PreviewStatus({ children }: { children: string }) {
  return (
    <main className="fixed inset-0 grid min-h-screen place-items-center bg-[#101418] text-white">
      {children}
    </main>
  );
}

export function LayoutPreviewPage() {
  const { t } = useTranslation("layouts");
  const { id = "" } = useParams();
  const location = useLocation();
  const auth = useAuth();
  const authenticated = Boolean(auth.status?.authenticated);
  const presentation = useNativePresentation();
  const query = useQuery({
    ...layoutQueries.detail(id),
    enabled: Boolean(id) && authenticated,
  });
  // In a native presentation the sheet's header carries the name and Close.
  usePresentationChrome({
    header: query.data
      ? {
          title: t("editor.previewTitle", { name: query.data.name }),
          navigation: "close",
          navigationLabel: t("editor.previewClose"),
        }
      : undefined,
    size: "full",
  });
  useDocumentTitle(
    presentation
      ? undefined
      : formatStudioTitle(
          query.data
            ? t("editor.previewTitle", { name: query.data.name })
            : t("library.title"),
        ),
  );

  if (auth.isLoading)
    return <PreviewStatus>{t("editor.previewLoading")}</PreviewStatus>;
  if (!authenticated) {
    const returnTo = location.pathname + location.search + location.hash;
    return (
      <Navigate
        to={
          auth.status?.setupRequired
            ? "/setup"
            : "/login?returnTo=" + encodeURIComponent(returnTo)
        }
        replace
      />
    );
  }
  if (query.isLoading)
    return <PreviewStatus>{t("editor.previewLoading")}</PreviewStatus>;
  if (query.isError || !query.data)
    return (
      <PreviewStatus>
        {t("editor.previewUnavailable", { count: 1 })}
      </PreviewStatus>
    );
  return <LayoutPreview key={query.data.id} layout={query.data} />;
}

/** The Layout with the visitor session of a Player. */
function LayoutPreview({ layout }: { layout: Layout }) {
  const { t } = useTranslation("layouts");
  const location = useLocation();
  const presentation = useNativePresentation();
  const { locale = "en" } = useOrganizationRegionalProfile();
  const [tapAreas, setTapAreas] = useState(false);
  const [sampleId, setSampleId] = useState<string>();
  const requestedDate = new URLSearchParams(location.search).get("date");
  const [previewDate, setPreviewDate] = useState(() =>
    requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
      ? requestedDate
      : localDateInputValue(),
  );
  const hasRecord = useHasRecord(previewDate);
  const session = useVisitorSession(layout.id, locale, hasRecord);
  const { wanted } = session;
  const page = usePreviewPage({
    startLayoutId: layout.id,
    wanted,
    date: previewDate,
  });
  const { shown, unavailable } = page;
  const hidden = useHiddenGroups(
    shown?.document,
    shown?.data,
    previewDate,
    shown?.page?.kind === "layout" ? shown.page.recordId : sampleId,
  );
  // A screen draws nothing for a hidden member, so nothing can be tapped there.
  const zones = useMemo(
    () =>
      page.zones.filter((zone) => !(zone.groupId && hidden.has(zone.groupId))),
    [page.zones, hidden],
  );
  useLinkedRecords(zones, previewDate);
  const { shown: presented, failed, widget } = session;
  useEffect(() => {
    if (!shown || shown.visit !== wanted.visit) return;
    presented(shown.document, zones);
    if (unavailable) failed();
  }, [shown, zones, wanted.visit, unavailable, presented, failed]);
  // Another visit to the same page gives its Widgets their view again.
  const visitorWidget = useCallback(
    (item: LayoutPlacement) => widget(item, zones),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [widget, zones, shown?.visit],
  );

  const layoutDocument = shown?.document ?? layout.draft;
  const { view } = session;
  const linked = shown?.page ?? null;
  // Without anything to tap, the preview leaves the content as it is.
  const interactive =
    view !== null || layout.draft.placements.some(isTapControl);
  const detailsSource = !linked && layoutDocument.interaction?.record;
  const samples = detailsSource
    ? sampleItems(
        shown?.data?.sources[detailsSource.dataSourceId]?.dataDocument as
          WidgetDataDocument | undefined,
      )
    : [];
  const layer = view && (
    <VisitorLayer
      canvas={layoutDocument.canvas}
      view={view}
      send={session.send}
      deliver={session.deliver}
      locale={locale}
      outlined={tapAreas}
    />
  );
  return (
    <main className="fixed inset-0 grid grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-[#101418]">
      <header
        // The visitor's keys are for the page, not for these controls.
        onKeyDown={(event) => event.stopPropagation()}
        className="flex min-w-0 flex-wrap items-center gap-2 border-b bg-background px-3 py-2 text-foreground sm:px-4"
      >
        <div className="flex min-w-0 flex-1 basis-full flex-wrap items-baseline gap-x-3 gap-y-1 sm:basis-auto">
          {!presentation && (
            <strong className="min-w-0 truncate" title={layout.name}>
              {layout.name}
            </strong>
          )}
          <span className="shrink-0 text-sm text-muted-foreground">
            {layoutDocument.canvas.width} × {layoutDocument.canvas.height}
          </span>
        </div>
        {interactive && (
          <Toggle
            variant="outline"
            pressed={tapAreas}
            onPressedChange={setTapAreas}
          >
            <Pointer aria-hidden="true" />
            {t("tap.showAreas")}
          </Toggle>
        )}
        {samples.length > 1 && (
          <SampleSelect
            samples={samples}
            value={sampleId ?? samples[0]?.value}
            onChange={setSampleId}
          />
        )}
        <DateInput
          id="layout-preview-date"
          aria-label={t("editor.previewDateLabel")}
          value={previewDate}
          onChange={setPreviewDate}
        />
        {!presentation && (
          <Button
            variant="secondary"
            className="ms-auto"
            onClick={() => window.close()}
          >
            {t("editor.previewClose")}
          </Button>
        )}
        {linked && (
          <LinkedPageStatus name={shown?.name} skipped={page.unpublished} />
        )}
        <DataStatus loading={page.loading} failures={page.failures} />
      </header>
      <div className="grid min-h-0 min-w-0 place-items-center overflow-hidden [container-type:size]">
        {shown && (
          <VisitorWidgets value={visitorWidget}>
            <PreviewStage
              key={shown.visit}
              shown={shown}
              canvas={layoutDocument.canvas}
              date={previewDate}
              sampleId={sampleId}
              onPlaylistEnd={session.playlistEnded}
            >
              {layer}
            </PreviewStage>
          </VisitorWidgets>
        )}
      </div>
    </main>
  );
}

/** The page itself, in a frame that fits the window. */
function PreviewStage({
  shown,
  canvas,
  date,
  sampleId,
  onPlaylistEnd,
  children,
}: {
  shown: ShownPage;
  /** The canvas of the Layout on screen, or of the one before a playlist. */
  canvas: LayoutDocument["canvas"];
  date: string;
  /** The item that a details page shows when no Widget opened it. */
  sampleId?: string;
  onPlaylistEnd: () => void;
  children: ReactNode;
}) {
  const { page, document } = shown;
  const style = {
    width: `min(90cqw, calc(90cqh * ${canvas.width / canvas.height}), 1280px)`,
  };
  if (document)
    return (
      <LayoutPreviewCanvas
        document={document}
        data={shown.data}
        previewDate={date}
        recordId={page?.kind === "layout" ? page.recordId : sampleId}
        style={style}
        entrances
      >
        {children}
      </LayoutPreviewCanvas>
    );
  return (
    <div
      className="layout-preview-frame bg-black"
      style={{ ...style, aspectRatio: `${canvas.width}/${canvas.height}` }}
    >
      {page?.kind === "playlist" && shown.name !== undefined && (
        <NativePresentationContext.Provider value={null}>
          <PlaylistPreviewPage
            publishedId={page.playlistId}
            onComplete={onPlaylistEnd}
          />
        </NativePresentationContext.Provider>
      )}
      {children}
    </div>
  );
}

function SampleSelect({
  samples,
  value,
  onChange,
}: {
  samples: { value: string; label: string }[];
  value?: string;
  onChange: (id: string) => void;
}) {
  const { t } = useTranslation("layouts");
  return (
    <Select
      items={samples}
      value={value}
      onValueChange={(next) => next && onChange(next)}
    >
      <SelectTrigger className="max-w-56" aria-label={t("details.sample")}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {samples.map((sample) => (
          <SelectItem key={sample.value} value={sample.value}>
            {sample.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const statusClass =
  "flex basis-full items-center gap-1.5 text-xs text-muted-foreground";

function LinkedPageStatus({
  name,
  skipped,
}: {
  name?: string;
  /** A Player does not have the page. */
  skipped: boolean;
}) {
  const { t } = useTranslation("layouts");
  if (!skipped)
    return (
      <div role="status" className={statusClass}>
        {name && t("tap.previewPage", { name })}
      </div>
    );
  return (
    <div role="status" className={statusClass}>
      <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
      {name ? t("tap.previewUnpublished", { name }) : t("tap.previewMissing")}
    </div>
  );
}

function DataStatus({
  loading,
  failures,
}: {
  loading: boolean;
  failures: number;
}) {
  const { t } = useTranslation("layouts");
  if (loading)
    return (
      <div role="status" className={statusClass}>
        {t("editor.previewLoading")}
      </div>
    );
  if (failures === 0) return null;
  return (
    <div role="status" className={statusClass}>
      <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
      {t("editor.previewUnavailable", { count: failures })}
    </div>
  );
}
