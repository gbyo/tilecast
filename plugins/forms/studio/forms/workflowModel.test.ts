import { describe, expect, it } from "vitest";
import type { FormView, FormWorkflow } from "../types";
import {
  addButton,
  addStatus,
  EXPIRED_KEY,
  fromSteps,
  moveToGroup,
  pathToScreens,
  removeStatus,
  reorderStatus,
  reviewChoice,
  standardWorkflow,
  stepEffects,
  stepKeys,
  stepProblems,
  stepWarnings,
  submitsToScreens,
  toSteps,
  update,
  viewsToSave,
  waitingCount,
  whoOptions,
  withReviewChoice,
  type StepStatus,
} from "./workflowModel";

const state = (
  key: string,
  label: string,
  flags: Partial<FormWorkflow["states"][number]> = {},
) => ({
  key,
  label,
  position: 0,
  eligibleForOutput: false,
  initial: false,
  terminal: false,
  recordCount: 0,
  removable: true,
  ...flags,
});

const move = (
  from: string,
  to: string,
  requiredCapability: "submit" | "review" | "approve" | "manage" | "view_all",
  label = "Go",
) => ({ from, to, label, requiredCapability, position: 0 });

/** What the Server gives a new form. */
const standard: FormWorkflow = {
  states: [
    state("draft", "Draft", { initial: true }),
    state("submitted", "Submitted", { recordCount: 3 }),
    state("changes_requested", "Changes requested"),
    state("approved", "Approved", { eligibleForOutput: true, recordCount: 12 }),
    state("rejected", "Rejected", { terminal: true }),
    state(EXPIRED_KEY, "Expired", { terminal: true }),
  ].map((entry, position) => ({ ...entry, position })),
  transitions: [
    move("draft", "submitted", "submit", "Submit"),
    move("submitted", "approved", "approve", "Approve"),
    move("submitted", "rejected", "approve", "Reject"),
    move("submitted", "changes_requested", "review", "Request changes"),
    move("changes_requested", "submitted", "submit", "Resubmit"),
    move("approved", EXPIRED_KEY, "manage", "Expire"),
  ].map((entry, position) => ({ ...entry, position })),
};

const approvedView: FormView = {
  id: "v1",
  key: "approved",
  name: "Approved",
  includedStates: ["approved"],
  fieldFilters: [],
  timeFilter: { enabled: false },
  sort: [],
  outputFields: [],
  recordLimit: 100,
  position: 0,
};

const byName = (steps: StepStatus[], label: string) =>
  steps.find((step) => step.label === label)!;

/** What a save sends, without the counts only the Server sends back. */
const sent = (workflow: FormWorkflow): FormWorkflow => ({
  ...workflow,
  states: workflow.states.map((entry) => {
    const next: Partial<typeof entry> = { ...entry };
    delete next.recordCount;
    delete next.removable;
    return next as typeof entry;
  }),
});

describe("review choice", () => {
  it("recognizes the standard steps whatever they are called", () => {
    expect(reviewChoice(standard)).toEqual({
      mode: "approval",
      requestChanges: true,
    });
    const renamed = {
      ...standard,
      states: standard.states.map((entry) => ({ ...entry, label: "X" })),
      transitions: [...standard.transitions].reverse(),
    };
    expect(reviewChoice(renamed)?.mode).toBe("approval");
  });

  it("goes to each choice and back", () => {
    for (const mode of ["approval", "direct"] as const) {
      for (const requestChanges of [true, false]) {
        const choice = { mode, requestChanges };
        const changed = withReviewChoice(standard, choice, "Request changes");
        expect(reviewChoice(changed)).toEqual(choice);
        const back = withReviewChoice(
          changed,
          { mode: "approval", requestChanges: true },
          "Request changes",
        );
        expect(back).toEqual(standard);
      }
    }
  });

  it("keeps every status and the decisions waiting responses need", () => {
    const direct = withReviewChoice(
      standard,
      { mode: "direct", requestChanges: true },
      "Request changes",
    );
    expect(direct.states).toEqual(standard.states);
    expect(
      direct.transitions.filter(({ from }) => from === "submitted"),
    ).toEqual(standard.transitions.filter(({ from }) => from === "submitted"));
    expect(submitsToScreens(standard)).toBe(false);
    expect(submitsToScreens(direct)).toBe(true);
    expect(waitingCount(direct)).toBe(3);
  });

  it.each<[string, FormWorkflow]>([
    [
      "an added status",
      { ...standard, states: [...standard.states, state("legal", "Legal")] },
    ],
    [
      "a different approver",
      {
        ...standard,
        transitions: standard.transitions.map((entry) =>
          entry.to === "approved"
            ? { ...entry, requiredCapability: "review" as const }
            : entry,
        ),
      },
    ],
    [
      "a removed button",
      { ...standard, transitions: standard.transitions.slice(1) },
    ],
  ])("treats %s as steps of its own", (_name, workflow) => {
    expect(reviewChoice(workflow)).toBeUndefined();
  });

  it("names the shortest way to screens", () => {
    expect(pathToScreens(standard)).toEqual(["Draft", "Submitted", "Approved"]);
  });
});

