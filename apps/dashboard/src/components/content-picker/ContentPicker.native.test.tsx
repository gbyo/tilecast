// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { api } from "../../api/client";
import type { Asset } from "../../api/types";
import { NativeHostProvider } from "../../native-host/NativeHostProvider";
import { NativePresentationNavigation } from "../../native-presentation/NativePresentationNavigation";
import {
  installResultHost,
  removeResultHost,
  renderInPresentation,
} from "../../test/nativeResultHost";
import { mockWholeLibrary } from "../../test/capabilities";
import {
  ContentPicker,
  ContentPickerPresentation,
  type ContentPickerProps,
} from "./ContentPicker";

const asset = (
  id: string,
  name: string,
  processingStatus: Asset["processingStatus"] = "ready",
): Asset => ({
  id,
  name,
  description: "",
  type: "image",
  originalFilename: `${name}.png`,
  declaredMimeType: "image/png",
  detectedMimeType: "image/png",
  sha256: "aabb",
  originalSize: 100,
  metadata: {},
  processingStatus,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  variants: [],
  playlistUsage: 0,
  layoutUsage: [],
  tags: [],
  collectionIds: [],
});

const welcome = asset("one", "Welcome");
const menu = asset("two", "Menu");

const listing = (assets: Asset[]) => ({
  items: assets,
  total: assets.length,
  page: 1,
  pageSize: 48,
});

function mockLibrary(assets: Asset[]) {
  vi.spyOn(api, "contentFolders").mockResolvedValue([]);
  vi.spyOn(api, "contentCollections").mockResolvedValue([]);
  vi.spyOn(api, "contentTags").mockResolvedValue([]);
  vi.spyOn(api, "assets").mockResolvedValue(listing(assets));
}

/** A caller that closes the picker as Studio's pages do. */
function Caller(props: Partial<ContentPickerProps>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Choose
      </button>
      <ContentPicker
        mode="multiple"
        csrf="csrf"
        selectionOnly
        {...props}
        open={open}
        onConfirm={(items) => {
          void props.onConfirm?.(items);
          setOpen(false);
        }}
        onClose={() => {
          props.onClose?.();
          setOpen(false);
        }}
      />
    </>
  );
}

/** Opens the picker once the host negotiated, as a page does on a tap. */
async function renderMain(
  ready: () => boolean,
  props: Partial<ContentPickerProps> = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <NativeHostProvider>
          <NativePresentationNavigation />
          <Caller {...props} />
        </NativeHostProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(ready()).toBe(true));
  await userEvent.click(screen.getByRole("button", { name: "Choose" }));
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
  };
});

beforeEach(() => {
  mockWholeLibrary();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  removeResultHost();
});

