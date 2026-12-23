import type { WidgetDataDocument } from "@tilecast/widget-sdk";
import { useQuery } from "@tanstack/react-query";
import { Pointer, TriangleAlert } from "lucide-react";
import { layoutQueries } from "../data/layouts";
import { useCallback, useEffect, useMemo, useState } from "react";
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
  useLayoutPreviewData,
  type LayoutPreviewData,
} from "../components/layout-editor/layoutPreviewData";
import {
  useVisitorSession,
  visitorZones,
  type VisitPage,
} from "../components/layout-editor/useVisitorSession";
import { sampleItems } from "../components/layout-editor/sourceRecords";
import { VisitorLayer } from "../components/layout-editor/VisitorLayer";
import { VisitorWidgets } from "../components/layout-editor/visitorWidgets";
import {
  isTapControl,
  widgetInteractionOf,
} from "../components/layout-editor/tapActions";
import { Button } from "../components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Toggle } from "../components/ui/toggle";
import type { LayoutDocument, LayoutPlacement } from "../api/types";
import { contentQueries } from "../data/content";
import { playlistQueries } from "../data/playlists";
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

/** The page on screen. The one before it stays until this one can show. */
type Shown = VisitPage & {
  name?: string;
  /** Absent for a playlist, and for content that cannot be loaded. */
  document?: LayoutDocument;
  data?: LayoutPreviewData;
};

