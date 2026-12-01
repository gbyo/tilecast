import { useQuery } from "@tanstack/react-query";
import { layoutQueries } from "../data/layouts";
import { useEffect, useState } from "react";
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

  useEffect(() => {
    if (!query.data) return;
    const previous = document.title;
    document.title = t("editor.previewTitle", { name: query.data.name });
    return () => {
      document.title = previous;
    };
  }, [query.data, t]);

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
    <main className="layout-preview-page">
      <header className="layout-preview-toolbar">
        {!presentation && <strong>{query.data.name}</strong>}
        <span>
          {layoutDocument.canvas.width} × {layoutDocument.canvas.height}
        </span>
        <DateInput
          id="layout-preview-date"
          aria-label={t("editor.previewDateLabel")}
          value={previewDate}
          onChange={setPreviewDate}
        />
        {previewLoading && (
          <span className="layout-preview-status">
            {t("editor.previewLoading")}
          </span>
        )}
        {!previewLoading && failures > 0 && (
          <span className="layout-preview-status layout-preview-status--warning">
            {t("editor.previewUnavailable", { count: failures })}
          </span>
        )}
        {!presentation && (
          <Button variant="secondary" onClick={() => window.close()}>
            {t("editor.previewClose")}
          </Button>
        )}
      </header>
      <LayoutPreviewCanvas
        document={layoutDocument}
        data={previewQuery.data}
        previewDate={previewDate}
        style={{
          maxWidth:
            "calc((100dvh - 96px) * " +
            String(layoutDocument.canvas.width / layoutDocument.canvas.height) +
            ")",
        }}
      />
    </main>
  );
}