describe("ContentPicker in the iOS app", () => {
  it("returns a native selection after loading each asset again", async () => {
    const host = installResultHost();
    mockLibrary([]);
    const load = vi
      .spyOn(api, "asset")
      .mockImplementation((id) =>
        Promise.resolve(id === "one" ? welcome : menu),
      );
    const onConfirm = vi.fn();
    await renderMain(host.ready, {
      onConfirm,
      allowedTypes: ["image", "video"],
      selectedIds: ["one"],
      confirmLabel: "Add to Layout",
    });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    expect(host.opened()[0]).toMatchObject({
      path: "/__native/modal/content-picker",
      result: "content-selection",
      input: {
        mode: "multiple",
        allowedTypes: ["image", "video"],
        selectedIds: ["one"],
        confirmLabel: "Add to Layout",
      },
    });
    expect(host.opened()[0]?.input).not.toHaveProperty("createWidget");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    host.end({
      outcome: "completed",
      resultType: "content-selection",
      value: { kind: "assets", ids: ["one", "two"] },
    });
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith([welcome, menu]),
    );
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes without a choice when the sheet is cancelled", async () => {
    const host = installResultHost();
    mockLibrary([]);
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    await renderMain(host.ready, { onConfirm, onClose });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    host.end({ outcome: "cancelled" });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("offers Create Widget and runs it on the main page", async () => {
    const host = installResultHost();
    mockLibrary([]);
    const onCreateWidget = vi.fn();
    await renderMain(host.ready, { onCreateWidget, allowedTypes: ["widget"] });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    expect(host.opened()[0]?.input).toMatchObject({ createWidget: true });
    host.end({
      outcome: "completed",
      resultType: "content-selection",
      value: { kind: "create-widget" },
    });
    await waitFor(() => expect(onCreateWidget).toHaveBeenCalledTimes(1));
  });

  it("explains an asset that can no longer be chosen", async () => {
    const host = installResultHost();
    mockLibrary([welcome]);
    vi.spyOn(api, "asset").mockResolvedValue(
      asset("one", "Welcome", "processing"),
    );
    const onConfirm = vi.fn();
    await renderMain(host.ready, { onConfirm });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    host.end({
      outcome: "completed",
      resultType: "content-selection",
      value: { kind: "assets", ids: ["one"] },
    });
    expect(
      await screen.findByText(
        "That choice is no longer available. Choose again.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("shows the web dialog when the host cannot present it", async () => {
    const host = installResultHost({
      openReply: { ok: false, error: { code: "unavailable", message: "No" } },
    });
    mockLibrary([welcome]);
    await renderMain(host.ready);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(host.opened()).toHaveLength(1);
  });

  it("keeps the web dialog for a caller that reports failures", async () => {
    const host = installResultHost();
    mockLibrary([welcome]);
    await renderMain(host.ready, { selectionOnly: false });
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(host.opened()).toHaveLength(0);
  });
});

function renderPresentation(input: unknown, resultType = "content-selection") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderInPresentation(
    <ContentPickerPresentation />,
    input,
    resultType,
    (node) => <QueryClientProvider client={client}>{node}</QueryClientProvider>,
  );
}

describe("ContentPickerPresentation", () => {
  it("returns the chosen asset ids from the primary action", async () => {
    mockLibrary([welcome, menu]);
    const sheet = renderPresentation({
      mode: "multiple",
      allowedTypes: ["image"],
      confirmLabel: "Add to Layout",
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(sheet.lastHeader()).toMatchObject({
        navigation: "cancel",
        actions: [{ id: "confirm", role: "primary", disabled: true }],
      }),
    );
    fireEvent.click(await screen.findByRole("checkbox", { name: "Welcome" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Menu" }));
    await waitFor(() =>
      expect(sheet.lastHeader()?.actions?.[0]).toMatchObject({
        label: "Add to Layout (2)",
        disabled: false,
      }),
    );
    sheet.act("confirm");
    await waitFor(() =>
      expect(sheet.complete).toHaveBeenCalledWith("content-selection", {
        kind: "assets",
        ids: ["one", "two"],
      }),
    );
  });

  it("cancels through Studio when the sheet cannot be dismissed", async () => {
    mockLibrary([welcome]);
    const sheet = renderPresentation({
      mode: "single",
      allowedTypes: ["image"],
    });
    await screen.findByRole("checkbox", { name: "Welcome" });
    sheet.act("cancel");
    expect(sheet.close).toHaveBeenCalledTimes(1);
  });

  it("refuses input it does not understand", () => {
    renderPresentation({ mode: "all", allowedTypes: ["image"] });
    expect(
      screen.getByText("This picker could not open. Close it and try again."),
    ).toBeInTheDocument();
  });

  it("refuses to open without a caller awaiting a selection", () => {
    renderPresentation({ mode: "single", allowedTypes: ["image"] }, "");
    expect(
      screen.getByText("This picker could not open. Close it and try again."),
    ).toBeInTheDocument();
  });

  it("stays open and says so when the host refuses the result", async () => {
    mockLibrary([welcome]);
    const sheet = renderPresentation({
      mode: "single",
      allowedTypes: ["image"],
    });
    sheet.complete.mockResolvedValue(false);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Welcome" }));
    await waitFor(() =>
      expect(sheet.lastHeader()?.actions?.[0]?.disabled).toBe(false),
    );
    sheet.act("confirm");
    expect(
      await screen.findByText(/Your choice could not be returned/),
    ).toBeInTheDocument();
    expect(sheet.close).not.toHaveBeenCalled();
  });
});
