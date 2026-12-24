// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { FormDataSourcePage } from "./FormDataSourcePage";
import {
  StudioSessionProvider,
  i18n,
  testStudioSession,
} from "@tilecast/studio/testing";
import { ApprovalsPage } from "./ApprovalsPage";
import { formsApi } from "./api";
import { ApiError } from "@tilecast/studio";

import type {
  FormCapability,
  FormDataSource,
  FormRecord,
  FormRecordDetail,
  FormWorkflow,
} from "./types";

/** Gives the page a desktop width, where the open response is beside the list. */
const wideScreen = () =>
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: query.includes("min-width"),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );

const page = (items: FormRecord[], stateCounts?: Record<string, number>) => ({
  items,
  total: items.length,
  stateCounts: stateCounts ?? { submitted: items.length },
  page: 1,
  pageSize: 25,
});

/** A Server with these responses, whose decisions take effect. */
function mockResponses(items: FormRecord[]) {
  let records = items;
  vi.spyOn(formsApi, "listFormRecords").mockImplementation((_id, params) => {
    const counts: Record<string, number> = {};
    for (const { state } of records) counts[state] = (counts[state] ?? 0) + 1;
    return Promise.resolve(
      page(
        records.filter(
          ({ state }) => !params?.states || params.states.includes(state),
        ),
        counts,
      ),
    );
  });
  vi.spyOn(formsApi, "getFormRecord").mockImplementation((_form, id) =>
    Promise.resolve(detail(records.find((item) => item.id === id))),
  );
  return vi
    .spyOn(formsApi, "transitionFormRecord")
    .mockImplementation((_form, id, { toState }) => {
      records = records.map((item) =>
        item.id === id ? { ...item, state: toState } : item,
      );
      return Promise.resolve(records.find((item) => item.id === id)!);
    });
}

const three = () => [
  record({ id: "a", displayTitle: "Ava" }),
  record({ id: "b", displayTitle: "Ben" }),
  record({ id: "c", displayTitle: "Cam" }),
];

const openResponse = (name: string) =>
  screen.findByRole("heading", { name, level: 2 });

class RequestWithoutSignal extends globalThis.Request {
  constructor(input: RequestInfo | URL, init: RequestInit = {}) {
    const rest = { ...init };
    delete (rest as { signal?: unknown }).signal;
    super(input, rest);
  }
}
globalThis.Request = RequestWithoutSignal;
globalThis.URL.createObjectURL = vi.fn(() => "blob:mock");

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const testSession = testStudioSession;

const workflow: FormWorkflow = {
  states: [
    {
      key: "draft",
      label: "Draft",
      position: 0,
      eligibleForOutput: false,
      initial: true,
      terminal: false,
    },
    {
      key: "submitted",
      label: "Submitted",
      position: 1,
      eligibleForOutput: false,
      initial: false,
      terminal: false,
    },
    {
      key: "changes_requested",
      label: "Changes requested",
      position: 2,
      eligibleForOutput: false,
      initial: false,
      terminal: false,
    },
    {
      key: "approved",
      label: "Approved",
      position: 3,
      eligibleForOutput: true,
      initial: false,
      terminal: false,
    },
  ],
  transitions: [
    {
      from: "submitted",
      to: "approved",
      label: "Approve",
      requiredCapability: "approve",
      position: 0,
    },
    {
      from: "submitted",
      to: "changes_requested",
      label: "Request changes",
      requiredCapability: "review",
      position: 1,
    },
  ],
};

const schema = {
  fields: [
    {
      key: "title",
      label: "Title",
      control: "short_text" as const,
      required: true,
    },
  ],
};

function form(capabilities: FormCapability[]): FormDataSource {
  return {
    id: "f1",
    name: "Announcements",
    description: "",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    draftSchema: schema,
    publishedRevision: {
      id: "r1",
      dataSourceId: "f1",
      revisionNumber: 1,
      title: "Announcement",
      description: "",
      schema,
      publishedAt: "2026-01-01T00:00:00Z",
    },
    workflow,
    views: [],
    grantedCapabilities: capabilities,
  };
}

