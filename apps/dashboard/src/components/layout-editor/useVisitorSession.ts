import {
  browserClock,
  inputInBox,
  keyboardLayout,
  VisitorInteraction,
  type InteractionInput,
  type InteractionView,
  type RuntimeLayoutZone,
} from "@tilecast/player-runtime/visitor";
import type {
  InteractionAction,
  InteractionPage,
} from "@tilecast/presentation-model";
import type { WidgetInput } from "@tilecast/widget-sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LayoutDocument, LayoutPlacement } from "../../api/types";
import type { HasRecord } from "./recordLinks";
import type { WidgetInteraction } from "./tapActions";
import type { VisitorWidget } from "./visitorWidgets";

/** The page that a visit wants on screen. Null is the start page. */
export type VisitPage = { visit: number; page: InteractionPage | null };

/** What a visitor can use on a page, in the form that the Player reads. */
export function visitorZones(
  document: LayoutDocument,
  interactionOf: (item: LayoutPlacement) => WidgetInteraction | undefined,
): RuntimeLayoutZone[] {
  return document.placements
    .filter((item) => item.visible && item.primitive?.kind !== "group")
    .map((item) => {
      const accepted = item.widgetInput && interactionOf(item);
      return {
        id: item.id,
        x: item.x,
        y: item.y,
        width: item.width,
        height: item.height,
        layer: item.layer,
        opacity: item.opacity,
        ...(item.groupId ? { groupId: item.groupId } : {}),
        ...(item.interaction
          ? {
              interaction: {
                label: item.interaction.label,
                action: item.interaction.on.activate as InteractionAction,
              },
            }
          : {}),
        ...(accepted
          ? {
              widgetInput: {
                label: item.widgetInput!.label,
                input: accepted.input,
                on: (item.widgetInput!.on ?? {}) as Record<
                  string,
                  InteractionAction
                >,
              },
            }
          : {}),
      };
    });
}

/**
 * The visitor session of the Player over a preview. The preview supplies the
 * pages. It follows each link on a page, also to content that a Player would
 * not have yet, so that an author can try a page before it is published.
 */
export function useVisitorSession(
  startLayoutId: string,
  locale: string,
  hasRecord: HasRecord,
) {
  const [wanted, setWanted] = useState<VisitPage>({ visit: 0, page: null });
  const [view, setView] = useState<InteractionView | null>(null);
  const zones = useRef<readonly RuntimeLayoutZone[]>([]);
  const mounts = useRef(0);
  const records = useRef(hasRecord);
  useEffect(() => {
    records.current = hasRecord;
  }, [hasRecord]);
  const widgets = useRef(
    new Map<
      string,
      { box: HTMLElement; input: (input: WidgetInput) => void }
    >(),
  );
  const [engine] = useState(() => {
    const present = (page: InteractionPage | null) => {
      setWanted(({ visit }) => ({ visit: visit + 1, page }));
      return true;
    };
    return new VisitorInteraction({
      clock: browserClock(),
      sessionId: () => "preview",
      targets: () => {
        const actions = zones.current.flatMap((zone) => [
          ...(zone.interaction ? [zone.interaction.action] : []),
          ...Object.values(zone.widgetInput?.on ?? {}),
        ]);
        return {
          layoutIds: actions.flatMap((action) =>
            action.action === "open_layout" ? [action.layoutId] : [],
          ),
          recordLayoutIds: actions.flatMap((action) =>
            action.action === "open_record" ? [action.layoutId] : [],
          ),
          playlistIds: actions.flatMap((action) =>
            action.action === "open_playlist" ? [action.playlistId] : [],
          ),
        };
      },
      hasRecord: (layoutId, recordId) => records.current(layoutId, recordId),
      startPage: () => ({ kind: "layout", layoutId: startLayoutId }),
      attract: () => null,
      show: present,
      started: () => {},
      report: () => {},
      ended: () => present(null),
      changed: setView,
    });
  });
  useEffect(() => () => engine.stop(), [engine]);

  /** The wanted page is on screen. */
  const shown = useCallback(
    (document: LayoutDocument | undefined, onPage: RuntimeLayoutZone[]) => {
      zones.current = onPage;
      const mount = ++mounts.current;
      const canvas = document?.canvas;
      engine.stageChanged({
        mount,
        generation: 0,
        item: {
          id: String(mount),
          kind: "layout",
          src: "",
          durationMs: null,
          fitMode: "contain",
          audioEnabled: false,
          volume: 0,
          videoStartOffsetMs: null,
          videoEndOffsetMs: null,
          layout: {
            canvasWidth: canvas?.width ?? 1920,
            canvasHeight: canvas?.height ?? 1080,
            background: "",
            zones: onPage,
            ...(document?.interaction
              ? { interaction: document.interaction }
              : {}),
          },
        },
        transition: "none",
        phase: "shown",
        restarts: 0,
      });
      engine.settled(mount);
    },
    [engine],
  );

  const widget = useCallback(
    (
      item: LayoutPlacement,
      onPage: readonly RuntimeLayoutZone[],
    ): VisitorWidget | null => {
      const accepted = onPage.find((zone) => zone.id === item.id)?.widgetInput;
      if (!accepted) return null;
      return {
        interaction: {
          events: Object.keys(accepted.on),
          view: engine.widgetView(item.id),
          textInput:
            accepted.input.includes("text") && keyboardLayout(locale) !== null,
        },
        onAction: (action) =>
          engine.widgetMessage(mounts.current, item.id, {
            type: "action",
            ...action,
          }),
        onView: (kept) =>
          engine.widgetMessage(mounts.current, item.id, {
            type: "view",
            view: kept,
          }),
        // A preview draws the Widget in the pixels of the canvas.
        onTextRequest: ({ value, label, y }) =>
          engine.widgetMessage(mounts.current, item.id, {
            type: "text",
            value,
            label: accepted.label || label,
            y: item.y + y,
          }),
        connect: (box, input) => {
          const entry = { box, input };
          widgets.current.set(item.id, entry);
          return () => {
            if (widgets.current.get(item.id) === entry)
              widgets.current.delete(item.id);
          };
        },
      };
    },
    [engine, locale],
  );

  const [visitor] = useState(() => ({
    failed: () => engine.pageFailed(),
    playlistEnded: () => engine.playlistEnded(),
    send: (input: InteractionInput) => engine.input(input),
    deliver: (controlId: string, input: WidgetInput) => {
      const target = widgets.current.get(controlId);
      target?.input(inputInBox(target.box, input));
    },
  }));
  return { wanted, view, shown, widget, ...visitor };
}
