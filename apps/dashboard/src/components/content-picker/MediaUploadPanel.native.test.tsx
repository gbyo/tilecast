// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { mockWholeLibrary } from "../../test/capabilities";
import { MediaUploadPanel } from "./MediaUploadPanel";

const request = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("../../native-host/useNativeMediaIntake", () => ({
  useNativeMediaIntake: () => ({ available: true, busy: false, request }),
}));

beforeEach(() => {
  mockWholeLibrary();
  request.mockClear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderPanel(needsAssets: boolean) {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MediaUploadPanel csrf="csrf" needsAssets={needsAssets} />
    </QueryClientProvider>,
  );
}

describe("MediaUploadPanel in a native host", () => {
  it("uses the native pickers when the caller does not need the assets", async () => {
    renderPanel(false);
    const choose = screen.getByRole("button", { name: "Choose files" });
    await waitFor(() => expect(choose).toBeEnabled());
    await userEvent.click(choose);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("uses the browser file input when the caller follows each asset", async () => {
    const click = vi.spyOn(HTMLInputElement.prototype, "click");
    renderPanel(true);
    const choose = screen.getByRole("button", { name: "Choose files" });
    await waitFor(() => expect(choose).toBeEnabled());
    await userEvent.click(choose);
    expect(request).not.toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
  });
});
