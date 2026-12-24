import type {
  FormCapability,
  FormView,
  FormViewInput,
  FormWorkflow,
  FormWorkflowState,
  FormWorkflowTransition,
} from "../types";
import { slugifyKey } from "./formKeys";
import { initialState, reviewStates } from "./formStatus";

// The Server stores states and transitions. Studio shows the two usual ways to
// review as one choice, and everything else as statuses that hold their own
// buttons. Nothing here changes a part of the workflow that nobody edited.

/** The Server moves a response here when its end date passes. */
export const EXPIRED_KEY = "expired";
export const MAX_STATUSES = 16;
export const MAX_BUTTONS = 48;

// --- Review choice ---

export type ReviewChoice = {
  mode: "approval" | "direct";
  requestChanges: boolean;
};

type StandardState = Pick<
  FormWorkflowState,
  "key" | "initial" | "eligibleForOutput" | "terminal"
>;

const standardState = (
  key: string,
  flags: Partial<StandardState> = {},
): StandardState => ({
  key,
  initial: false,
  eligibleForOutput: false,
  terminal: false,
  ...flags,
});

// These mirror defaultWorkflow in plugins/forms/server/workflow.go.
const STANDARD_STATES = [
  standardState("draft", { initial: true }),
  standardState("submitted"),
  standardState("changes_requested"),
  standardState("approved", { eligibleForOutput: true }),
  standardState("rejected", { terminal: true }),
  standardState(EXPIRED_KEY, { terminal: true }),
];

const REQUEST_CHANGES = {
  from: "submitted",
  to: "changes_requested",
  requiredCapability: "review",
} as const;

type Move = Pick<FormWorkflowTransition, "from" | "to" | "requiredCapability">;

function standardMoves({ mode, requestChanges }: ReviewChoice): Move[] {
  const to = mode === "direct" ? "approved" : "submitted";
  return [
    { from: "draft", to, requiredCapability: "submit" },
    { from: "submitted", to: "approved", requiredCapability: "approve" },
    { from: "submitted", to: "rejected", requiredCapability: "approve" },
    ...(requestChanges ? [REQUEST_CHANGES] : []),
    { from: "changes_requested", to, requiredCapability: "submit" },
    { from: "approved", to: EXPIRED_KEY, requiredCapability: "manage" },
  ];
}

const moveId = (move: Move) =>
  `${move.from} ${move.to} ${move.requiredCapability}`;

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((value) => b.includes(value));

function hasStandardStates(workflow: FormWorkflow): boolean {
  return (
    workflow.states.length === STANDARD_STATES.length &&
    STANDARD_STATES.every((standard) =>
      workflow.states.some(
        (state) =>
          state.key === standard.key &&
          state.initial === standard.initial &&
          state.eligibleForOutput === standard.eligibleForOutput &&
          state.terminal === standard.terminal,
      ),
    )
  );
}

/** How the form is reviewed, or undefined when it has steps of its own. */
export function reviewChoice(workflow: FormWorkflow): ReviewChoice | undefined {
  if (!hasStandardStates(workflow)) return undefined;
  const moves = workflow.transitions.map(moveId);
  for (const mode of ["approval", "direct"] as const) {
    for (const requestChanges of [true, false]) {
      const choice = { mode, requestChanges };
      if (sameSet(moves, standardMoves(choice).map(moveId))) return choice;
    }
  }
  return undefined;
}

/**
 * The workflow with another review choice. Every status stays, so responses
 * that already wait keep their decisions, and the names people gave stay too.
 */
export function withReviewChoice(
  workflow: FormWorkflow,
  choice: ReviewChoice,
  requestChangesLabel: string,
): FormWorkflow {
  const target = choice.mode === "direct" ? "approved" : "submitted";
  const isRequest = (transition: FormWorkflowTransition) =>
    transition.from === REQUEST_CHANGES.from &&
    transition.to === REQUEST_CHANGES.to;
  const kept = workflow.transitions
    .filter((transition) => choice.requestChanges || !isRequest(transition))
    .map((transition) =>
      transition.requiredCapability === "submit"
        ? { ...transition, to: target }
        : transition,
    );
  if (choice.requestChanges && !kept.some(isRequest)) {
    const last = kept.map(({ from }) => from).lastIndexOf("submitted");
    kept.splice(last + 1, 0, {
      ...REQUEST_CHANGES,
      label: requestChangesLabel,
      position: 0,
    });
  }
  return { ...workflow, transitions: positioned(kept) };
}