function record(overrides: Partial<FormRecord> = {}): FormRecord {
  return {
    id: "rec1",
    dataSourceId: "f1",
    revisionId: "r1",
    state: "submitted",
    values: { title: "Hello" },
    submittedBy: "u2",
    submitterName: "Sam",
    displayTitle: "Hello",
    priority: 0,
    eligible: false,
    version: 3,
    createdAt: "2026-01-02T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

function detail(overrides: Partial<FormRecordDetail> = {}): FormRecordDetail {
  return {
    ...record(),
    revision: {
      id: "r1",
      dataSourceId: "f1",
      revisionNumber: 1,
      title: "Announcement",
      description: "",
      schema,
      publishedAt: "2026-01-01T00:00:00Z",
    },
    events: [],
    comments: [],
    attachments: [],
    canEdit: false,
    canComment: true,
    canDelete: false,
    availableTransitions: [
      {
        to: "approved",
        toLabel: "Approved",
        label: "Approve",
        requiredCapability: "approve",
        requiresNote: false,
      },
      {
        to: "changes_requested",
        toLabel: "Changes requested",
        label: "Request changes",
        requiredCapability: "review",
        requiresNote: true,
      },
    ],
    ...overrides,
  };
}

function renderReview(path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(
    [{ path: "/plugins/forms/:id", element: <FormDataSourcePage /> }],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={client}>
      <StudioSessionProvider session={testSession("editor")}>
        <RouterProvider router={router} />
      </StudioSessionProvider>
    </QueryClientProvider>,
  );
  return router;
}

describe("Responses tab and record review", () => {
  it("lists responses and opens a record for review", async () => {
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["review"]));
    vi.spyOn(formsApi, "listFormRecords").mockResolvedValue({
      items: [record()],
      total: 1,
      page: 1,
      pageSize: 25,
    });
    const getRecord = vi
      .spyOn(formsApi, "getFormRecord")
      .mockResolvedValue(detail());
    const user = userEvent.setup();
    renderReview("/plugins/forms/f1?tab=responses");

    // The list starts at the responses that wait for a decision.
    expect(
      await screen.findByRole("button", { name: /^To review/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await user.click(await screen.findByRole("link", { name: /Hello/ }));

    await waitFor(() => expect(getRecord).toHaveBeenCalledWith("f1", "rec1"));
    // The answers read as text, not as a form.
    const review = await screen.findByRole("article", { name: "Hello" });
    expect(within(review).getByRole("term")).toHaveTextContent("Title");
    expect(within(review).getByRole("definition")).toHaveTextContent("Hello");
    // Server-provided transitions render as buttons.
    expect(
      await screen.findByRole("button", { name: "Approve" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Request changes" }),
    ).toBeInTheDocument();
  });

  it("runs an approve transition with the current version", async () => {
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["approve"]));
    vi.spyOn(formsApi, "getFormRecord").mockResolvedValue(detail());
    const transition = vi
      .spyOn(formsApi, "transitionFormRecord")
      .mockResolvedValue(record({ state: "approved", version: 4 }));
    const user = userEvent.setup();
    renderReview("/plugins/forms/f1?tab=responses&record=rec1");

    await user.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(transition).toHaveBeenCalled());
    expect(transition.mock.calls[0]![2]).toMatchObject({
      toState: "approved",
      version: 3,
    });
  });

  it("shows a refused transition in the Studio language, not the server text", async () => {
    await i18n.changeLanguage("ru");
    try {
      vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["approve"]));
      vi.spyOn(formsApi, "getFormRecord").mockResolvedValue(detail());
      vi.spyOn(formsApi, "transitionFormRecord").mockRejectedValue(
        new ApiError("Server English text", 403, "forbidden"),
      );
      const user = userEvent.setup();
      renderReview("/plugins/forms/f1?tab=responses&record=rec1");

      await user.click(
        await screen.findByRole("button", { name: /Утвердить|Approve/ }),
      );
      expect(
        await screen.findByText(
          "Ваша роль не позволяет выполнить это действие.",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText("Server English text")).toBeNull();
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("requires a note before requesting changes", async () => {
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["review"]));
    vi.spyOn(formsApi, "getFormRecord").mockResolvedValue(detail());
    const transition = vi.spyOn(formsApi, "transitionFormRecord");
    const user = userEvent.setup();
    renderReview("/plugins/forms/f1?tab=responses&record=rec1");

    await user.click(
      await screen.findByRole("button", { name: "Request changes" }),
    );
    // The decision dialog states the requirement and keeps confirm disabled
    // until a note is entered.
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/note is required/i);
    const confirm = screen
      .getAllByRole("button", { name: "Request changes" })
      .find((button) => dialog.contains(button));
    expect(confirm).toBeDisabled();
    expect(transition).not.toHaveBeenCalled();
  });

  it("refreshes stale record state on a 409 while preserving the unsent note", async () => {
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["approve"]));
    const getRecord = vi
      .spyOn(formsApi, "getFormRecord")
      .mockResolvedValueOnce(detail({ displayTitle: "Original title" }))
      // The record changed elsewhere: the recover refetch returns the newer server version.
      .mockResolvedValue(
        detail({ displayTitle: "Changed remotely", version: 9 }),
      );
    vi.spyOn(formsApi, "transitionFormRecord").mockRejectedValue(
      new ApiError("conflict", 409, "conflict"),
    );
    const user = userEvent.setup();
    renderReview("/plugins/forms/f1?tab=responses&record=rec1");

    // Type a note in the decision dialog that must survive conflict recovery.
    await user.click(
      await screen.findByRole("button", { name: "Request changes" }),
    );
    const dialog = await screen.findByRole("dialog");
    const note = await screen.findByLabelText("Note");
    await user.type(note, "Looks good to me");
    const confirm = screen
      .getAllByRole("button", { name: "Request changes" })
      .find((button) => dialog.contains(button));
    await user.click(confirm!);

    expect(
      await screen.findByText(/changed since you opened it/i),
    ).toBeInTheDocument();
    // Stale local state is replaced with the fresh server record...
    await waitFor(() =>
      expect(screen.getAllByText("Changed remotely")).not.toHaveLength(0),
    );
    await waitFor(() => expect(getRecord.mock.calls.length).toBeGreaterThan(1));
    // ...but the unsent note is preserved for retry.
    expect(screen.getByLabelText("Note")).toHaveValue("Looks good to me");
  });

  it("opens the next response after a decision and says what was decided", async () => {
    wideScreen();
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["approve"]));
    const transition = mockResponses(three());
    const user = userEvent.setup();
    const router = renderReview("/plugins/forms/f1?tab=responses");

    // Beside the list, the first response is already open.
    await openResponse("Ava");
    await user.click(screen.getByRole("button", { name: "Approve" }));
    const next = await openResponse("Ben");
    expect(next).toHaveFocus();
    expect(screen.getByText("Ava: Approved")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Ava/ })).toBeNull();
    expect(router.state.location.search).toContain("record=b");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^Approved/ }),
      ).toHaveTextContent("1"),
    );

    // The message belongs to this response only.
    await user.click(screen.getByRole("button", { name: "Next response" }));
    await openResponse("Cam");
    expect(screen.queryByText("Ava: Approved")).toBeNull();
    expect(transition).toHaveBeenCalledTimes(1);
  });

  it("ends on the empty state after the last decision", async () => {
    wideScreen();
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["approve"]));
    mockResponses([record()]);
    const user = userEvent.setup();
    const router = renderReview(
      "/plugins/forms/f1?tab=responses&status=to-review&record=rec1",
    );
    await openResponse("Hello");
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Nothing to review")).toBeInTheDocument();
    expect(router.state.location.search).not.toContain("record=");
  });

  it("asks before a decision that nothing follows", async () => {
    const base = form(["review"]);
    vi.spyOn(formsApi, "getForm").mockResolvedValue({
      ...base,
      workflow: {
        ...workflow,
        states: [
          ...workflow.states,
          {
            key: "rejected",
            label: "Rejected",
            position: 4,
            eligibleForOutput: false,
            initial: false,
            terminal: true,
          },
        ],
      },
    });
    vi.spyOn(formsApi, "listFormRecords").mockResolvedValue(page([record()]));
    vi.spyOn(formsApi, "getFormRecord").mockResolvedValue(
      detail({
        availableTransitions: [
          {
            to: "rejected",
            toLabel: "Rejected",
            label: "Reject",
            requiredCapability: "review",
            requiresNote: false,
          },
        ],
      }),
    );
    const transition = vi
      .spyOn(formsApi, "transitionFormRecord")
      .mockResolvedValue(record({ state: "rejected" }));
    const user = userEvent.setup();
    renderReview("/plugins/forms/f1?tab=responses&record=rec1");

    await user.click(await screen.findByRole("button", { name: "Reject" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Reject this response",
    });
    expect(transition).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(transition).toHaveBeenCalledTimes(1));
  });

  it("moves through the list with J and K, but not while typing", async () => {
    wideScreen();
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["approve"]));
    mockResponses(three());
    const user = userEvent.setup();
    renderReview("/plugins/forms/f1?tab=responses");
    await openResponse("Ava");

    screen.getByRole("link", { name: /Ava/ }).focus();
    await user.keyboard("j");
    await openResponse("Ben");
    expect(screen.getByRole("link", { name: /Ben/ })).toHaveFocus();
    await user.keyboard("k");
    await openResponse("Ava");
    await user.type(
      screen.getByRole("textbox", { name: "Add a comment" }),
      "jk",
    );
    expect(screen.getByRole("link", { name: /Ava/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("approves several responses and keeps the failed ones selected", async () => {
    wideScreen();
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["approve"]));
    const transition = mockResponses(three());
    const approve = transition.getMockImplementation()!;
    transition.mockImplementation((formId, id, input, csrf) =>
      id === "b"
        ? Promise.reject(new ApiError("conflict", 409, "conflict"))
        : approve(formId, id, input, csrf),
    );
    const user = userEvent.setup();
    renderReview("/plugins/forms/f1?tab=responses");

    await user.click(
      await screen.findByRole("checkbox", { name: "Select all" }),
    );
    await user.click(screen.getByRole("checkbox", { name: "Select Cam" }));
    const list = screen.getByText("2 selected").parentElement!;
    await user.click(within(list).getByRole("button", { name: "Approve" }));
    const confirm = await screen.findByRole("alertdialog", {
      name: "Approve 2 responses?",
    });
    expect(transition).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Approve" }));

    expect(await screen.findByText("1 selected")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Select Ben" })).toBeChecked();
    expect(screen.queryByRole("link", { name: /Ava/ })).toBeNull();
    expect(transition.mock.calls.map(([, id]) => id)).toEqual(["a", "b"]);
  });

  it("offers no bulk approval to a caller who cannot approve", async () => {
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["review"]));
    mockResponses(three());
    renderReview("/plugins/forms/f1?tab=responses");
    await screen.findByRole("link", { name: /Ava/ });
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("filters by status and leaves out statuses with no responses", async () => {
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["review"]));
    mockResponses([
      record({ id: "a", displayTitle: "Ava" }),
      record({ id: "b", displayTitle: "Ben", state: "approved" }),
    ]);
    const user = userEvent.setup();
    const router = renderReview("/plugins/forms/f1?tab=responses");
    await screen.findByRole("link", { name: /Ava/ });
    expect(screen.queryByRole("button", { name: /^Changes requested/ })).toBe(
      null,
    );
    await user.click(screen.getByRole("button", { name: /^Approved/ }));
    await screen.findByRole("link", { name: /Ben/ });
    expect(screen.queryByRole("link", { name: /Ava/ })).toBeNull();
    expect(router.state.location.search).toContain("status=approved");
  });

  it("compares responses in a table", async () => {
    wideScreen();
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["review"]));
    mockResponses(three());
    const user = userEvent.setup();
    const router = renderReview("/plugins/forms/f1?tab=responses");
    await user.click(await screen.findByRole("button", { name: "Table" }));
    const table = await screen.findByRole("table");
    expect(
      within(table).getByRole("columnheader", { name: "Title" }),
    ).toBeInTheDocument();
    await user.click(within(table).getByRole("link", { name: "Ben" }));
    await openResponse("Ben");
    expect(router.state.location.search).toContain("record=b");
  });

  it("reads an older response with the labels it was given", async () => {
    wideScreen();
    const choice = (label: string) => ({
      fields: [
        {
          key: "team",
          label: "Team",
          control: "select" as const,
          options: [{ value: "option_1", label }],
        },
      ],
    });
    const current = form(["review"]);
    current.publishedRevision!.schema = choice("Crimson");
    vi.spyOn(formsApi, "getForm").mockResolvedValue(current);
    mockResponses([
      record({ id: "a", displayTitle: "Ava", values: { team: "option_1" } }),
      record({
        id: "b",
        displayTitle: "Ben",
        revisionId: "r0",
        values: { team: "option_1" },
      }),
    ]);
    vi.spyOn(formsApi, "getFormRecord").mockResolvedValue(
      detail({
        id: "b",
        revision: { ...detail().revision!, id: "r0", schema: choice("Red") },
      }),
    );
    renderReview("/plugins/forms/f1?tab=responses&view=table");
    const row = async (name: string) =>
      (await screen.findByRole("link", { name })).closest("tr")!;
    await waitFor(async () =>
      expect(within(await row("Ben")).getByText("Red")).toBeInTheDocument(),
    );
    expect(within(await row("Ava")).getByText("Crimson")).toBeInTheDocument();
  });

  it("opens the first response of the next page, not of the last one", async () => {
    wideScreen();
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["review"]));
    vi.spyOn(formsApi, "getFormRecord").mockImplementation((_form, id) =>
      Promise.resolve(detail(three().find((item) => item.id === id))),
    );
    vi.spyOn(formsApi, "listFormRecords").mockImplementation((_id, params) =>
      Promise.resolve({
        ...page([three()[params?.page === 2 ? 1 : 0]!], { submitted: 26 }),
        total: 26,
      }),
    );
    const user = userEvent.setup();
    renderReview("/plugins/forms/f1?tab=responses");
    await openResponse("Ava");
    await user.click(screen.getByRole("button", { name: "Next" }));
    await openResponse("Ben");
    expect(screen.getByRole("link", { name: /Ben/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("returns to a page that exists when a decision empties the last one", async () => {
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["approve"]));
    const transition = mockResponses(three());
    vi.spyOn(formsApi, "listFormRecords").mockImplementation((_id, params) => {
      const left = 26 - transition.mock.calls.length;
      const items =
        params?.page !== 2 ? [three()[0]!] : left > 25 ? [three()[1]!] : [];
      return Promise.resolve({
        ...page(items, { submitted: left }),
        total: left,
      });
    });
    const user = userEvent.setup();
    const router = renderReview(
      "/plugins/forms/f1?tab=responses&page=2&record=b",
    );
    await openResponse("Ben");
    await user.click(screen.getByRole("button", { name: "Approve" }));
    // The response covers the list on a narrow screen.
    expect(
      await screen.findByRole("link", { name: /Ava/, hidden: true }),
    ).toBeInTheDocument();
    expect(router.state.location.search).not.toContain("page=");
  });

  it("does not send a note that was canceled with another decision", async () => {
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["approve"]));
    const transition = mockResponses(three());
    const user = userEvent.setup();
    renderReview("/plugins/forms/f1?tab=responses&record=a");
    await user.click(
      await screen.findByRole("button", { name: "Request changes" }),
    );
    await user.type(await screen.findByRole("textbox", { name: "Note" }), "No");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(transition).toHaveBeenCalled());
    expect(transition.mock.calls[0]![2].note).toBeUndefined();
  });

  it("filters by a state called review apart from every state to review", async () => {
    const base = form(["review"]);
    base.workflow = {
      states: [
        ...workflow.states,
        { ...workflow.states[1]!, key: "review", label: "Second look" },
      ],
      transitions: [
        ...workflow.transitions,
        { ...workflow.transitions[0]!, from: "review" },
      ],
    };
    vi.spyOn(formsApi, "getForm").mockResolvedValue(base);
    mockResponses([
      record({ id: "a", displayTitle: "Ava" }),
      record({ id: "b", displayTitle: "Ben", state: "review" }),
    ]);
    const user = userEvent.setup();
    renderReview("/plugins/forms/f1?tab=responses");
    await screen.findByRole("link", { name: /Ava/ });
    await user.click(screen.getByRole("button", { name: /^Second look/ }));
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /Ava/ })).toBeNull(),
    );
    expect(
      await screen.findByRole("link", { name: /Ben/ }),
    ).toBeInTheDocument();
  });

  it("retries an attachment with the version that a conflict loaded", async () => {
    const image = { key: "photo", label: "Photo", control: "image" as const };
    const withPhoto = (version: number) =>
      detail({
        canEdit: true,
        version,
        revision: {
          ...detail().revision!,
          schema: { fields: [...schema.fields, image] },
        },
      });
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["review"]));
    vi.spyOn(formsApi, "listFormRecords").mockResolvedValue(page([record()]));
    vi.spyOn(formsApi, "getFormRecord")
      .mockResolvedValueOnce(withPhoto(3))
      .mockResolvedValue(withPhoto(4));
    const upload = vi
      .spyOn(formsApi, "uploadFormRecordAttachment")
      .mockRejectedValue(new ApiError("conflict", 409, "conflict"));
    const user = userEvent.setup();
    renderReview("/plugins/forms/f1?tab=responses&record=rec1");
    await user.click(
      await screen.findByRole("button", { name: "Edit answers" }),
    );
    const photo = new File(["x"], "x.png", { type: "image/png" });
    const pick = async () =>
      user.upload(await screen.findByLabelText(/^Photo/), photo);
    await pick();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(formsApi.getFormRecord).toHaveBeenCalledTimes(2),
    );
    await pick();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    expect(upload.mock.calls.map((call) => call[4])).toEqual([3, 4]);
  });

  it("keeps a response being edited open when a search has no match", async () => {
    wideScreen();
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["review"]));
    vi.spyOn(formsApi, "listFormRecords").mockImplementation((_id, params) =>
      Promise.resolve(page(params?.search ? [] : [record()])),
    );
    vi.spyOn(formsApi, "getFormRecord").mockResolvedValue(
      detail({ canEdit: true }),
    );
    const user = userEvent.setup();
    renderReview("/plugins/forms/f1?tab=responses");
    await user.click(
      await screen.findByRole("button", { name: "Edit answers" }),
    );
    const answer = await screen.findByLabelText(/^Title/);
    await user.type(answer, " updated");
    await user.type(screen.getByRole("searchbox"), "zzz");
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: "Responses" })).toBeNull(),
    );
    expect(answer).toBeInTheDocument();
    expect(answer).toHaveValue("Hello updated");
  });

  it("does not take edits while a save is on its way", async () => {
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["review"]));
    vi.spyOn(formsApi, "listFormRecords").mockResolvedValue(page([record()]));
    vi.spyOn(formsApi, "getFormRecord").mockResolvedValue(
      detail({ canEdit: true }),
    );
    vi.spyOn(formsApi, "updateFormRecord").mockReturnValue(
      new Promise(() => undefined),
    );
    const user = userEvent.setup();
    renderReview("/plugins/forms/f1?tab=responses&record=rec1");
    await user.click(
      await screen.findByRole("button", { name: "Edit answers" }),
    );
    const answer = await screen.findByLabelText(/^Title/);
    await user.type(answer, " updated");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(answer).toBeDisabled());
  });

  it("confirms before leaving unsaved edits", async () => {
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["review"]));
    vi.spyOn(formsApi, "listFormRecords").mockResolvedValue(page([record()]));
    vi.spyOn(formsApi, "getFormRecord").mockResolvedValue(
      detail({ canEdit: true }),
    );
    const user = userEvent.setup();
    const router = renderReview("/plugins/forms/f1?tab=responses&record=rec1");

    await user.click(
      await screen.findByRole("button", { name: "Edit answers" }),
    );
    await user.type(await screen.findByLabelText(/^Title/), " updated");
    await user.click(screen.getByRole("button", { name: /Back to responses/ }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Leave without saving?",
    });
    expect(
      within(dialog).getByText("This review has unsaved changes."),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "Discard changes" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(router.state.location.search).not.toContain("record="),
    );
  });
});

