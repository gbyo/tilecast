import { createElement, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { cn } from "cn";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { useCapabilities } from "@/auth/capabilities";
import type { GalleryPreview } from "./galleryPreviews";
import { widgetIcon } from "./widgetIcons";
import type { ExplorerWidget } from "./widgetExplorerModel";

const STAGE_RATIO = 16 / 9;

/**
 * Every preview sits on the same 16:9 stage, so the grid stays even. A preview
 * of that shape fills the stage. Any other shape (a strip, a sign, a square)
 * rests on it whole, at its own proportions.
 */
function PreviewImage({
  preview,
  onError,
}: {
  preview: GalleryPreview;
  onError: () => void;
}) {
  // The preview's shape against the stage: 1 is the same, below 1 is taller.
  const shape = preview.width / preview.height / STAGE_RATIO;
  const fills = Math.abs(shape - 1) < 0.02;
  return (
    <img
      src={preview.src}
      srcSet={preview.srcSet}
      // A card is never wider than its column; see WidgetGrid.
      sizes="(min-width: 40rem) 24rem, 100vw"
      width={preview.width}
      height={preview.height}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={onError}
      style={fills ? undefined : { width: `${Math.min(1, shape) * 86}%` }}
      className={
        fills
          ? "size-full object-cover"
          : "h-auto rounded-sm ring-1 ring-foreground/10"
      }
    />
  );
}

/** What fills the stage: the Widget's image, or its icon when none loads. */
function Stage({ widget, live }: { widget: ExplorerWidget; live?: ReactNode }) {
  const [failed, setFailed] = useState(false);
  return (
    <div
      data-slot="widget-stage"
      className={cn(
        "relative grid aspect-video w-full place-items-center overflow-hidden rounded-lg bg-muted ring-1 ring-foreground/10 transition-shadow",
        "group-hover/widget:ring-2 group-hover/widget:ring-foreground/25 group-focus-visible/widget:ring-3 group-focus-visible/widget:ring-ring motion-reduce:transition-none",
        widget.unavailable && "opacity-60 grayscale",
      )}
    >
      {widget.preview && !failed ? (
        <PreviewImage
          preview={widget.preview}
          onError={() => setFailed(true)}
        />
      ) : (
        createElement(widgetIcon(widget.definition), {
          "aria-hidden": true,
          className: "size-10 text-muted-foreground",
        })
      )}
      {live}
    </div>
  );
}

/** Why the Widget cannot be added, with the way to its plugin when there is one. */
function Unavailable({ id, widget }: { id: string; widget: ExplorerWidget }) {
  const { t } = useTranslation("content");
  const { can } = useCapabilities();
  const { unavailable } = widget;
  if (!unavailable) return null;
  const name = widget.owner ?? "";
  const text =
    unavailable.kind === "disabled"
      ? unavailable.reason || t("widgets.gallery.unavailable")
      : unavailable.kind === "pluginChecking"
        ? t("widgets.gallery.pluginChecking", { name })
        : unavailable.kind === "pluginUnknown"
          ? t("widgets.gallery.pluginUnknown", { name })
          : t("widgets.gallery.requiresPlugin", { name });
  return (
    <p id={id} className="text-xs">
      {text}
      {unavailable.kind === "pluginMissing" && can("plugins.use") && (
        <>
          {" · "}
          <Link
            to={`/plugins/store/${encodeURIComponent(unavailable.pluginId)}`}
            className="font-medium text-foreground underline underline-offset-4"
          >
            {t("widgets.gallery.viewPlugin")}
          </Link>
        </>
      )}
    </p>
  );
}

/**
 * A card or row an author opens. An available Widget is one link to the
 * editor; an unavailable one is plain content that says why.
 */
function WidgetEntry({
  widget,
  to,
  className,
  children,
}: {
  widget: ExplorerWidget;
  to: string;
  className: string;
  children: ReactNode;
}) {
  const id = useId();
  const name = `${id}-name`;
  if (widget.unavailable)
    return (
      <div
        role="group"
        aria-labelledby={name}
        aria-describedby={`${id}-reason`}
        data-widget={widget.id}
        data-unavailable=""
        className={className}
      >
        {children}
        <WidgetNotes id={id} widget={widget} />
      </div>
    );
  return (
    <Link
      to={to}
      aria-labelledby={name}
      aria-describedby={`${id}-about`}
      data-widget={widget.id}
      className={cn("group/widget outline-none", className)}
    >
      {children}
      <WidgetNotes id={id} widget={widget} />
    </Link>
  );
}

/** The words under a preview. */
function WidgetNotes({ id, widget }: { id: string; widget: ExplorerWidget }) {
  const { t } = useTranslation("content");
  return (
    <div className="grid min-w-0 content-start gap-0.5 text-muted-foreground">
      <p id={`${id}-name`} className="text-sm font-medium text-foreground">
        {widget.definition.name}
      </p>
      <p id={`${id}-about`} className="line-clamp-2 text-sm">
        {widget.definition.description}
      </p>
      {widget.owner && !widget.unavailable && (
        <p className="truncate text-xs">
          {t("widgets.gallery.sourcePlugin", { name: widget.owner })}
        </p>
      )}
      <Unavailable id={`${id}-reason`} widget={widget} />
    </div>
  );
}

export function WidgetExplorerCard({
  widget,
  to,
  live,
}: {
  widget: ExplorerWidget;
  to: string;
  /** Drawn over the image once there is something to show. */
  live?: ReactNode;
}) {
  return (
    <WidgetEntry
      widget={widget}
      to={to}
      className="grid min-w-0 content-start gap-2.5"
    >
      <Stage widget={widget} live={live} />
    </WidgetEntry>
  );
}

/**
 * A web integration. It shows another service's page, which has no sample to
 * photograph, so it is a row with an icon rather than a preview.
 */
export function WidgetExplorerRow({
  widget,
  to,
}: {
  widget: ExplorerWidget;
  to: string;
}) {
  const id = useId();
  const body = (
    <>
      <ItemMedia variant="icon">
        {createElement(widgetIcon(widget.definition), { "aria-hidden": true })}
      </ItemMedia>
      <ItemContent>
        <ItemTitle id={`${id}-name`}>{widget.definition.name}</ItemTitle>
        {widget.unavailable ? (
          <div className="text-muted-foreground">
            <Unavailable id={`${id}-reason`} widget={widget} />
          </div>
        ) : (
          <ItemDescription id={`${id}-about`}>
            {widget.definition.description}
          </ItemDescription>
        )}
      </ItemContent>
    </>
  );
  return widget.unavailable ? (
    <Item
      variant="outline"
      role="group"
      aria-labelledby={`${id}-name`}
      aria-describedby={`${id}-reason`}
      data-widget={widget.id}
      data-unavailable=""
      className="h-full items-start opacity-70"
    >
      {body}
    </Item>
  ) : (
    <Item
      variant="outline"
      className="h-full items-start"
      render={
        <Link
          to={to}
          aria-labelledby={`${id}-name`}
          aria-describedby={`${id}-about`}
          data-widget={widget.id}
        />
      }
    >
      {body}
    </Item>
  );
}

/** Columns follow the width the page leaves, not the window. */
export function WidgetGrid({
  children,
  label,
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <ul
      aria-label={label}
      className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-x-5 gap-y-7"
    >
      {children}
    </ul>
  );
}

export function WidgetExplorerSkeleton() {
  return (
    <WidgetGrid>
      {Array.from({ length: 9 }, (_, index) => (
        <li key={index} aria-hidden="true" className="grid gap-2.5">
          <Skeleton className="aspect-video w-full rounded-lg" />
          <div className="grid gap-1.5">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-4 w-4/5" />
          </div>
        </li>
      ))}
    </WidgetGrid>
  );
}