/** How many responses wait for a reviewer. */
export function waitingCount(workflow: FormWorkflow): number {
  const waiting = reviewStates(workflow);
  return workflow.states
    .filter(({ key }) => waiting.includes(key))
    .reduce((sum, state) => sum + (state.recordCount ?? 0), 0);
}

/** Whether sending the form puts the answers on screens with no decision. */
export function submitsToScreens(workflow: FormWorkflow): boolean {
  const start = initialState(workflow)?.key;
  const to = workflow.transitions.find(
    (transition) =>
      transition.from === start && transition.requiredCapability === "submit",
  )?.to;
  return workflow.states.some(
    (state) => state.key === to && state.eligibleForOutput,
  );
}

/** The statuses from which a submitter sends a response past review. */
function submitsPastReview({ states, transitions }: FormWorkflow): string[] {
  const ready = new Set(
    states.filter((state) => state.eligibleForOutput).map(({ key }) => key),
  );
  return transitions
    .filter(
      ({ to, requiredCapability }) =>
        requiredCapability === "submit" && ready.has(to),
    )
    .map(({ from }) => from);
}

/** The shortest way from a new response to screens, as status names. */
export function pathToScreens(workflow: FormWorkflow): string[] {
  const start = initialState(workflow);
  if (!start) return [];
  const byKey = new Map(workflow.states.map((state) => [state.key, state]));
  const queue = [[start]];
  const seen = new Set([start.key]);
  for (const path of queue) {
    const last = path[path.length - 1]!;
    if (last.eligibleForOutput) return path.map(({ label }) => label);
    for (const { from, to } of workflow.transitions) {
      const next = byKey.get(to);
      if (from !== last.key || !next || seen.has(to)) continue;
      seen.add(to);
      queue.push([...path, next]);
    }
  }
  return [];
}

// --- Steps ---

export const STATUS_GROUPS = [
  "submitter",
  "review",
  "screens",
  "closed",
] as const;

/** Where a response is while it has a status. */
export type StatusGroup = (typeof STATUS_GROUPS)[number];

export type StepButton = {
  uid: string;
  label: string;
  /** The uid of the status it leads to. */
  to: string;
  who: FormCapability;
};

export type StepStatus = {
  uid: string;
  /** Empty until the Server has the status. It never changes after that. */
  key: string;
  label: string;
  group: StatusGroup;
  initial: boolean;
  // The stored flags. A status that is moved to another group takes that
  // group's flags, and any other status keeps what it had.
  eligible: boolean;
  terminal: boolean;
  records: number;
  buttons: StepButton[];
  /** Add the status to this view when the steps are saved. */
  addToView?: string;
};

let counter = 0;
const newUid = () => `step-${(counter += 1)}`;

function groupOf(
  state: FormWorkflowState,
  transitions: FormWorkflowTransition[],
): StatusGroup {
  if (state.eligibleForOutput) return "screens";
  if (state.terminal) return "closed";
  const withSubmitter = transitions.some(
    ({ from, requiredCapability }) =>
      from === state.key && requiredCapability === "submit",
  );
  return withSubmitter || state.initial ? "submitter" : "review";
}

export function toSteps(workflow: FormWorkflow): StepStatus[] {
  const uids = new Map(workflow.states.map(({ key }) => [key, newUid()]));
  return workflow.states.map((state) => ({
    uid: uids.get(state.key)!,
    key: state.key,
    label: state.label,
    group: groupOf(state, workflow.transitions),
    initial: state.initial,
    eligible: state.eligibleForOutput,
    terminal: state.terminal,
    records: state.recordCount ?? 0,
    buttons: workflow.transitions
      .filter(({ from, to }) => from === state.key && uids.has(to))
      .map((transition) => ({
        uid: newUid(),
        label: transition.label,
        to: uids.get(transition.to)!,
        who: transition.requiredCapability,
      })),
  }));
}

