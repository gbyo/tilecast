import { describe, expect, it } from "vitest";
import fixtures from "../../player-contracts/fixtures/interaction.json";
import {
  applyInteractionAction,
  completeInteractionPlaylist,
  currentInteractionPage,
  INTERACTION_HISTORY_LIMIT,
  interactionHoldsChange,
  interactionPhase,
  isTap,
  recordInteractionInput,
  resolveHitTarget,
  resolveInteractionLimits,
  settleInteractionPage,
  startInteraction,
  type InteractionAction,
  type InteractionPage,
  type InteractionTargets,
} from "./interaction";

interface Step {
  atMs: number;
  act?: InteractionAction;
  recordId?: string;
  expect?: string;
  settle?: boolean;
  input?: boolean;
  completePlaylist?: boolean;
  page?: InteractionPage;
  historyLength?: number;
  phase?: string;
  nextChangeAtMs?: number;
  reason?: string;
}
interface Script {
  name: string;
  limits?: Record<string, number>;
  steps: Step[];
}

const targets: InteractionTargets = fixtures.sessionTargets;
const startPage: InteractionPage = { kind: "layout", layoutId: "start" };

describe("interaction fixtures", () => {
  it.each(fixtures.hitTargets)("hit target: $name", (f) =>
    expect(resolveHitTarget(f.placements, f.point)).toBe(f.expected),
  );
  it.each(fixtures.taps)("tap: $name", (f) =>
    expect(isTap(f.movement)).toBe(f.expected),
  );
  it.each(fixtures.limits)("limits: $name", (f) =>
    expect(resolveInteractionLimits(f.authored)).toEqual(f.expected),
  );
  it.each(fixtures.holds)("hold: $name", (f) =>
    expect(interactionHoldsChange(f)).toBe(f.expected),
  );
  it.each(fixtures.sessions as Script[])("session: $name", (script) => {
    const limits = resolveInteractionLimits(script.limits);
    let session = startInteraction("s", startPage, 0);
    for (const step of script.steps) {
      const at = `at ${step.atMs}`;
      if (step.settle) session = settleInteractionPage(session, step.atMs);
      if (step.input)
        session = recordInteractionInput(session, limits, step.atMs);
      if (step.completePlaylist)
        session = completeInteractionPlaylist(session, step.atMs);
      if (step.act) {
        const result = applyInteractionAction(
          session,
          limits,
          targets,
          step.act,
          step.atMs,
          step.recordId,
        );
        session = result.session;
        expect(
          result.result === "ignored" ? result.reason : result.result,
          at,
        ).toBe(step.expect);
      }
      if (step.page)
        expect(currentInteractionPage(session), at).toEqual(step.page);
      if (step.historyLength)
        expect(session.history.length, at).toBe(step.historyLength);
      if (step.phase)
        expect(interactionPhase(session, limits, step.atMs), at).toEqual({
          phase: step.phase,
          ...(step.reason
            ? { reason: step.reason }
            : { nextChangeAtMs: step.nextChangeAtMs }),
        });
    }
  });
});

it("bounds the history and keeps the start page", () => {
  const layoutIds = Array.from({ length: 50 }, (_, index) => `page-${index}`);
  const limits = resolveInteractionLimits();
  let session = startInteraction("s", startPage, 0);
  for (const [index, layoutId] of layoutIds.entries()) {
    const nowMs = (index + 1) * 1_000;
    const result = applyInteractionAction(
      settleInteractionPage(session, nowMs - 500),
      limits,
      { layoutIds, playlistIds: [] },
      { action: "open_layout", layoutId },
      nowMs,
    );
    expect(result.result).toBe("navigated");
    session = result.session;
  }
  expect(session.history).toHaveLength(INTERACTION_HISTORY_LIMIT);
  expect(session.history[0]).toEqual(startPage);
  expect(currentInteractionPage(session)).toEqual({
    kind: "layout",
    layoutId: "page-49",
  });
});
