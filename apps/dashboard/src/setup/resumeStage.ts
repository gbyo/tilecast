import type { SetupStage } from "./setupJourney";
import type { SetupJourney } from "./useSetupJourney";

/**
 * Where setup resumes when nothing names a step: the first stage whose work
 * is not done, so returning never repeats finished work.
 */
export function resumeStage(journey: SetupJourney): SetupStage {
  if (journey.recorded) return "playback";
  if (journey.target.state === "none") return "check";
  if (journey.target.state !== "ready") return "screen";
  const content = journey.stages.find((stage) => stage.id === "content");
  return content?.state === "done" ? "playback" : "content";
}