/** Each status's key. A new status gets one from its name. */
export function stepKeys(steps: StepStatus[]): Map<string, string> {
  const keys = new Map<string, string>();
  const taken = new Set(steps.map(({ key }) => key).filter(Boolean));
  for (const { uid, key, label } of steps) {
    if (key) {
      keys.set(uid, key);
      continue;
    }
    // A name without Latin letters gives no key of its own.
    const base = /[a-z]/i.test(label)
      ? slugifyKey(label).slice(0, 40).replace(/_+$/, "")
      : "status";
    let candidate = base;
    for (let next = 2; taken.has(candidate); next += 1) {
      const suffix = `_${next}`;
      candidate = `${base.slice(0, 40 - suffix.length)}${suffix}`;
    }
    taken.add(candidate);
    keys.set(uid, candidate);
  }
  return keys;
}

export function fromSteps(steps: StepStatus[]): FormWorkflow {
  const keys = stepKeys(steps);
  return {
    states: steps.map((step, position) => ({
      key: keys.get(step.uid)!,
      label: step.label.trim(),
      position,
      eligibleForOutput: step.eligible,
      initial: step.initial,
      terminal: step.terminal,
    })),
    transitions: positioned(
      steps.flatMap((step) =>
        step.buttons.map((button) => ({
          from: keys.get(step.uid)!,
          to: keys.get(button.to)!,
          label: button.label.trim(),
          requiredCapability: button.who,
          position: 0,
        })),
      ),
    ),
  };
}

function positioned(
  transitions: FormWorkflowTransition[],
): FormWorkflowTransition[] {
  return transitions.map((transition, position) => ({
    ...transition,
    position,
  }));
}

const GROUP_FLAGS: Record<
  StatusGroup,
  Pick<StepStatus, "eligible" | "terminal">
> = {
  submitter: { eligible: false, terminal: false },
  review: { eligible: false, terminal: false },
  screens: { eligible: true, terminal: false },
  closed: { eligible: false, terminal: true },
};

/**
 * Who may be given a button in each group. A reviewer's button marks a
 * response as waiting for review, so only the review group offers it.
 */
const GROUP_WHO: Record<StatusGroup, FormCapability[]> = {
  submitter: ["submit", "manage"],
  review: ["review", "approve", "manage"],
  screens: ["manage"],
  closed: ["manage"],
};

/** Who a button can be given to. What it has now always stays available. */
export function whoOptions(
  status: StepStatus,
  button?: StepButton,
): FormCapability[] {
  // The submitter gets one button, because their form has one place for it.
  const taken = status.buttons.some(
    (other) => other !== button && other.who === "submit",
  );
  const options = GROUP_WHO[status.group].filter(
    (who) => who !== "submit" || !taken,
  );
  return button && !options.includes(button.who)
    ? [button.who, ...options]
    : options;
}

/** The statuses a button can lead to, without those another button has. */
export function targetOptions(
  steps: StepStatus[],
  status: StepStatus,
  button?: StepButton,
): StepStatus[] {
  const used = new Set(
    status.buttons.filter((other) => other !== button).map(({ to }) => to),
  );
  return steps.filter(
    ({ uid }) => uid === button?.to || (uid !== status.uid && !used.has(uid)),
  );
}

/** A new button leads to where a response usually goes next. */
export function addButton(
  steps: StepStatus[],
  uid: string,
  label: (who: FormCapability) => string,
): { steps: StepStatus[]; button?: StepButton } {
  const status = steps.find((step) => step.uid === uid)!;
  const targets = targetOptions(steps, status);
  const wanted: StatusGroup =
    status.group === "submitter"
      ? "review"
      : status.group === "review"
        ? "screens"
        : "closed";
  const to = targets.find(({ group }) => group === wanted) ?? targets[0];
  if (!to) return { steps };
  const options = whoOptions(status);
  const who = options.includes("approve") ? "approve" : options[0]!;
  const button = { uid: newUid(), label: label(who), to: to.uid, who };
  return {
    steps: update(steps, uid, {
      buttons: [...status.buttons, button],
    }),
    button,
  };
}