export function LayoutPreviewPage() {
  const { t } = useTranslation("layouts");
  const { id = "" } = useParams();
  const location = useLocation();
  const auth = useAuth();
  const presentation = useNativePresentation();
  const query = useQuery({
    ...layoutQueries.detail(id),
    enabled: Boolean(id && auth.status?.authenticated),
  });
  const { locale = "en" } = useOrganizationRegionalProfile();
  const [tapAreas, setTapAreas] = useState(false);
  const [sampleId, setSampleId] = useState<string>();
  const session = useVisitorSession(id, locale);
  const { wanted } = session;
  const page = wanted.page ?? { kind: "layout" as const, layoutId: id };
  const pageLayoutId = page.kind === "layout" ? page.layoutId : "";
  const pageLayout = useQuery({
    ...layoutQueries.detail(pageLayoutId),
    enabled: Boolean(pageLayoutId && auth.status?.authenticated),
  });
  const pagePlaylistId = page.kind === "playlist" ? page.playlistId : "";
  const pagePlaylist = useQuery({
    ...playlistQueries.published(pagePlaylistId),
    enabled: Boolean(pagePlaylistId && auth.status?.authenticated),
    retry: false,
  });
  const usesWidgets = pageLayout.data?.draft.placements.some(
    (item) => item.widgetInput,
  );
  const definitions = useQuery({
    ...contentQueries.definitions(),
    enabled: Boolean(usesWidgets && auth.status?.authenticated),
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
  const requestedDate = new URLSearchParams(location.search).get("date");
  const [previewDate, setPreviewDate] = useState(() =>
    requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
      ? requestedDate
      : localDateInputValue(),
  );
  const previewQuery = useLayoutPreviewData(
    pageLayout.data?.draft,
    previewDate,
  );
  const previewLoading = previewQuery.isLoading;
  const failures = previewQuery.isError
    ? 1
    : (previewQuery.data?.failures ?? 0);
  const wantedPage = pageLayoutId ? pageLayout : pagePlaylist;
  const [shown, setShown] = useState<Shown>();
  const ready =
    wantedPage.isError ||
    (wantedPage.data &&
      !(usesWidgets && definitions.isLoading) &&
      // The first page fills in while its data loads.
      (!pageLayoutId || !previewLoading || !shown));
  if (ready) {
    const next: Shown = {
      ...wanted,
      name: wantedPage.data?.name,
      document: pageLayoutId ? pageLayout.data?.draft : undefined,
      data: previewQuery.data,
    };
    if (
      shown?.visit !== next.visit ||
      shown.document !== next.document ||
      shown.name !== next.name ||
      (next.data && shown.data !== next.data)
    )
      setShown(next);
  }

  const zones = useMemo(() => {
    const widgets = new Map(
      shown?.data?.assets.map((asset) => [asset.id, asset]),
    );
    return shown?.document
      ? visitorZones(shown.document, (item) =>
          widgetInteractionOf(
            definitions.data,
            widgets.get(item.widgetId ?? ""),
          ),
        )
      : [];
  }, [shown?.document, shown?.data, definitions.data]);
  const { shown: presented, failed, widget } = session;
  const unavailable = wantedPage.isError;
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
  if (!auth.status?.authenticated) {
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

  const layoutDocument = shown?.document ?? query.data.draft;
  const { view } = session;
  const linked = shown?.page ?? null;
  // Without anything to tap, the preview leaves the content as it is.
  const interactive =
    view !== null || query.data.draft.placements.some(isTapControl);
  const detailsSource = !linked && layoutDocument.interaction?.record;
  const samples = detailsSource
    ? sampleItems(
        shown?.data?.sources[detailsSource.dataSourceId]?.dataDocument as
          WidgetDataDocument | undefined,
      )
    : [];
  const skipped =
    linked !== null &&
    (linked.kind === "layout"
      ? pageLayout.isError || pageLayout.data?.publishedRevision == null
      : pagePlaylist.isError) &&
    !wantedPage.isLoading;
  const frameStyle = {
    width: `min(90cqw, calc(90cqh * ${layoutDocument.canvas.width / layoutDocument.canvas.height}), 1280px)`,
  };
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
            <strong className="min-w-0 truncate" title={query.data.name}>
              {query.data.name}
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
          <Select
            items={samples}
            value={sampleId ?? samples[0]?.value}
            onValueChange={(next) => next && setSampleId(next)}
          >
            <SelectTrigger
              className="max-w-56"
              aria-label={t("details.sample")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {samples.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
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
          <div
            role="status"
            className="flex basis-full items-center gap-1.5 text-xs text-muted-foreground"
          >
            {skipped ? (
              <>
                <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
                {shown?.name
                  ? t("tap.previewUnpublished", { name: shown.name })
                  : t("tap.previewMissing")}
              </>
            ) : (
              shown?.name && t("tap.previewPage", { name: shown.name })
            )}
          </div>
        )}
        {(previewLoading || failures > 0) && (
          <div
            role="status"
            className="flex basis-full items-center gap-1.5 text-xs text-muted-foreground"
          >
            {previewLoading ? (
              t("editor.previewLoading")
            ) : (
              <>
                <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
                {t("editor.previewUnavailable", { count: failures })}
              </>
            )}
          </div>
        )}
      </header>
      <div className="grid min-h-0 min-w-0 place-items-center overflow-hidden [container-type:size]">
        {!shown ? null : shown.document ? (
          <VisitorWidgets value={visitorWidget}>
            <LayoutPreviewCanvas
              key={shown.visit}
              document={shown.document}
              data={shown.data}
              previewDate={previewDate}
              recordId={linked?.kind === "layout" ? linked.recordId : sampleId}
              style={frameStyle}
            >
              {layer}
            </LayoutPreviewCanvas>
          </VisitorWidgets>
        ) : (
          <div
            key={shown.visit}
            className="layout-preview-frame bg-black"
            style={{
              ...frameStyle,
              aspectRatio: `${layoutDocument.canvas.width}/${layoutDocument.canvas.height}`,
            }}
          >
            {linked?.kind === "playlist" && shown.name !== undefined && (
              <NativePresentationContext.Provider value={null}>
                <PlaylistPreviewPage
                  publishedId={linked.playlistId}
                  onComplete={session.playlistEnded}
                />
              </NativePresentationContext.Provider>
            )}
            {layer}
          </div>
        )}
      </div>
    </main>
  );
}
