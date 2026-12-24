// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryRouter,
  Link,
  RouterProvider,
  useLocation,
} from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@tilecast/studio";
import {
  StudioSessionProvider,
  testStudioSession,
} from "@tilecast/studio/testing";
import { formsApi } from "../api";
import { FormDataSourcePage } from "../FormDataSourcePage";
import { NewFormPage } from "../NewFormPage";
import type { FormDataSource, FormSchema } from "../types";

// jsdom has neither of these, and the question type list uses both.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
if (!("scrollIntoView" in Element.prototype)) {
  Object.assign(Element.prototype, { scrollIntoView: () => undefined });
}

// jsdom's AbortSignal is not the one Node's Request accepts.
class RequestWithoutSignal extends globalThis.Request {
  constructor(input: RequestInfo | URL, init: RequestInit = {}) {
    const rest = { ...init };
    delete rest.signal;
    super(input, rest);
  }
}
globalThis.Request = RequestWithoutSignal;

const signup: FormSchema = {
  title: "Signup",
  fields: [
    { key: "a", label: "Alpha", control: "short_text" },
    { key: "b", label: "Beta", control: "short_text" },
    { key: "c", label: "Gamma", control: "short_text" },
  ],
};

function formWith(patch: Partial<FormDataSource> = {}): FormDataSource {
  return {
    id: "form-1",
    name: "Signup",
    description: "",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    draftSchema: signup,
    workflow: { states: [], transitions: [] },
    views: [],
    grantedCapabilities: ["manage"],
    ...patch,
  };
}

function publishedAs(schema: FormSchema) {
  return {
    id: "r1",
    dataSourceId: "form-1",
    revisionNumber: 1,
    title: "",
    description: "",
    schema,
    publishedAt: "2026-01-01T00:00:00Z",
  };
}

/** A Server that keeps one form, so a refetch returns what was saved. */
function serve(initial = formWith()) {
  let stored = initial;
  const save = (patch: Partial<FormDataSource>) => {
    stored = { ...stored, ...patch };
    return Promise.resolve(stored);
  };
  return {
    get: vi
      .spyOn(formsApi, "getForm")
      .mockImplementation(() => Promise.resolve(stored)),
    create: vi
      .spyOn(formsApi, "createForm")
      .mockImplementation(({ name, description, draftSchema }) =>
        save({ name, description, draftSchema }),
      ),
    draft: vi
      .spyOn(formsApi, "updateFormDraft")
      .mockImplementation((_, draftSchema) => save({ draftSchema })),
    metadata: vi
      .spyOn(formsApi, "updateFormMetadata")
      .mockImplementation((_, metadata) => save(metadata)),
    audience: vi
      .spyOn(formsApi, "updateFormAudience")
      .mockImplementation((_, input) => save(input)),
    publish: vi.spyOn(formsApi, "publishForm").mockImplementation(() => {
      const revision = publishedAs(stored.draftSchema);
      void save({ publishedRevision: revision });
      return Promise.resolve(revision);
    }),
  };
}

function Address() {
  const { pathname, search } = useLocation();
  return <p data-testid="address">{pathname + search}</p>;
}

function open(path = "/plugins/forms/form-1") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const page = (element: React.ReactNode) => (
    <>
      {element}
      <Address />
      <Link to="/elsewhere">Elsewhere</Link>
    </>
  );
  const router = createMemoryRouter(
    [
      { path: "/plugins/forms/new", element: page(<NewFormPage />) },
      { path: "/plugins/forms/:id", element: page(<FormDataSourcePage />) },
      { path: "/elsewhere", element: <p>Another page</p> },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={client}>
      <StudioSessionProvider session={testStudioSession("owner")}>
        <RouterProvider router={router} />
      </StudioSessionProvider>
    </QueryClientProvider>,
  );
  return { router, user: userEvent.setup() };
}

const address = () => screen.getByTestId("address").textContent;
const questionOrder = () =>
  within(screen.getByRole("list", { name: "Questions" }))
    .getAllByRole("button", { name: /^Edit / })
    .map((button) => button.getAttribute("aria-label")!.split(/[ ,]/)[1]);

