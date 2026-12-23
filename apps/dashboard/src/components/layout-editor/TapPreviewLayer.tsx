import {
  interactionControlBounds,
  resolveHitTarget,
  type InteractionAction,
  type WayBackCorner,
} from "@tilecast/presentation-model";
import type { ReactNode } from "react";
import { cn } from "cn";
import type { InteractionText } from "@tilecast/player-runtime/interaction-text";
import type { LayoutDocument } from "../../api/types";
import {
  hasWayBack,
  offeredOnPage,
  tapActionOf,
  tapPlacements,
} from "./tapActions";

const visitorButton =
  "min-h-[max(2.75rem,5cqw)] cursor-pointer rounded-full border-2 border-white/70 bg-[#14181f] px-[max(1rem,2cqw)] text-[max(0.875rem,1.8cqw)] font-semibold text-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-white";

/** The controls of a page, over its preview. */
export function TapPreviewLayer({
  document,
  depth,
  corner,
  outlined,
  text,
  onInput,
}: {
  document: LayoutDocument;
  depth: number;
  corner: WayBackCorner;
  /** Draws the tap areas, which a visitor does not see. */
  outlined: boolean;
  text: InteractionText;
  /** Without an action, the input only keeps the session. */
  onInput: (action?: InteractionAction) => void;
}) {
  const placements = tapPlacements(document, (action) =>
    offeredOnPage(action, depth),
  );
  const actionFor = (id: string | null) =>
    tapActionOf(document.placements.find((item) => item.id === id));
  return (
    <div className="absolute inset-0 z-[1000]">
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className="absolute inset-0 cursor-default"
        onClick={() => onInput()}
      />
      {document.placements
        .filter((item) =>
          placements.some(
            (placement) =>
              placement.id === item.id &&
              placement.visible &&
              placement.interactive,
          ),
        )
        .sort((a, b) => a.layer - b.layer)
        .map((item) => {
          const bounds = interactionControlBounds(placements, item.id)!;
          return (
            <button
              key={item.id}
              type="button"
              aria-label={item.interaction!.label}
              className={cn(
                "absolute cursor-pointer rounded-md focus-visible:outline-3 focus-visible:outline-white active:bg-white/20",
                outlined &&
                  "bg-[#2d9cff]/20 outline-3 outline-[#2d9cff] outline-dashed",
              )}
              style={{
                left: `${(bounds.x / document.canvas.width) * 100}%`,
                top: `${(bounds.y / document.canvas.height) * 100}%`,
                width: `${(bounds.width / document.canvas.width) * 100}%`,
                height: `${(bounds.height / document.canvas.height) * 100}%`,
              }}
              onClick={(event) => {
                const frame =
                  event.currentTarget.parentElement!.getBoundingClientRect();
                // A key has no position. A pointer hits what is on top there,
                // which can be another control or the gap in a group.
                const target =
                  event.detail === 0 || !frame.width
                    ? item.id
                    : resolveHitTarget(placements, {
                        x:
                          ((event.clientX - frame.left) / frame.width) *
                          document.canvas.width,
                        y:
                          ((event.clientY - frame.top) / frame.height) *
                          document.canvas.height,
                      });
                onInput(actionFor(target));
              }}
            />
          );
        })}
      {depth > 1 && !hasWayBack(document) && (
        <WayBack depth={depth} corner={corner} text={text} onAction={onInput} />
      )}
    </div>
  );
}

const wayBackPosition: Record<WayBackCorner, string> = {
  bottom_left: "bottom-[2cqw] left-[2cqw]",
  bottom_right: "right-[2cqw] bottom-[2cqw]",
  top_left: "top-[2cqw] left-[2cqw]",
  top_right: "top-[2cqw] right-[2cqw]",
};

/** The control that the Player draws on a page without one of its own. */
export function WayBack({
  depth,
  corner,
  text,
  onAction,
}: {
  depth: number;
  corner: WayBackCorner;
  text: InteractionText;
  onAction: (action: InteractionAction) => void;
}) {
  return (
    <nav
      className={cn(
        "absolute z-[1001] flex gap-[1.25cqw]",
        wayBackPosition[corner],
      )}
    >
      {depth > 2 && (
        <button
          type="button"
          className={visitorButton}
          onClick={() => onAction({ action: "back" })}
        >
          {text.back}
        </button>
      )}
      <button
        type="button"
        className={visitorButton}
        onClick={() => onAction({ action: "home" })}
      >
        {text.home}
      </button>
    </nav>
  );
}

/** Covers the preview with a message for the visitor. */
export function VisitorMessage({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <div className="absolute inset-0 z-[1002] grid place-content-center justify-items-center gap-[2cqw] bg-[#0d1117e6] p-[4cqw] text-center text-white">
      <p className="text-[max(1.125rem,4cqw)] font-semibold">{title}</p>
      {detail && (
        <p className="text-[max(0.875rem,2cqw)] tabular-nums">{detail}</p>
      )}
      {children}
    </div>
  );
}

export function StillThere({
  seconds,
  text,
  onContinue,
}: {
  seconds: number;
  text: InteractionText;
  onContinue: () => void;
}) {
  return (
    <VisitorMessage
      title={text.warning}
      detail={text.countdown.replace("{seconds}", String(seconds))}
    >
      <button type="button" className={visitorButton} onClick={onContinue}>
        {text.stay}
      </button>
    </VisitorMessage>
  );
}