describe("Central approvals inbox", () => {
  it("reviews in place and moves to the next response", async () => {
    vi.spyOn(formsApi, "getForm").mockResolvedValue(form(["approve"]));
    const transition = mockResponses(three());
    const item = (recordId: string, title: string) => ({
      recordId,
      dataSourceId: "f1",
      formName: "Announcements",
      title,
      submitterName: "Sam",
      state: "submitted",
      stateLabel: "Submitted",
      submittedAt: "2026-01-02T00:00:00Z",
    });
    const items = [item("a", "Ava"), item("b", "Ben")];
    vi.spyOn(formsApi, "listApprovals").mockImplementation(() => {
      const decided = transition.mock.calls.map(([, id]) => id);
      const left = items.filter(({ recordId }) => !decided.includes(recordId));
      return Promise.resolve({
        items: left,
        total: left.length,
        page: 1,
        pageSize: 25,
      });
    });
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const router = createMemoryRouter(
      [{ path: "/approvals", element: <ApprovalsPage /> }],
      { initialEntries: ["/approvals"] },
    );
    render(
      <QueryClientProvider client={client}>
        <StudioSessionProvider session={testSession("editor")}>
          <RouterProvider router={router} />
        </StudioSessionProvider>
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("link", { name: /Ava/ }));
    await openResponse("Ava");
    expect(router.state.location.pathname).toBe("/approvals");
    // The address names the form too, so a reload opens the same response.
    expect(router.state.location.search).toBe("?form=f1&record=a");
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(await openResponse("Ben")).toHaveFocus();
    expect(router.state.location.search).toBe("?form=f1&record=b");
  });
});
