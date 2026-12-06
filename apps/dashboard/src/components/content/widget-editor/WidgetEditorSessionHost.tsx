import type { Asset, WidgetDefinition } from "@/api/types";
import { useWidgetEditorSession } from "./useWidgetEditorSession";
import type { WidgetAuthoring } from "./widgetAuthoring";
import type { WidgetConfiguration } from "./widgetEditorModel";
import { WidgetEditorWorkspace } from "./WidgetEditorWorkspace";

/**
 * Owns one authoring session. The route keys it by Widget, so opening a
 * different Widget or a new type starts a fresh draft.
 */
export function WidgetEditorSessionHost({
  definition,
  authoring,
  asset,
  startingConfiguration,
  csrf,
  canManage,
  returnTo,
  createdHere,
}: {
  definition: WidgetDefinition;
  authoring: Exclude<WidgetAuthoring, { kind: "unsupported" }>;
  asset?: Asset;
  /** What a new Widget starts with instead of its defaults. */
  startingConfiguration?: WidgetConfiguration;
  csrf: string;
  canManage: boolean;
  returnTo: string | null;
  createdHere: boolean;
}) {
  const session = useWidgetEditorSession({
    definition,
    authoring,
    asset,
    startingConfiguration,
    csrf,
    readOnly: !canManage,
    returnTo,
    createdHere,
  });
  return (
    <WidgetEditorWorkspace
      session={session}
      csrf={csrf}
      canManage={canManage}
    />
  );
}
