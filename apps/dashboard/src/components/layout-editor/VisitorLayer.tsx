import {
  InteractionLayer,
  type InteractionView,
} from "@tilecast/player-runtime/visitor";
import "@tilecast/player-runtime/interaction.css";
import { cn } from "cn";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import type { LayoutDocument } from "../../api/types";

/** The shorter side of the screen that the preview draws, in CSS pixels. */
const SCREEN = 1080;

/**
 * The input layer of the Player over a preview. It has the size of a Full HD
 * screen and is drawn scaled, so the buttons and the keyboard have the size
 * that a visitor sees.
 */
export function VisitorLayer({
  canvas,
  view,
  send,
  deliver,
  locale,
  outlined,
}: {
  canvas: LayoutDocument["canvas"];
  view: InteractionView | null;
  send: NonNullable<InteractionLayer["send"]>;
  deliver: NonNullable<InteractionLayer["deliver"]>;
  locale: string;
  /** Draws the tap areas, which a visitor does not see. */
  outlined: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const layer = useRef<InteractionLayer>(null);
  const [scale, setScale] = useState(1);
  const unit = SCREEN / Math.min(canvas.width, canvas.height);
  const width = canvas.width * unit;
  const height = canvas.height * unit;

  useEffect(() => {
    const element = new InteractionLayer();
    layer.current = element;
    host.current!.append(element);
    return () => {
      layer.current = null;
      element.remove();
    };
  }, []);
  useEffect(() => {
    if (layer.current) Object.assign(layer.current, { send, deliver, locale });
  }, [send, deliver, locale]);
  useEffect(() => {
    if (layer.current) layer.current.view = view;
  }, [view]);
  useLayoutEffect(() => {
    const element = box.current!;
    const fit = () => setScale(element.clientWidth / width || 1);
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);

  return (
    <div
      ref={box}
      className="pointer-events-none absolute inset-0 z-[1000] overflow-hidden"
    >
      <div
        ref={host}
        className={cn(
          "absolute top-0 left-0 origin-top-left",
          outlined &&
            "[&_.interaction-control]:bg-[#2d9cff]/20 [&_.interaction-control]:outline-4 [&_.interaction-control]:outline-[#2d9cff] [&_.interaction-control]:outline-dashed",
        )}
        style={
          {
            width,
            height,
            transform: `scale(${scale})`,
            "--tc-font-ui": "var(--font-sans)",
            "--tc-screen-vmin": `${SCREEN / 100}px`,
            "--tc-screen-vw": `${width / 100}px`,
            "--tc-screen-vh": `${height / 100}px`,
          } as CSSProperties
        }
      />
    </div>
  );
}