export function update(
  steps: StepStatus[],
  uid: string,
  patch: Partial<StepStatus>,
): StepStatus[] {
  return steps.map((step) => (step.uid === uid ? { ...step, ...patch } : step));
}

export function addStatus(
  steps: StepStatus[],
  group: StatusGroup,
  view?: string,
): { steps: StepStatus[]; status: StepStatus } {
  const status: StepStatus = {
    uid: newUid(),
    key: "",
    label: "",
    group,
    initial: false,
    ...GROUP_FLAGS[group],
    records: 0,
    buttons: [],
    ...(group === "screens" && view ? { addToView: view } : {}),
  };
  const last = steps.map((step) => step.group).lastIndexOf(group);
  const at = last < 0 ? steps.length : last + 1;
  return {
    steps: [...steps.slice(0, at), status, ...steps.slice(at)],
    status,
  };
}

/** Moves a status to another group, and gives its buttons to people there. */
export function moveToGroup(
  steps: StepStatus[],
  uid: string,
  group: StatusGroup,
  view?: string,
): StepStatus[] {
  const status = steps.find((step) => step.uid === uid)!;
  if (status.group === group) return steps;
  const next = { ...status, group, ...GROUP_FLAGS[group], buttons: [] };
  const buttons: StepButton[] = [];
  for (const button of status.buttons) {
    const options = whoOptions({ ...next, buttons });
    buttons.push({
      ...button,
      who: options.includes(button.who)
        ? button.who
        : options.includes("approve")
          ? "approve"
          : options[0]!,
    });
  }
  return update(steps, uid, {
    ...GROUP_FLAGS[group],
    group,
    buttons,
    addToView: group === "screens" ? view : undefined,
  });
}

/** Swaps a status with its neighbor in the same group. */
export function reorderStatus(
  steps: StepStatus[],
  uid: string,
  delta: -1 | 1,
): StepStatus[] {
  const index = steps.findIndex((step) => step.uid === uid);
  const { group } = steps[index]!;
  let other = index + delta;
  while (steps[other] && steps[other]!.group !== group) other += delta;
  if (!steps[other]) return steps;
  const next = [...steps];
  [next[index], next[other]] = [next[other]!, next[index]!];
  return next;
}

/** Removes a status and every button that led to it. */
export function removeStatus(steps: StepStatus[], uid: string): StepStatus[] {
  return steps
    .filter((step) => step.uid !== uid)
    .map((step) =>
      step.buttons.some(({ to }) => to === uid)
        ? { ...step, buttons: step.buttons.filter(({ to }) => to !== uid) }
        : step,
    );
}

export function setInitial(steps: StepStatus[], uid: string): StepStatus[] {
  return steps.map((step) => ({ ...step, initial: step.uid === uid }));
}

/** A view with no statuses of its own shows approved responses. */
const viewStates = (view: FormView) =>
  view.includedStates.length > 0 ? view.includedStates : ["approved"];

export function viewsShowing(views: FormView[], key: string): FormView[] {
  return key ? views.filter((view) => viewStates(view).includes(key)) : [];
}

/** The views to save so they show the statuses that were added to them. */
export function viewsToSave(
  steps: StepStatus[],
  views: FormView[],
): FormViewInput[] {
  const keys = stepKeys(steps);
  return views.flatMap(({ id, ...view }) => {
    const added = steps
      .filter((step) => step.group === "screens" && step.addToView === id)
      .map(({ uid }) => keys.get(uid)!);
    return added.length > 0
      ? [
          {
            ...view,
            includedStates: [
              ...new Set([...viewStates({ id, ...view }), ...added]),
            ],
          },
        ]
      : [];
  });
}

export type StepProblem =
  | { kind: "noName" }
  /** The submitter cannot edit a response without a button of their own. */
  | { kind: "noSubmit" }
  | { kind: "noButtonName"; button: string }
  | { kind: "sameTarget"; button: string };