describe("steps", () => {
  it("returns an unedited workflow unchanged", () => {
    expect(fromSteps(toSteps(standard))).toEqual(sent(standard));
  });

  it("keeps flags and people that the editor would not choose itself", () => {
    const unusual: FormWorkflow = {
      states: [
        state("open", "Open", { initial: true, eligibleForOutput: true }),
        state("done", "Done", {
          position: 1,
          eligibleForOutput: true,
          terminal: true,
        }),
      ],
      transitions: [move("open", "done", "view_all")],
    };
    const steps = toSteps(unusual);
    expect(steps.map(({ group }) => group)).toEqual(["screens", "screens"]);
    expect(whoOptions(steps[0]!, steps[0]!.buttons[0])).toEqual([
      "view_all",
      "manage",
    ]);
    expect(fromSteps(steps)).toEqual(sent(unusual));
  });

  it("puts each status where its responses are", () => {
    expect(toSteps(standard).map(({ group }) => group)).toEqual([
      "submitter",
      "review",
      "submitter",
      "screens",
      "closed",
      "closed",
    ]);
  });

  it("gives new statuses keys the Server accepts", () => {
    let steps = toSteps(standard);
    for (const label of ["Approved", "Одобрено", "2nd check", "a".repeat(80)]) {
      const added = addStatus(steps, "review");
      steps = update(added.steps, added.status.uid, { label });
    }
    const keys = [...stepKeys(steps).values()];
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
    expect(keys).toContain("approved_2");
  });

  it("keeps a stored key when the status is renamed", () => {
    const steps = toSteps(standard);
    const renamed = update(steps, byName(steps, "Approved").uid, {
      label: "Live",
    });
    expect(fromSteps(renamed).states[3]).toMatchObject({
      key: "approved",
      label: "Live",
    });
  });

  it("changes flags and people when a status moves to another group", () => {
    const steps = toSteps(standard);
    const { uid } = byName(steps, "Submitted");
    const moved = byName(moveToGroup(steps, uid, "screens", "v1"), "Submitted");
    expect(moved).toMatchObject({
      eligible: true,
      terminal: false,
      addToView: "v1",
    });
    // A reviewer's button would keep the response in Approvals.
    expect(moved.buttons.map(({ who }) => who)).toEqual([
      "manage",
      "manage",
      "manage",
    ]);
  });

  it("gives the submitter one button only", () => {
    const steps = toSteps(standard);
    const draft = byName(steps, "Draft");
    expect(whoOptions(draft)).toEqual(["manage"]);
    expect(whoOptions(draft, draft.buttons[0])).toEqual(["submit", "manage"]);
    const review = byName(steps, "Submitted");
    const moved = moveToGroup(steps, review.uid, "submitter");
    expect(
      byName(moved, "Submitted").buttons.filter(({ who }) => who === "submit"),
    ).toHaveLength(1);
  });

  it("leads a new button to an unused status", () => {
    const added = addStatus(toSteps(standard), "review");
    const result = addButton(added.steps, added.status.uid, () => "Approve");
    expect(result.button).toMatchObject({
      label: "Approve",
      to: byName(added.steps, "Approved").uid,
      who: "approve",
    });
  });

  it("removes a status with the buttons that led to it", () => {
    const steps = toSteps(standard);
    const next = removeStatus(steps, byName(steps, "Rejected").uid);
    expect(
      fromSteps(next).transitions.some(({ to }) => to === "rejected"),
    ).toBe(false);
  });

  it("reorders within a group and skips the others", () => {
    const steps = toSteps(standard);
    const next = reorderStatus(
      steps,
      byName(steps, "Changes requested").uid,
      -1,
    );
    expect(next[0]!.label).toBe("Changes requested");
    expect(next[2]!.label).toBe("Draft");
    expect(reorderStatus(steps, steps[0]!.uid, -1)).toBe(steps);
  });
});

