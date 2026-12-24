/**
 * The one Studio preview for component Widgets
 * (docs/widget-authoring.md).
 *
 * React owns this chrome; the Widget owns everything inside the frame.
 * Trusted source-built Widgets render the real Web Component through
 * the shared executor over the Studio registry — the same element the
 * Player mounts. Package-source Widgets render through the sandbox
 * executor behind a Server-built frame document, never imported into
 * the Studio document. There are no Studio-only Widget renderers on
 * either path.
 */
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  TrustedWidgetExecutor,
  type WidgetExecution,
  type WidgetExecutionRequest,
} from "@tilecast/widget-sdk/executor";
import type {
  WidgetComponentRef,
  WidgetMountState,
} from "@tilecast/widget-sdk/mount";
import type {
  WidgetContext,
  WidgetInput,
  WidgetResources,
} from "@tilecast/widget-sdk";
import {
  SandboxedWidgetExecutor,
  type SandboxedWidgetRequest,
} from "@tilecast/widget-sdk/sandboxed-executor";
import type { DeclaredWidgetInputs } from "@tilecast/widget-sdk/sandbox-bridge";
import { previewMediaBlob } from "./previewMedia";
import { studioWidgetDiscovery } from "./studioWidgets";

export interface PreviewFrame {
  readonly width: number;
  readonly height: number;
}

export type PreviewFit = "shrink" | "fill";

/** Sandbox placement: the Server-built frame plus the declared grants. */
export interface SandboxPreview {
  readonly frameUrl: string;
  readonly declared: DeclaredWidgetInputs;
}

type PreviewKind = "trusted" | "sandbox";

type VisitorCallbacks = Pick<
  WidgetExecutionRequest,
  "onAction" | "onView" | "onTextRequest"
>;

function mountPreview(
  container: HTMLElement,
  kind: PreviewKind,
  args: {
    component: WidgetComponentRef;
    resources: WidgetResources;
    context: WidgetContext;
    onState: (state: WidgetMountState) => void;
    sandbox?: SandboxPreview;
  } & VisitorCallbacks,
): WidgetExecution {
  if (kind === "sandbox") {
    const request: SandboxedWidgetRequest = {
      component: args.component,
      resources: args.resources,
      context: args.context,
      onState: args.onState,
      embedding: "hosted",
      frameUrl: args.sandbox!.frameUrl,
      declared: args.sandbox!.declared,
      mediaBlob: previewMediaBlob,
      onAction: args.onAction,
      onView: args.onView,
      onTextRequest: args.onTextRequest,
    };
    return new SandboxedWidgetExecutor().mount(container, request);
  }
  return new TrustedWidgetExecutor({
    registry: studioWidgetDiscovery.registry,
  }).mount(container, {
    component: args.component,
    resources: args.resources,
    context: args.context,
    onState: args.onState,
    onAction: args.onAction,
    onView: args.onView,
    onTextRequest: args.onTextRequest,
  });
}

