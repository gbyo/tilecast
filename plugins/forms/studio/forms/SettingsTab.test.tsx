// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter } from "react-router";
import {
  StudioSessionProvider,
  testStudioSession,
} from "@tilecast/studio/testing";
import { formsApi } from "../api";
import type { FormDataSource, FormWorkflow } from "../types";
import { SettingsTab } from "./SettingsTab";

class RequestWithoutSignal extends globalThis.Request {
  constructor(input: RequestInfo | URL, init: RequestInit = {}) {
    const rest = { ...init };
    delete (rest as { signal?: unknown }).signal;
    super(input, rest);
  }
}
globalThis.Request = RequestWithoutSignal;

beforeEach(() => {
  vi.spyOn(formsApi, "listFormAccess").mockResolvedValue([
    {
      userId: "u1",
      name: "Mia",
      username: "mia",
      role: "editor",
      capabilities: ["manage"],
      isCreator: true,
      isGlobalOwner: false,
    },
    {
      userId: "u2",
      name: "Sam",
      username: "sam",
      role: "viewer",
      capabilities: ["review"],
      isCreator: false,
      isGlobalOwner: false,
    },
  ]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const STATES: [string, string, number][] = [
  ["draft", "Draft", 0],
  ["submitted", "Submitted", 2],
  ["changes_requested", "Changes requested", 0],
  ["approved", "Approved", 12],
  ["rejected", "Rejected", 0],
  ["expired", "Expired", 0],
];
const MOVES = [
  ["draft", "submitted", "submit", "Submit"],
  ["submitted", "approved", "approve", "Approve"],
  ["submitted", "rejected", "approve", "Reject"],
  ["submitted", "changes_requested", "review", "Request changes"],
  ["changes_requested", "submitted", "submit", "Resubmit"],
  ["approved", "expired", "manage", "Expire"],
] as const;

const workflow: FormWorkflow = {
  states: STATES.map(([key, label, recordCount], position) => ({
    key,
    label,
    position,
    recordCount,
    eligibleForOutput: key === "approved",
    initial: key === "draft",
    terminal: key === "rejected" || key === "expired",
    removable: recordCount === 0 && key !== "draft",
  })),
  transitions: MOVES.map(([from, to, requiredCapability, label], position) => ({
    from,
    to,
    requiredCapability,
    label,
    position,
  })),
};

const form: FormDataSource = {
  id: "f1",
  name: "Announcements",
  description: "",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  draftSchema: { fields: [] },
  workflow,
  views: [
    {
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
    },
  ],
  grantedCapabilities: ["manage"],
};

function renderSettings(overrides: Partial<FormDataSource> = {}, search = "") {
  const shown = { ...form, ...overrides };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(
    [{ path: "/", element: <SettingsTab form={shown} csrf="token" /> }],
    { initialEntries: [`/?tab=settings${search}`] },
  );
  render(
    <QueryClientProvider client={client}>
      <StudioSessionProvider session={testStudioSession("editor")}>
        <RouterProvider router={router} />
      </StudioSessionProvider>
    </QueryClientProvider>,
  );
  return router;
}

const stubSave = () =>
  vi
    .spyOn(formsApi, "configureFormWorkflow")
    .mockImplementation((_id, next) =>
      Promise.resolve({ ...form, workflow: next }),
    );

const moves = (saved: FormWorkflow) =>
  saved.transitions.map(({ from, to }) => `${from} ${to}`);

describe("who can submit", () => {
  const everyone = { name: "Everyone with an account" };

  it("opens the form at once when responses are reviewed", async () => {
    const save = vi
      .spyOn(formsApi, "updateFormAudience")
      .mockResolvedValue({ ...form, everyoneCanSubmit: true });
    const user = userEvent.setup();
    renderSettings();
    expect(
      screen.getByRole("radio", { name: "Only people you add" }),
    ).toBeChecked();
    // There is nothing to share before the form is published.
    expect(screen.queryByLabelText("Link to the form")).toBeNull();
    await user.click(screen.getByRole("radio", everyone));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        "f1",
        { everyoneCanSubmit: true },
        "token",
      ),
    );
  });

  it("limits each person to one response", async () => {
    const save = vi
      .spyOn(formsApi, "updateFormAudience")
      .mockResolvedValue({ ...form, oneResponsePerPerson: true });
    const user = userEvent.setup();
    renderSettings();
    const once = screen.getByRole("switch", {
      name: "One response per person",
    });
    expect(once).not.toBeChecked();
    await user.click(once);
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        "f1",
        { oneResponsePerPerson: true },
        "token",
      ),
    );
  });

  it("asks first when nothing is reviewed", async () => {
    const save = vi.spyOn(formsApi, "updateFormAudience");
    const user = userEvent.setup();
    renderSettings({
      workflow: {
        ...workflow,
        transitions: workflow.transitions.map((entry) =>
          entry.requiredCapability === "submit"
            ? { ...entry, to: "approved" }
            : entry,
        ),
      },
    });
    await user.click(screen.getByRole("radio", everyone));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "This form has no review",
    );
    expect(save).not.toHaveBeenCalled();
  });
});

