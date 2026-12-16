import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { layoutQueries } from "../data/layouts";
import { useState } from "react";
import {
  formatStudioTitle,
  useDocumentTitle,
} from "../navigation/documentTitle";
import { useTranslation } from "react-i18next";
import { Navigate, useLocation, useParams } from "react-router";
import { useAuth } from "../auth/AuthProvider";
import { DateInput } from "../components/date-picker";
import { LayoutPreviewCanvas } from "../components/layout-editor/LayoutPreviewCanvas";
import { useLayoutPreviewData } from "../components/layout-editor/layoutPreviewData";
import { Button } from "../components/ui/button";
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
  const previewQuery = useLayoutPreviewData(query.data?.draft, previewDate);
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

  const layoutDocument = query.data.draft;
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
        <LayoutPreviewCanvas
          document={layoutDocument}
          data={previewQuery.data}
          previewDate={previewDate}
          style={{
            width: `min(90cqw, calc(90cqh * ${layoutDocument.canvas.width / layoutDocument.canvas.height}), 1280px)`,
          }}
        />
      </div>
    </main>
  );
}
