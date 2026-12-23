import {
  applyInteractionAction,
  completeInteractionPlaylist,
  currentInteractionPage,
  interactionPhase,
  recordInteractionInput,
  resolveInteractionLimits,
  settleInteractionPage,
  startInteraction,
  type InteractionAction,
  type InteractionPage,
  type InteractionSession,
} from "@tilecast/presentation-model";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LayoutInteractionLimits } from "../../api/types";

/**
 * A visitor session in a preview. The rules are the ones the Player uses; the
 * preview only supplies time. It opens each target, also one that a Player
 * would not have yet, so that an author can follow an unpublished link.
 */
export function useTapSession(
  startLayoutId: string,
  authored?: LayoutInteractionLimits,
) {
  const { idleSeconds, warningSeconds, maxSessionSeconds } =
    resolveInteractionLimits(authored);
  const limits = useMemo(
    () => ({ idleSeconds, warningSeconds, maxSessionSeconds }),
    [idleSeconds, warningSeconds, maxSessionSeconds],
  );
  const [session, setSession] = useState<InteractionSession | null>(null);
  const [nowMs, setNowMs] = useState(0);
  // Two inputs can arrive before the next render, so each one reads the
  // session that the one before it left.
  const running = useRef<InteractionSession | null>(null);
  const change = useCallback((next: InteractionSession | null) => {
    running.current = next;
    setSession(next);
  }, []);

  const input = useCallback(
    (action?: InteractionAction) => {
      const now = performance.now();
      const start: InteractionPage = {
        kind: "layout",
        layoutId: startLayoutId,
      };
      setNowMs(now);
      const current =
        running.current ?? startInteraction("preview", start, now);
      const phase = interactionPhase(current, limits, now).phase;
      if (phase === "ended") {
        change(null);
        return;
      }
      // Input during the warning only answers it.
      if (!action || phase === "warning") {
        change(recordInteractionInput(current, limits, now));
        return;
      }
      const result = applyInteractionAction(
        current,
        limits,
        {
          layoutIds: action.action === "open_layout" ? [action.layoutId] : [],
          playlistIds:
            action.action === "open_playlist" ? [action.playlistId] : [],
        },
        action,
        now,
      );
      change(
        result.result === "navigated"
          ? settleInteractionPage(result.session, now)
          : result.session,
      );
    },
    [change, limits, startLayoutId],
  );
  const playlistEnded = useCallback(() => {
    const now = performance.now();
    setNowMs(now);
    if (running.current)
      change(
        settleInteractionPage(
          completeInteractionPlaylist(running.current, now),
          now,
        ),
      );
  }, [change]);

  useEffect(() => {
    if (!session) return;
    const now = performance.now();
    const phase = interactionPhase(session, limits, now);
    if (phase.phase === "ended") {
      change(null);
      return;
    }
    const wait = Math.max(0, phase.nextChangeAtMs - now);
    // The warning counts down each second.
    const next = phase.phase === "warning" ? wait % 1_000 || 1_000 : wait;
    const timer = window.setTimeout(() => setNowMs(performance.now()), next);
    return () => window.clearTimeout(timer);
  }, [change, session, nowMs, limits]);

  const phase = session ? interactionPhase(session, limits, nowMs) : null;
  return {
    page: session ? currentInteractionPage(session) : null,
    depth: session?.history.length ?? 1,
    warningSeconds:
      phase?.phase === "warning"
        ? Math.ceil((phase.nextChangeAtMs - nowMs) / 1_000)
        : null,
    input,
    playlistEnded,
  };
}
