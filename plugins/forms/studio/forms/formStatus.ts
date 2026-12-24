import type {
  FormCapability,
  FormWorkflow,
  FormWorkflowState,
  FormWorkflowTransition,
} from "../types";
import { hasCapability } from "./capabilities";

type StatusTone = "success" | "info" | "warning" | "danger" | "neutral";

// stateLabel resolves a workflow state key to its configured human label, falling back to the key.
export function stateLabel(
  workflow: FormWorkflow | undefined,
  key: string,
): string {
  const state = workflow?.states.find((candidate) => candidate.key === key);
  return state?.label ?? key;
}

// stateTone maps a workflow state to a StatusBadge tone using its configured semantics rather than
// hardcoded keys: output-eligible states read as success, terminal states as danger/neutral, the
// initial state as neutral, and everything else (in review) as info. The default "changes_requested"
// key is treated as a warning because it asks the submitter to act.
export function stateTone(
  workflow: FormWorkflow | undefined,
  key: string,
): StatusTone {
  const state = workflow?.states.find((candidate) => candidate.key === key);
  if (!state) return key === "changes_requested" ? "warning" : "neutral";
  if (state.eligibleForOutput) return "success";
  if (key === "changes_requested") return "warning";
  if (state.terminal) return key === "rejected" ? "danger" : "neutral";
  if (state.initial) return "neutral";
  return "info";
}

// isEditableState reports whether a state lets a submitter edit (it has an outgoing submit
// transition), mirroring the server's submitter-editable definition.
export function isEditableState(
  workflow: FormWorkflow | undefined,
  key: string,
): boolean {
  return Boolean(
    workflow?.transitions.some(
      (transition) =>
        transition.from === key && transition.requiredCapability === "submit",
    ),
  );
}

export function initialState(
  workflow: FormWorkflow | undefined,
): FormWorkflowState | undefined {
  return workflow?.states.find((state) => state.initial);
}

/** The states that wait for a reviewer, in workflow order. */
export function reviewStates(workflow: FormWorkflow): string[] {
  const from = workflow.transitions
    .filter(
      (transition) =>
        transition.requiredCapability === "review" ||
        transition.requiredCapability === "approve",
    )
    .map((transition) => transition.from);
  return Array.from(new Set(from));
}

/**
 * The move that approves a record in this state, when the caller can make it
 * without a note. The Server still decides.
 */
export function approval(
  workflow: FormWorkflow,
  granted: FormCapability[] | undefined,
  state: string,
): FormWorkflowTransition | undefined {
  return workflow.transitions.find(
    (transition) =>
      transition.from === state &&
      (transition.requiredCapability === "approve" ||
        transition.requiredCapability === "review") &&
      hasCapability(granted, transition.requiredCapability) &&
      !isEditableState(workflow, transition.to) &&
      workflow.states.some(
        (candidate) =>
          candidate.key === transition.to && candidate.eligibleForOutput,
      ),
  );
}