/** What stops the steps from being saved, by status. */
export function stepProblems(steps: StepStatus[]): Map<string, StepProblem[]> {
  const problems = new Map<string, StepProblem[]>();
  for (const status of steps) {
    const found: StepProblem[] = [];
    if (!status.label.trim()) found.push({ kind: "noName" });
    if (
      status.group === "submitter" &&
      !status.initial &&
      !status.buttons.some(({ who }) => who === "submit")
    ) {
      found.push({ kind: "noSubmit" });
    }
    const targets = new Set<string>();
    for (const button of status.buttons) {
      if (!button.label.trim()) {
        found.push({ kind: "noButtonName", button: button.uid });
      }
      if (targets.has(button.to)) {
        found.push({ kind: "sameTarget", button: button.uid });
      }
      targets.add(button.to);
    }
    if (found.length > 0) problems.set(status.uid, found);
  }
  return problems;
}

export type StepWarning = "stuck" | "unreachable" | "noView";

/**
 * What probably is not meant, by status. It does not stop a save. A form
 * without views shows only totals, so no status needs one there.
 */
export function stepWarnings(
  steps: StepStatus[],
  views: FormView[],
): Map<string, StepWarning[]> {
  const reached = new Set(
    steps.flatMap(({ uid, buttons }) =>
      buttons.filter(({ to }) => to !== uid).map(({ to }) => to),
    ),
  );
  const warnings = new Map<string, StepWarning[]>();
  for (const status of steps) {
    const found: StepWarning[] = [];
    const moves = status.initial || status.group === "review";
    if (moves && status.buttons.length === 0) found.push("stuck");
    if (
      !status.initial &&
      !reached.has(status.uid) &&
      status.key !== EXPIRED_KEY
    ) {
      found.push("unreachable");
    }
    if (
      status.eligible &&
      !status.addToView &&
      views.length > 0 &&
      viewsShowing(views, status.key).length === 0
    ) {
      found.push("noView");
    }
    if (found.length > 0) warnings.set(status.uid, found);
  }
  return warnings;
}

export type StepEffect =
  | { kind: "leaves" | "enters"; label: string; count: number }
  | { kind: "unreviewed" };

/** What a save changes on screens at once. */
export function stepEffects(
  before: FormWorkflow,
  steps: StepStatus[],
): StepEffect[] {
  const was = new Map(before.states.map((state) => [state.key, state]));
  const effects = steps.flatMap((step): StepEffect[] => {
    const stored = was.get(step.key);
    if (!stored || !step.records || stored.eligibleForOutput === step.eligible)
      return [];
    return [
      {
        kind: step.eligible ? "enters" : "leaves",
        label: step.label.trim(),
        count: step.records,
      },
    ];
  });
  const unreviewed = new Set(submitsPastReview(before));
  if (submitsPastReview(fromSteps(steps)).some((key) => !unreviewed.has(key))) {
    effects.push({ kind: "unreviewed" });
  }
  return effects;
}

/**
 * The standard steps, when the form can have them back: a status that holds
 * responses or that a view uses cannot be deleted.
 */
export function standardWorkflow(
  workflow: FormWorkflow,
  labels: {
    states: Record<string, string>;
    moves: Record<string, string>;
  },
): FormWorkflow | undefined {
  if (reviewChoice(workflow)) return undefined;
  const byKey = new Map(workflow.states.map((state) => [state.key, state]));
  const standardKeys = new Set(STANDARD_STATES.map(({ key }) => key));
  const stuck = workflow.states.some(
    ({ key, removable }) => !standardKeys.has(key) && removable === false,
  );
  const start = initialState(workflow);
  const startMoves =
    start && start.key !== "draft" && (start.recordCount ?? 0) > 0;
  if (stuck || startMoves) return undefined;
  return {
    states: STANDARD_STATES.map((standard, position) => ({
      ...standard,
      position,
      label: byKey.get(standard.key)?.label ?? labels.states[standard.key]!,
      recordCount: byKey.get(standard.key)?.recordCount ?? 0,
      removable: byKey.get(standard.key)?.removable ?? true,
    })),
    transitions: standardMoves({ mode: "approval", requestChanges: true }).map(
      (move, position) => ({
        ...move,
        position,
        label:
          workflow.transitions.find(
            ({ from, to }) => from === move.from && to === move.to,
          )?.label ?? labels.moves[`${move.from} ${move.to}`]!,
      }),
    ),
  };
}