describe("checks", () => {
  it("finds nothing wrong with the standard steps", () => {
    const steps = toSteps(standard);
    expect(stepProblems(steps).size).toBe(0);
    expect(stepWarnings(steps, [approvedView]).size).toBe(0);
  });

  it("stops a save without names or with two buttons to one status", () => {
    const steps = toSteps(standard);
    const draft = byName(steps, "Draft");
    const [submit] = draft.buttons;
    const problems = stepProblems(
      update(steps, draft.uid, {
        label: " ",
        buttons: [submit!, { ...submit!, uid: "copy", label: "" }],
      }),
    );
    expect(problems.get(draft.uid)?.map(({ kind }) => kind)).toEqual([
      "noName",
      "noButtonName",
      "sameTarget",
    ]);
  });

  it("stops a save that returns responses the submitter cannot send", () => {
    const steps = toSteps(standard);
    const { uid } = byName(steps, "Approved");
    const moved = moveToGroup(steps, uid, "submitter");
    expect(stepProblems(moved).get(uid)).toEqual([{ kind: "noSubmit" }]);
    const [button] = byName(moved, "Approved").buttons;
    const given = update(moved, uid, {
      buttons: [{ ...button!, who: "submit" }],
    });
    expect(stepProblems(given).size).toBe(0);
  });

  it("points out a new status that leads nowhere and shows nowhere", () => {
    const review = addStatus(toSteps(standard), "review");
    expect(
      stepWarnings(review.steps, [approvedView]).get(review.status.uid),
    ).toEqual(["stuck", "unreachable"]);
    const screens = addStatus(toSteps(standard), "screens");
    expect(
      stepWarnings(screens.steps, [approvedView]).get(screens.status.uid),
    ).toEqual(["unreachable", "noView"]);
    // A form without views gives Widgets totals, so there is no view to miss.
    expect(stepWarnings(screens.steps, []).get(screens.status.uid)).toEqual([
      "unreachable",
    ]);
  });

  it("adds a new status to the view that should show it", () => {
    const { steps, status } = addStatus(toSteps(standard), "screens", "v1");
    const named = update(steps, status.uid, { label: "Featured" });
    expect(viewsToSave(named, [approvedView])).toEqual([
      expect.objectContaining({
        key: "approved",
        includedStates: ["approved", "featured"],
      }),
    ]);
    expect(viewsToSave(toSteps(standard), [approvedView])).toEqual([]);
  });

  it("says what a save changes on screens", () => {
    const steps = toSteps(standard);
    expect(stepEffects(standard, steps)).toEqual([]);
    const closed = moveToGroup(steps, byName(steps, "Approved").uid, "closed");
    expect(stepEffects(standard, closed)).toEqual([
      { kind: "leaves", label: "Approved", count: 12 },
    ]);
    const draft = byName(steps, "Draft");
    const direct = update(steps, draft.uid, {
      buttons: [{ ...draft.buttons[0]!, to: byName(steps, "Approved").uid }],
    });
    expect(stepEffects(standard, direct)).toEqual([{ kind: "unreviewed" }]);
    const returned = byName(steps, "Changes requested");
    const resubmitted = update(steps, returned.uid, {
      buttons: [{ ...returned.buttons[0]!, to: byName(steps, "Approved").uid }],
    });
    expect(stepEffects(standard, resubmitted)).toEqual([
      { kind: "unreviewed" },
    ]);
  });
});

describe("standard steps", () => {
  const labels = { states: {}, moves: {} };

  it("offers them back only when nothing depends on the other statuses", () => {
    const extra = (flags = {}) => ({
      ...standard,
      states: [...standard.states, state("legal", "Legal", flags)],
    });
    const restored = standardWorkflow(extra(), labels);
    expect(restored && reviewChoice(restored)).toEqual({
      mode: "approval",
      requestChanges: true,
    });
    expect(
      standardWorkflow(extra({ recordCount: 1, removable: false }), labels),
    ).toBeUndefined();
    expect(standardWorkflow(standard, labels)).toBeUndefined();
  });
});
