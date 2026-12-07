import { createElement, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "cn";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@tilecast/ui/item";
import { Skeleton } from "@tilecast/ui/skeleton";
import { useCatalogHost } from "./host";
import { widgetIcon } from "./widget-icons";
import type { GalleryPreview, WidgetListing } from "./widget-model";

const STAGE_RATIO = 16 / 9;

/**
 * Every preview sits on the same 16:9 stage, so the grid stays even. A preview
 * of that shape fills the stage. Any other shape (a strip, a sign, a square)
 * rests on it whole, at its own proportions.
 */
function PreviewImage({
  preview,
  alt,
  lead,
  onError,
}: {
  preview: GalleryPreview;
  alt: string;
  lead: boolean;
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
      sizes={
        lead
          ? "(min-width: 60rem) 48rem, 100vw"
          : "(min-width: 40rem) 24rem, 100vw"
      }
      width={preview.width}
      height={preview.height}
      alt={alt}
      loading={lead ? "eager" : "lazy"}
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

/**
 * A Widget as it looks on a screen: its image, or its icon when none loads.
 * `lead` is for the one Widget a page is about.
 */
export function WidgetStage({
  widget,
  live,
  muted = false,
  lead = false,
  alt = "",
}: {
  widget: WidgetListing;
  /** Drawn over the image once there is something to show. */
  live?: ReactNode;
  muted?: boolean;
  lead?: boolean;
  /** Describes the image where nothing beside it does. */
  alt?: string;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <div
      data-slot="widget-stage"
      className={cn(
        "relative grid aspect-video w-full place-items-center overflow-hidden rounded-lg bg-muted ring-1 ring-foreground/10 transition-shadow",
        "group-hover/widget:ring-2 group-hover/widget:ring-foreground/25 group-has-focus-visible/widget:ring-3 group-has-focus-visible/widget:ring-ring motion-reduce:transition-none",
        muted && "opacity-60 grayscale",
      )}
    >
      {widget.preview && !failed ? (
        <PreviewImage
          preview={widget.preview}
          alt={alt}
          lead={lead}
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

/** Why a Widget cannot be opened, as a short sentence. */
type Unavailable = ReactNode;

/** A link over the whole card, named by the Widget alone. */
const cardLink = "outline-none after:absolute after:inset-0 after:content-['']";

/**
 * A card a person opens. An available Widget is one link; an unavailable one
 * is plain content that says why.
 */
function WidgetEntry({
  widget,
  to,
  unavailable,
  className,
  children,
}: {
  widget: WidgetListing;
  to: string;
  unavailable?: Unavailable;
  className: string;
  children: ReactNode;
}) {
  const id = useId();
  if (unavailable)
    return (
      <div
        role="group"
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-reason`}
        data-widget={widget.id}
        data-unavailable=""
        className={className}
      >
        {children}
        <WidgetNotes id={id} widget={widget} unavailable={unavailable} />
      </div>
    );
  return (
    <div className={cn("group/widget relative", className)}>
      {children}
      <WidgetNotes id={id} widget={widget} to={to} />
    </div>
  );
}

/** The words under a preview. */
function WidgetNotes({
  id,
  widget,
  to,
  unavailable,
}: {
  id: string;
  widget: WidgetListing;
  to?: string;
  unavailable?: Unavailable;
}) {
  const { t } = useTranslation("content");
  const { Link } = useCatalogHost();
  const { name } = widget.definition;
  return (
    <div className="grid min-w-0 content-start gap-0.5 text-muted-foreground">
      <p id={`${id}-name`} className="text-sm font-medium text-foreground">
        {to ? (
          <Link
            to={to}
            aria-describedby={`${id}-about`}
            data-widget={widget.id}
            className={cardLink}
          >
            {name}
          </Link>
        ) : (
          name
        )}
      </p>
      <p id={`${id}-about`} className="line-clamp-2 text-sm">
        {widget.definition.description}
      </p>
      {widget.owner && !unavailable && (
        <p className="truncate text-xs">
          {t("widgets.gallery.sourcePlugin", { name: widget.owner })}
        </p>
      )}
      {unavailable && (
        <p id={`${id}-reason`} className="text-xs">
          {unavailable}
        </p>
      )}
    </div>
  );
}

export function WidgetCard({
  widget,
  to,
  unavailable,
  live,
}: {
  widget: WidgetListing;
  to: string;
  unavailable?: Unavailable;
  /** Drawn over the image once there is something to show. */
  live?: ReactNode;
}) {
  return (
    <WidgetEntry
      widget={widget}
      to={to}
      unavailable={unavailable}
      className="grid min-w-0 content-start gap-2.5"
    >
      <WidgetStage widget={widget} live={live} muted={Boolean(unavailable)} />
    </WidgetEntry>
  );
}

/**
 * A web integration. It shows another service's page, which has no sample to
 * photograph, so it is a row with an icon rather than a preview.
 */
export function WidgetRow({
  widget,
  to,
  unavailable,
}: {
  widget: WidgetListing;
  to: string;
  unavailable?: Unavailable;
}) {
  const { Link } = useCatalogHost();
  const id = useId();
  const body = (
    <>
      <ItemMedia variant="icon">
        {createElement(widgetIcon(widget.definition), { "aria-hidden": true })}
      </ItemMedia>
      <ItemContent>
        <ItemTitle id={`${id}-name`}>
          {unavailable ? (
            widget.definition.name
          ) : (
            <Link
              to={to}
              aria-describedby={`${id}-about`}
              data-widget={widget.id}
              className={cardLink}
            >
              {widget.definition.name}
            </Link>
          )}
        </ItemTitle>
        {unavailable ? (
          <div className="text-muted-foreground">
            <p id={`${id}-reason`} className="text-xs">
              {unavailable}
            </p>
          </div>
        ) : (
          <ItemDescription id={`${id}-about`}>
            {widget.definition.description}
          </ItemDescription>
        )}
      </ItemContent>
    </>
  );
  return unavailable ? (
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
      className="relative h-full items-start hover:bg-muted has-focus-visible:border-ring has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50"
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

export function WidgetGridSkeleton() {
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