beforeEach(() => {
  vi.useRealTimers();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("creating a form", () => {
  it("offers templates and saves nothing until the first edit", async () => {
    const server = serve();
    const { user } = open("/plugins/forms/new");
    await user.click(await screen.findByRole("link", { name: /^Event/ }));
    expect(
      await screen.findByRole("button", {
        name: "Edit Event name, Short answer, required",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Responses" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    await user.click(screen.getByRole("link", { name: "Elsewhere" }));
    expect(await screen.findByText("Another page")).toBeInTheDocument();
    expect(server.create).not.toHaveBeenCalled();
  });

  it("creates the form on the first edit without moving the cursor", async () => {
    const server = serve();
    const { user } = open("/plugins/forms/new?template=blank");
    const title = await screen.findByLabelText("Form title");
    await user.type(title, "Lunch");
    await waitFor(() => expect(server.create).toHaveBeenCalledTimes(1), {
      timeout: 3000,
    });
    expect(server.create.mock.calls[0]![0]).toMatchObject({
      name: "Lunch",
      draftSchema: { title: "Lunch", fields: [] },
    });
    await waitFor(() =>
      expect(address()).toBe("/plugins/forms/new?template=blank&form=form-1"),
    );
    expect(title).toHaveFocus();

    // Later edits save the same form, and its name follows its title.
    await user.type(title, " orders");
    await waitFor(
      () =>
        expect(server.metadata).toHaveBeenCalledWith(
          "form-1",
          { name: "Lunch orders", description: "" },
          expect.any(String),
        ),
      { timeout: 3000 },
    );
    expect(server.create).toHaveBeenCalledTimes(1);
    expect(title).toHaveFocus();
  });

  it("opens the saved form when the address already names one", async () => {
    serve();
    open("/plugins/forms/new?template=blank&form=form-1");
    await waitFor(() => expect(address()).toBe("/plugins/forms/form-1"));
  });

  it("publishes an unchanged template", async () => {
    const server = serve();
    const { user } = open("/plugins/forms/new?template=photo");
    await user.click(await screen.findByRole("button", { name: "Publish" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Publish",
      }),
    );
    await waitFor(() => expect(server.publish).toHaveBeenCalled());
    expect(server.create).toHaveBeenCalledTimes(1);
    // The choice was left alone, so nothing about access is sent.
    expect(server.audience).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Done" }));
    expect(await screen.findByText("Published")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
  });

  it("opens the form to everyone before it publishes, then shows the link", async () => {
    const server = serve();
    const { user } = open();
    await user.click(await screen.findByRole("button", { name: "Publish" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(
      dialog.getByRole("radio", { name: "Everyone with an account" }),
    );
    await user.click(dialog.getByRole("button", { name: "Publish" }));

    expect(await screen.findByLabelText("Link to the form")).toHaveValue(
      `${window.location.origin}/forms/form-1`,
    );
    expect(server.audience.mock.calls[0]!.slice(0, 2)).toEqual([
      "form-1",
      { everyoneCanSubmit: true },
    ]);
    expect(server.audience.mock.invocationCallOrder[0]).toBeLessThan(
      server.publish.mock.invocationCallOrder[0]!,
    );
  });

  it("restricts the form again when the first try to publish failed", async () => {
    const server = serve();
    server.publish.mockRejectedValueOnce(
      new ApiError("The Server is busy.", 503, "unavailable"),
    );
    const { user } = open();
    await user.click(await screen.findByRole("button", { name: "Publish" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(
      dialog.getByRole("radio", { name: "Everyone with an account" }),
    );
    await user.click(dialog.getByRole("button", { name: "Publish" }));
    await dialog.findByText("The Server is busy.");
    await user.click(
      dialog.getByRole("radio", { name: "Only people you add" }),
    );
    await user.click(dialog.getByRole("button", { name: "Publish" }));

    await screen.findByLabelText("Link to the form");
    expect(server.audience.mock.calls.map((call) => call[1])).toEqual([
      { everyoneCanSubmit: true },
      { everyoneCanSubmit: false },
    ]);
  });

  it("does not ask about access again for new questions", async () => {
    serve(
      formWith({ publishedRevision: publishedAs({ ...signup, fields: [] }) }),
    );
    const { user } = open();
    await user.click(await screen.findByRole("button", { name: "Publish" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByRole("radio")).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Publish" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });
});

describe("editing questions", () => {
  it("adds a question from the type list, ready to be named", async () => {
    const server = serve();
    const { user } = open();
    await user.click(
      await screen.findByRole("button", { name: "Add question" }),
    );
    await user.type(
      await screen.findByRole("combobox", { name: "Search question types" }),
      "pick one",
    );
    await user.click(await screen.findByRole("option", { name: "Pick one" }));
    const label = await screen.findByRole("textbox", { name: "Question" });
    await waitFor(() => expect(label).toHaveFocus());
    await user.type(label, "Size");
    await user.type(
      screen.getByRole("textbox", { name: "Option 1" }),
      "Small{Enter}Medium",
    );
    await waitFor(
      () =>
        expect(server.draft.mock.lastCall?.[1].fields[3]).toEqual({
          key: "size",
          label: "Size",
          control: "select",
          options: [
            { label: "Small", value: "Small" },
            { label: "Medium", value: "Medium" },
          ],
        }),
      { timeout: 3000 },
    );
  });

  it("reorders from the keyboard and from the menu, and keeps focus", async () => {
    serve();
    const { user } = open();
    const alpha = await screen.findByRole("button", { name: /^Edit Alpha/ });
    alpha.focus();
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(questionOrder()).toEqual(["Beta", "Alpha", "Gamma"]);
    expect(screen.getByRole("button", { name: /^Edit Alpha/ })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Actions for Gamma" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Move to top/ }),
    );
    expect(questionOrder()).toEqual(["Gamma", "Beta", "Alpha"]);
  });

  it("closes a question with Escape and returns to it", async () => {
    serve();
    const { user } = open();
    await user.click(await screen.findByRole("button", { name: /^Edit Beta/ }));
    expect(screen.getByRole("textbox", { name: "Question" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: /^Edit Beta/ })).toHaveFocus();
  });

  it("deletes a published question and moves focus to the next one", async () => {
    const server = serve(formWith({ publishedRevision: publishedAs(signup) }));
    const { user } = open();
    await user.click(await screen.findByRole("button", { name: /^Edit Beta/ }));
    await user.click(screen.getByRole("button", { name: "Delete Beta" }));
    expect(questionOrder()).toEqual(["Alpha", "Gamma"]);
    expect(screen.getByRole("button", { name: /^Edit Gamma/ })).toHaveFocus();
    await waitFor(
      () => expect(server.draft.mock.lastCall?.[1].fields).toHaveLength(2),
      { timeout: 3000 },
    );
    expect(screen.getByText("Unpublished changes")).toBeInTheDocument();
  });

  it("keeps a published question's key when its text changes", async () => {
    const server = serve(formWith({ publishedRevision: publishedAs(signup) }));
    const { user } = open();
    await user.click(await screen.findByRole("button", { name: /^Edit Beta/ }));
    await user.type(screen.getByRole("textbox", { name: "Question" }), " two");
    await waitFor(
      () =>
        expect(server.draft.mock.lastCall?.[1].fields[1]).toMatchObject({
          key: "b",
          label: "Beta two",
        }),
      { timeout: 3000 },
    );
  });
});

describe("saving", () => {
  it("keeps an edit made while a save is on its way", async () => {
    const server = serve();
    let finish: (form: FormDataSource) => void = () => undefined;
    server.draft.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const { user } = open();
    const title = await screen.findByLabelText("Form title");
    await user.type(title, "A");
    await waitFor(() => expect(server.draft).toHaveBeenCalledTimes(1), {
      timeout: 3000,
    });
    await user.type(title, "B");
    act(() =>
      finish(formWith({ draftSchema: { ...signup, title: "SignupA" } })),
    );
    await waitFor(
      () => expect(server.draft.mock.lastCall?.[1].title).toBe("SignupAB"),
      { timeout: 3000 },
    );
    expect(title).toHaveValue("SignupAB");
    expect(title).toHaveFocus();
  });

  it("saves the last edit when the author leaves at once", async () => {
    const server = serve();
    const { user } = open();
    await user.type(await screen.findByLabelText("Form title"), "!");
    await user.click(screen.getByRole("link", { name: "Elsewhere" }));
    expect(await screen.findByText("Another page")).toBeInTheDocument();
    await waitFor(() =>
      expect(server.draft.mock.lastCall?.[1].title).toBe("Signup!"),
    );
  });

  it("shows why a save failed and asks before leaving", async () => {
    const server = serve();
    server.draft.mockRejectedValue(
      new ApiError("The Server is busy.", 503, "unavailable"),
    );
    const { user } = open();
    await user.type(await screen.findByLabelText("Form title"), "!");
    expect(
      await screen.findByText("The Server is busy.", undefined, {
        timeout: 3000,
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Not saved");

    await user.click(screen.getByRole("link", { name: "Elsewhere" }));
    expect(
      await screen.findByText("Leave without saving?"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    server.draft.mockResolvedValue(
      formWith({ draftSchema: { ...signup, title: "Signup!" } }),
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Saved"),
    );
  });

  it("asks before leaving from another tab after a save failed", async () => {
    const server = serve();
    server.draft.mockRejectedValue(
      new ApiError("The Server is busy.", 503, "unavailable"),
    );
    const { router, user } = open();
    await user.type(await screen.findByLabelText("Form title"), "!");
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await waitFor(
      () => expect(screen.getByRole("status")).toHaveTextContent("Not saved"),
      { timeout: 3000 },
    );

    await user.click(screen.getByRole("link", { name: "Elsewhere" }));
    await screen.findByText("Leave without saving?");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    // The tab has a guard of its own, which must not answer for this one.
    act(() => void router.navigate("/elsewhere"));
    await screen.findByText("Leave without saving?");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(address()).toContain("/plugins/forms/form-1");

    await user.click(screen.getByRole("tab", { name: "Questions" }));
    expect(await screen.findByLabelText("Form title")).toHaveValue("Signup!");
  });

  it("warns before the browser closes with an edit that is not saved", async () => {
    const server = serve();
    const { user } = open();
    const closes = () =>
      window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const title = await screen.findByLabelText("Form title");
    expect(closes()).toBe(true);
    await user.type(title, "!");
    expect(closes()).toBe(false);
    await waitFor(() => expect(server.draft).toHaveBeenCalled(), {
      timeout: 3000,
    });
    await waitFor(() => expect(closes()).toBe(true));
  });

  it("does not ask about edits of a form that was deleted", async () => {
    const server = serve();
    server.draft.mockRejectedValue(
      new ApiError("The Server is busy.", 503, "unavailable"),
    );
    vi.spyOn(formsApi, "deleteForm").mockResolvedValue(undefined);
    const { user } = open();
    await user.type(await screen.findByLabelText("Form title"), "!");
    await screen.findByText("The Server is busy.", undefined, {
      timeout: 3000,
    });
    await user.click(
      screen.getByRole("button", { name: /^Actions for Signup/ }),
    );
    await user.click(await screen.findByRole("menuitem", { name: /Delete/ }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: /Delete/,
      }),
    );
    await waitFor(() => expect(formsApi.deleteForm).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId("address")).toBeNull());
    expect(screen.queryByText("Leave without saving?")).toBeNull();
  });

  it("refuses to go past the question limit", async () => {
    const fields = Array.from({ length: 100 }, (_, index) => ({
      key: `q${index}`,
      label: `Q${index}`,
      control: "short_text" as const,
    }));
    serve(formWith({ draftSchema: { title: "Signup", fields } }));
    const { user } = open();
    await user.click(await screen.findByRole("button", { name: /^Edit Q0,/ }));
    await user.click(screen.getByRole("button", { name: /^Duplicate Q0/ }));
    expect(
      within(screen.getByRole("list", { name: "Questions" })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(100);
  });

  it("opens the question to fix instead of publishing", async () => {
    const server = serve();
    const { user } = open();
    await user.click(await screen.findByRole("button", { name: /^Edit Beta/ }));
    fireEvent.click(screen.getByRole("button", { name: "More settings" }));
    fireEvent.change(await screen.findByLabelText("Minimum length"), {
      target: { value: "9" },
    });
    fireEvent.change(screen.getByLabelText("Maximum length"), {
      target: { value: "3" },
    });
    await user.keyboard("{Escape}");
    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    expect(
      screen.getAllByText(
        "The minimum length is higher than the maximum length.",
      ).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("Publish this form?")).toBeNull();
    expect(screen.queryByText("Leave without saving?")).toBeNull();
    expect(server.draft).not.toHaveBeenCalled();
  });

  it("keeps a name that was set apart from the title", async () => {
    const server = serve(formWith({ name: "Kiosk signups" }));
    const { user } = open();
    await user.type(await screen.findByLabelText("Form title"), "!");
    await waitFor(() => expect(server.draft).toHaveBeenCalled(), {
      timeout: 3000,
    });
    expect(server.metadata).not.toHaveBeenCalled();
    expect(
      screen.getByRole("heading", { name: "Kiosk signups" }),
    ).toBeInTheDocument();
  });
});
