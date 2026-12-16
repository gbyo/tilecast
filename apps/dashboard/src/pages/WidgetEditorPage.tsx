/**
 * /widgets/new, /widgets/new/:provider, and /widgets/:id.
 *
 * The route only loads and resolves: the saved Widget, the catalog, the
 * Widget's definition and authoring contract, and permission
 * (widgetEditorRoute). Every authorable Widget then opens in the same
 * WidgetEditorWorkspace; there is no per-provider editor and no fallback
 * editor (docs/widget-authoring.md).
 */
import { useQuery } from "@tanstack/react-query";
import { Blocks, SearchX } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useParams } from "react-router";
import { useAuth } from "@/auth/AuthProvider";
import {
  EditorProblem,
  EditorSkeleton,
  UnavailableWidgetType,
} from "@/components/content/widget-editor/WidgetEditorProblems";
import { WidgetEditorSessionHost } from "@/components/content/widget-editor/WidgetEditorSessionHost";
import { connectedConfiguration } from "@/content/widget-explorer/widgetDataFit";
import { useConnectedSource } from "@/content/widget-explorer/useConnectedSource";
import { usePackageSource } from "@/content/widget-explorer/usePackageSource";
import { WidgetExplorer } from "@/content/widget-explorer/WidgetExplorer";
import { contentQueries } from "@/data/content";
import { apiErrorMessage } from "@/i18n";
import { inAppPath } from "@/navigation/returnPaths";
import { resolveWidgetEditorRoute } from "./widgetEditorRoute";
import { hasCapability } from "../auth/capabilities";

export function WidgetEditorPage() {
  const { t } = useTranslation(["content", "common"]);
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { id, provider: providerParam } = useParams();
  const csrf = auth.status?.csrfToken ?? "";
  const canManage = hasCapability(auth.status, "widget.edit");
  const search = new URLSearchParams(location.search);
  // Return paths come from the URL, so only an in-app route is honored.
  const returnTo = inAppPath(search.get("returnTo"));
  // Creating a Widget replaces the route, so "created on this trip" lives
  // in the URL to survive it (see useWidgetEditorSession).
  const createdHere = search.get("created") === "1";
  const widget = useQuery({
    ...contentQueries.asset(id ?? ""),
    retry: false,
  });
  const definitions = useQuery(contentQueries.definitions());
  // A new Widget may arrive with the Data Source it was chosen for. Without
  // one, a package's Widget starts with the data its package publishes. When
  // neither can be read, the editor opens with none connected.
  const chosenSource = providerParam ? search.get("dataSource") : "";
  const published = usePackageSource(
    chosenSource === null ? providerParam : undefined,
  );
  const connection = useConnectedSource(chosenSource ?? published.id);
  const leave = () => void navigate(returnTo ?? "/widgets");
  const route = resolveWidgetEditorRoute({
    id,
    providerParam,
    widget,
    definitions,
    canManage,
  });
  const backLabel = t("widgets.detail.backToWidgets");

  switch (route.kind) {
    case "gallery":
      return <WidgetExplorer returnTo={returnTo} onCancel={leave} />;
    case "loading":
      return <EditorSkeleton label={t("widgets.editor.loading")} />;
    case "assetFailed":
      return (
        <EditorProblem
          icon={<SearchX aria-hidden="true" />}
          title={
            route.notFound
              ? t("widgets.editor.problems.notFoundTitle")
              : t("widgets.editor.problems.loadFailedTitle")
          }
          description={
            route.notFound
              ? t("widgets.editor.problems.notFound")
              : apiErrorMessage(route.error)
          }
          onRetry={route.notFound ? undefined : () => void widget.refetch()}
          onBack={leave}
          backLabel={backLabel}
        />
      );
    case "catalogFailed":
      return (
        <EditorProblem
          icon={<Blocks aria-hidden="true" />}
          title={t("widgets.editor.problems.catalogTitle")}
          description={t("widgets.editor.problems.catalog")}
          onRetry={() => void definitions.refetch()}
          onBack={leave}
          backLabel={backLabel}
        />
      );
    case "unavailable":
      return (
        <UnavailableWidgetType
          definition={route.definition}
          authoring={route.authoring}
          onBack={leave}
        />
      );
    case "noPermission":
      return (
        <EditorProblem
          icon={<Blocks aria-hidden="true" />}
          title={t("widgets.editor.problems.noPermissionTitle")}
          description={t("widgets.editor.problems.noPermission")}
          onBack={leave}
          backLabel={backLabel}
        />
      );
    case "ready": {
      if (!route.asset && (connection.loading || published.loading))
        return <EditorSkeleton label={t("widgets.editor.loading")} />;
      return (
        <WidgetEditorSessionHost
          key={route.asset?.id ?? `new:${route.definition.id}`}
          definition={route.definition}
          authoring={route.authoring}
          asset={route.asset}
          startingConfiguration={
            route.asset || !connection.source
              ? undefined
              : connectedConfiguration(
                  route.definition,
                  route.authoring,
                  connection.source,
                )
          }
          csrf={csrf}
          canManage={canManage}
          returnTo={returnTo}
          createdHere={createdHere}
        />
      );
    }
  }
}