describe("people", () => {
  it("adds a person with the role that was picked", async () => {
    vi.spyOn(formsApi, "searchFormUsers").mockResolvedValue([
      { id: "u2", name: "Sam", username: "sam", role: "viewer" },
      { id: "u3", name: "Zoe", username: "zoe", role: "editor" },
    ]);
    const replace = vi
      .spyOn(formsApi, "replaceFormGrants")
      .mockResolvedValue([]);
    const user = userEvent.setup();
    renderSettings();
    await user.click(await screen.findByRole("button", { name: "Add person" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("button", { name: "Add" })).toBeDisabled();

    await user.type(dialog.getByLabelText("Person"), "z");
    await user.click(await screen.findByRole("option", { name: /Zoe/ }));
    await user.click(dialog.getByLabelText("Role"));
    await user.click(await screen.findByRole("option", { name: "Approver" }));
    await user.click(dialog.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(
        "f1",
        "u3",
        ["approve", "submit"],
        "token",
      ),
    );
  });

  it("removes a person's access", async () => {
    const replace = vi
      .spyOn(formsApi, "replaceFormGrants")
      .mockResolvedValue([]);
    const user = userEvent.setup();
    renderSettings();
    await user.click(
      await screen.findByRole("button", { name: "Actions for Sam" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Remove access" }),
    );
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith("f1", "u2", [], "token"),
    );
  });
});

describe("review settings", () => {
  it("shows the review choice and who can approve", async () => {
    renderSettings();
    expect(
      screen.getByRole("radio", { name: "Someone approves each response" }),
    ).toBeChecked();
    expect(
      screen.getByRole("switch", { name: "Reviewers can request changes" }),
    ).toBeChecked();
    expect(await screen.findByText("1 person can approve")).toBeInTheDocument();
  });

  it("warns before responses skip review, then keeps the waiting ones", async () => {
    const save = stubSave();
    const user = userEvent.setup();
    renderSettings({ everyoneCanSubmit: true });

    const direct = { name: "No review needed" };
    await user.click(screen.getByRole("radio", direct));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Everyone with an account can submit");
    expect(dialog).toHaveTextContent(
      "2 responses that wait now still need a decision.",
    );
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(save).not.toHaveBeenCalled();

    await user.click(screen.getByRole("radio", direct));
    await user.click(
      await screen.findByRole("button", { name: "Turn off review" }),
    );
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const saved = save.mock.calls[0]![1];
    expect(moves(saved)).toContain("draft approved");
    expect(moves(saved)).toContain("submitted approved");
    expect(saved.states).toHaveLength(6);
  });

  it("turns off requests for changes without a question", async () => {
    const save = stubSave();
    const user = userEvent.setup();
    renderSettings();
    await user.click(
      screen.getByRole("switch", { name: "Reviewers can request changes" }),
    );
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(moves(save.mock.calls[0]![1])).not.toContain(
      "submitted changes_requested",
    );
  });

  it("does not offer the choice for a form with its own steps", () => {
    renderSettings({
      workflow: { ...workflow, transitions: workflow.transitions.slice(0, 2) },
    });
    expect(screen.getByText("This form has its own steps")).toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: "No review needed" }),
    ).not.toBeInTheDocument();
    expect(
      within(
        screen.getByRole("list", {
          name: "Steps until a response is ready to use",
        }),
      )
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Draft", "Submitted", "Approved"]);
  });
});

describe("step editor", () => {
  it("adds a status that is ready to use to the view that shows it", async () => {
    const save = stubSave();
    const saveView = vi
      .spyOn(formsApi, "upsertFormView")
      .mockResolvedValue(form.views[0]!);
    const user = userEvent.setup();
    const router = renderSettings({}, "&steps=edit");
    expect(screen.getByRole("button", { name: "Save steps" })).toBeDisabled();

    await user.click(
      screen.getByRole("button", { name: "Add status to Ready to use" }),
    );
    const name = screen.getByLabelText("Status name");
    expect(name).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Save steps" }));
    // A status needs a name before anything is saved.
    expect(screen.getByText("Enter a name.")).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();

    await user.type(name, "Featured");
    expect(
      screen.getByRole("switch", { name: "Show in the Approved View" }),
    ).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Save steps" }));

    await waitFor(() => expect(saveView).toHaveBeenCalled());
    expect(save.mock.calls[0]![1].states).toContainEqual(
      expect.objectContaining({ key: "featured", eligibleForOutput: true }),
    );
    expect(saveView.mock.calls[0]![1].includedStates).toEqual([
      "approved",
      "featured",
    ]);
    // A finished save goes back without asking about unsaved changes.
    await waitFor(() =>
      expect(router.state.location.search).toBe("?tab=settings"),
    );
  });

  it("states which responses stop being ready to use before it saves", async () => {
    const save = stubSave();
    const user = userEvent.setup();
    renderSettings({}, "&steps=edit");
    await user.click(screen.getByRole("button", { name: "Edit Approved" }));
    await user.click(
      screen.getByRole("combobox", { name: "Where the response is" }),
    );
    await user.click(await screen.findByRole("option", { name: "Closed" }));
    // Another status has to be ready to use first.
    await user.click(screen.getByRole("button", { name: "Save steps" }));
    expect(
      screen.getByText("Add at least one status to Ready to use."),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Add status to Ready to use" }),
    );
    await user.type(screen.getByLabelText("Status name"), "Live");
    await user.click(screen.getByRole("button", { name: "Save steps" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "12 “Approved” responses are no longer ready to use.",
    );
    expect(save).not.toHaveBeenCalled();
  });

  it("says why a status cannot be deleted", async () => {
    const user = userEvent.setup();
    renderSettings({}, "&steps=edit");
    await user.click(screen.getByRole("button", { name: "Edit Submitted" }));
    expect(
      screen.getByText(
        "2 responses have this status, so it cannot be deleted.",
      ),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Actions for Submitted" }),
    );
    expect(
      await screen.findByRole("menuitem", { name: "Delete status" }),
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("asks before it drops changes", async () => {
    const user = userEvent.setup();
    const router = renderSettings({}, "&steps=edit");
    await user.click(screen.getByRole("button", { name: "Edit Draft" }));
    await user.type(screen.getByLabelText("Status name"), "s");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      await screen.findByText("Leave without saving?"),
    ).toBeInTheDocument();
    expect(router.state.location.search).toContain("steps=edit");
  });

  it("closes a status with Escape and returns focus to it", async () => {
    const user = userEvent.setup();
    renderSettings({}, "&steps=edit");
    await user.click(screen.getByRole("button", { name: "Edit Rejected" }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Edit Rejected" })).toHaveFocus();
  });
});
