import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import type { WidgetDefinition } from "@/api/types";
import { useComponentPreview } from "@/components/content/widget-editor/preview/useComponentPreview";
import {
  DEFAULT_WIDGET_FRAME,
  recommendedFrameOf,
} from "@/content/widgetGeometry";
import type { PreviewTime } from "@/content/previewTime";
import type { StudioWidgetComponent } from "@/content/studioWidgets";
import { WidgetPreviewHost } from "@/content/WidgetPreviewHost";
import { connectedConfiguration } from "./widgetDataFit";
import type { ConnectedSource } from "./useConnectedSource";

const liveTime: PreviewTime = { mode: "live", value: "" };
const STAGE_RATIO = 16 / 9;

/**
 * The author's own data in one Widget, drawn by the editor's preview over the
 * sample image. It stays out of sight until the Widget has something to show,
 * so a Widget that needs more setup keeps its sample.
 */
export function WidgetDataPreview({
  definition,
  component,
  source,
}: {
  definition: WidgetDefinition;
  component: StudioWidgetComponent;
  source: ConnectedSource;
}) {
  const trusted = useMemo(
    () => ({ kind: "trusted", component }) as const,
    [component],
  );
  const configuration = useMemo(
    () =>
      connectedConfiguration(
        definition,
        { kind: "component", component: trusted },
        source,
      ) ?? {},
    [definition, trusted, source],
  );
  const { fields } = definition.configurationSchema;
  const preview = useComponentPreview({
    component: trusted,
    fields,
    configuration,
    previewTime: liveTime,
  });
  const frame = recommendedFrameOf(definition) ?? DEFAULT_WIDGET_FRAME;
  // A mapping only the author can choose leaves nothing worth showing.
  const unmapped = fields.some(
    (field) =>
      field.control === "data_source_field" &&
      field.required &&
      !configuration[field.key],
  );
  const { kind } = preview.status;
  if (unmapped || kind === "empty" || kind === "error") return <SampleTag />;
  return (
    <div
      // The link around it already names the Widget.
      aria-hidden="true"
      inert
      data-preview={kind}
      className={cn(
        "absolute inset-0 grid grid-cols-1 place-items-center bg-muted",
        kind !== "ready" && "invisible",
      )}
    >
      {preview.host && (
        <div
          // As wide as the stage, or as tall as it when the frame is taller.
          style={{
            width: `${Math.min(1, frame.width / frame.height / STAGE_RATIO) * 100}%`,
          }}
        >
          <WidgetPreviewHost
            {...preview.host}
            frame={frame}
            label={definition.name}
          />
        </div>
      )}
    </div>
  );
}

/** Marks a preview that still shows sample content among the author's own. */
export function SampleTag() {
  const { t } = useTranslation("content");
  return (
    <Badge variant="secondary" className="absolute bottom-2 left-2">
      {t("widgets.gallery.source.sample")}
    </Badge>
  );
}
