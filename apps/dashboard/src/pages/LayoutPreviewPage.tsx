import { useQuery } from "@tanstack/react-query";
import { Pointer, TriangleAlert } from "lucide-react";
import { layoutQueries } from "../data/layouts";
import { useState } from "react";
import {
  formatStudioTitle,
  useDocumentTitle,
} from "../navigation/documentTitle";
import { useTranslation } from "react-i18next";
import { Navigate, useLocation, useParams } from "react-router";
import { useAuth } from "../auth/AuthProvider";
import { interactionText } from "@tilecast/player-runtime/interaction-text";
import { resolveWayBackCorner } from "@tilecast/presentation-model";
import { DateInput } from "../components/date-picker";
import { LayoutPreviewCanvas } from "../components/layout-editor/LayoutPreviewCanvas";
import { useLayoutPreviewData } from "../components/layout-editor/layoutPreviewData";
import {
  StillThere,
  TapPreviewLayer,
  VisitorMessage,
  WayBack,
} from "../components/layout-editor/TapPreviewLayer";
import {
  offeredOnPage,
  tapActionOf,
} from "../components/layout-editor/tapActions";
import { useTapSession } from "../components/layout-editor/useTapSession";
import { Button } from "../components/ui/button";
import { Toggle } from "../components/ui/toggle";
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
  const visitorText = interactionText(locale);
  const [tapAreas, setTapAreas] = useState(false);
  const session = useTapSession(id, query.data?.draft.interaction);
  const page = session.page ?? { kind: "layout" as const, layoutId: id };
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

  const shownPage = pageLayoutId ? pageLayout : pagePlaylist;
  const layoutDocument = pageLayout.data?.draft ?? query.data.draft;
  const corner = resolveWayBackCorner(
    pageLayout.data?.draft.interaction?.wayBack,
    query.data.draft.interaction?.wayBack,
  );
  // A page without a tap area leaves the content as it is.
  const interactive =
    session.page !== null ||
    query.data.draft.placements.some((item) => {
      const action = item.visible && tapActionOf(item);
      return action && offeredOnPage(action, 1);
    });
  const skipped =
    session.depth > 1 &&
    (pageLayoutId
      ? pageLayout.isError || pageLayout.data?.publishedRevision == null
      : pagePlaylist.isError) &&
    !shownPage.isLoading;
  const frameStyle = {
    width: `min(90cqw, calc(90cqh * ${layoutDocument.canvas.width / layoutDocument.canvas.height}), 1280px)`,
  };
  const overlay = session.warningSeconds !== null && (
    <StillThere
      seconds={session.warningSeconds}
      text={visitorText}
      onContinue={() => session.input()}
    />
  );
  return (
    <main className="fixed inset-0 grid grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-[#101418]">
      <header className="flex min-w-0 flex-wrap items-center gap-2 border-b bg-background px-3 py-2 text-foreground sm:px-4">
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
        {session.depth > 1 && (
          <div
            role="status"
            className="flex basis-full items-center gap-1.5 text-xs text-muted-foreground"
          >
            {skipped ? (
              <>
                <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
                {shownPage.data
                  ? t("tap.previewUnpublished", { name: shownPage.data.name })
                  : t("tap.previewMissing")}
              </>
            ) : (
              shownPage.data &&
              t("tap.previewPage", { name: shownPage.data.name })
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
        {shownPage.isError || pagePlaylistId ? (
          <div
            key={`${session.depth}:${pageLayoutId || pagePlaylistId}`}
            className="layout-preview-frame bg-black"
            style={{
              ...frameStyle,
              aspectRatio: `${layoutDocument.canvas.width}/${layoutDocument.canvas.height}`,
            }}
          >
            {shownPage.isError ? (
              <VisitorMessage title={visitorText.problem} />
            ) : (
              pagePlaylist.data && (
                <NativePresentationContext.Provider value={null}>
                  <PlaylistPreviewPage
                    publishedId={pagePlaylistId}
                    onComplete={session.playlistEnded}
                  />
                </NativePresentationContext.Provider>
              )
            )}
            <WayBack
              depth={session.depth}
              corner={corner}
              text={visitorText}
              onAction={session.input}
            />
            {overlay}
          </div>
        ) : (
          <LayoutPreviewCanvas
            key={`${session.depth}:${pageLayoutId}`}
            document={layoutDocument}
            data={previewQuery.data}
            previewDate={previewDate}
            style={frameStyle}
          >
            {interactive && (
              <TapPreviewLayer
                document={layoutDocument}
                depth={session.depth}
                corner={corner}
                outlined={tapAreas}
                text={visitorText}
                onInput={session.input}
              />
            )}
            {overlay}
          </LayoutPreviewCanvas>
        )}
      </div>
    </main>
  );
}