export function WidgetPreviewHost({
  component,
  resources,
  context,
  frame,
  label,
  onState,
  fit = "shrink",
  scale,
  sandbox,
  transparentBackdrop = false,
  visitor,
}: {
  /** Compiled component config; form edits update it in place. */
  component: WidgetComponentRef;
  resources: WidgetResources;
  context: WidgetContext;
  /** Preview container dimensions. Sizes the frame, never the Widget. */
  frame: PreviewFrame;
  label: string;
  onState?: (state: WidgetMountState) => void;
  /**
   * Shrink-only (the standalone authoring editor: a 960px Widget scales
   * down into a narrow column but never up) or fill (a Layout zone: the
   * surface scales both below and above 1 to match the displayed zone
   * while the Widget keeps its logical intrinsic geometry).
   */
  fit?: PreviewFit;
  /**
   * An exact scale chosen by the host (the Widget editor's Fit and zoom
   * controls). The surface is sized to the scaled frame; `fit` is ignored.
   */
  scale?: number;
  /**
   * Present for package-source Widgets: preview through the sandbox
   * executor behind the Server-built frame document. Absent Widgets
   * mount trusted through the Studio registry.
   */
  sandbox?: SandboxPreview;
  /** Let the enclosing Layout show through instead of painting black. */
  transparentBackdrop?: boolean;
  /** A visitor can use the Widget. Without it, the preview only shows it. */
  visitor?: VisitorCallbacks & {
    connect(box: HTMLElement, input: (input: WidgetInput) => void): () => void;
  };
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const executionRef = useRef<WidgetExecution | null>(null);
  const kindRef = useRef<PreviewKind>("trusted");
  const [previewScale, setPreviewScale] = useState(1);
  // The mount outlives renders, so it reports through an Effect Event that
  // always reaches the latest callback.
  const reportState = useEffectEvent((state: WidgetMountState) =>
    onState?.(state),
  );
  // The mount keeps one set of callbacks for its life, like reportState.
  const visitorRef = useRef(visitor);
  const [visitorCallbacks] = useState<VisitorCallbacks>(() => ({
    onAction: (action) => visitorRef.current?.onAction?.(action),
    onView: (view) => visitorRef.current?.onView?.(view),
    onTextRequest: (request) => visitorRef.current?.onTextRequest?.(request),
  }));
  useEffect(() => {
    visitorRef.current = visitor;
    return visitor?.connect(containerRef.current!, (input) =>
      executionRef.current?.input(input),
    );
  }, [visitor]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const kind: PreviewKind = sandbox ? "sandbox" : "trusted";
    kindRef.current = kind;
    const execution = mountPreview(container, kind, {
      component,
      resources,
      context,
      onState: (state) => reportState(state),
      sandbox,
      ...visitorCallbacks,
    });
    executionRef.current = execution;
    return () => {
      executionRef.current = null;
      execution.dispose();
    };
    // Mount once per placement: type/version changes below remount through
    // update(), and anything else updates the element in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    const execution = executionRef.current;
    if (!container || !execution) return;
    const kind: PreviewKind = sandbox ? "sandbox" : "trusted";
    if (kindRef.current !== kind) {
      // The provider crossed the trust boundary: executors are not
      // interchangeable, so dispose and mount fresh through the other one.
      execution.dispose();
      kindRef.current = kind;
      executionRef.current = mountPreview(container, kind, {
        component,
        resources,
        context,
        onState: (state) => reportState(state),
        sandbox,
        ...visitorCallbacks,
      });
      return;
    }
    // Ordinary form edits compile locally and update the element in place,
    // so the preview never remounts (and never calls the Server) per keystroke.
    // The callback rides every update: the sandbox execution reports
    // through its latest request, so dropping it would silence the mount.
    const onUpdateState = (state: WidgetMountState) => reportState(state);
    if (sandbox) {
      const request: SandboxedWidgetRequest = {
        component,
        resources,
        context,
        onState: onUpdateState,
        embedding: "hosted",
        frameUrl: sandbox.frameUrl,
        declared: sandbox.declared,
        mediaBlob: previewMediaBlob,
        ...visitorCallbacks,
      };
      execution.update(request);
    } else {
      execution.update({
        component,
        resources,
        context,
        onState: onUpdateState,
        ...visitorCallbacks,
      });
    }
  }, [component, resources, context, sandbox, visitorCallbacks]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || scale !== undefined) return;

    const fitToWidth = (availableWidth: number) => {
      if (availableWidth <= 0) return;
      const ratio = availableWidth / frame.width;
      const nextScale = fit === "fill" ? ratio : Math.min(1, ratio);
      setPreviewScale((current) =>
        Math.abs(current - nextScale) < 0.001 ? current : nextScale,
      );
    };

    // The layout width, before transforms: the zoomed Layout canvas already
    // scales this preview, so its on-screen width would apply the zoom twice.
    fitToWidth(viewport.clientWidth);
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      // Modern ResizeObserver reports the actual content box directly. Keep
      // contentRect as the compatibility fallback for engines that do not.
      const contentBoxSize = entry.contentBoxSize;
      const firstContentBox = Array.isArray(contentBoxSize)
        ? (contentBoxSize as readonly ResizeObserverSize[])[0]
        : (contentBoxSize as unknown as ResizeObserverSize | undefined);
      fitToWidth(firstContentBox?.inlineSize ?? entry.contentRect.width);
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [frame.width, fit, scale]);

  // Keep the Widget at the selected intrinsic frame size so its container
  // queries match playback, then scale that whole surface down when the Studio
  // column is narrower. Shrinking only the outer box would crop a 960px Widget
  // inside a ~600px editor column. Fill mode instead stretches the outer box
  // to the displayed zone and scales both ways, so a Layout shown above 100%
  // zoom still fills its placement.
  const appliedScale = scale ?? previewScale;
  const background = transparentBackdrop ? "transparent" : "#000";
  return (
    <div
      ref={viewportRef}
      role="img"
      aria-label={label}
      style={
        scale !== undefined
          ? {
              width: `${frame.width * scale}px`,
              height: `${frame.height * scale}px`,
              overflow: "hidden",
              position: "relative",
              backgroundColor: background,
            }
          : fit === "fill"
            ? {
                width: "100%",
                aspectRatio: `${frame.width} / ${frame.height}`,
                overflow: "hidden",
                position: "relative",
                backgroundColor: background,
              }
            : {
                width: `${frame.width}px`,
                maxWidth: "100%",
                aspectRatio: `${frame.width} / ${frame.height}`,
                overflow: "hidden",
                position: "relative",
                backgroundColor: background,
              }
      }
    >
      <div
        style={{
          width: `${frame.width}px`,
          height: `${frame.height}px`,
          transform: `scale(${appliedScale})`,
          transformOrigin: "top left",
        }}
      >
        <div
          ref={containerRef}
          style={{ width: `${frame.width}px`, height: `${frame.height}px` }}
        />
      </div>
    </div>
  );
}
