// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "../../i18n";
import { UploadFontDialog } from "./UploadFontDialog";

vi.mock("../../api/fonts", () => ({ uploadFont: vi.fn() }));
vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({ status: { csrfToken: "csrf" } }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("UploadFontDialog", () => {
  it("previews a chosen font on plain HTTP", async () => {
    const loaded: string[] = [];
    // An insecure context has getRandomValues but no randomUUID.
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => bytes.fill(7),
    });
    vi.stubGlobal(
      "FontFace",
      class {
        constructor(readonly family: string) {}
        load() {
          loaded.push(this.family);
          return Promise.resolve(this);
        }
      },
    );
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { add: vi.fn(), delete: vi.fn() },
    });
    render(
      <UploadFontDialog embedded onClose={vi.fn()} onUploaded={vi.fn()} />,
    );

    const file = new File(["font"], "Inter.ttf", { type: "font/ttf" });
    // jsdom does not implement Blob.arrayBuffer.
    file.arrayBuffer = () => Promise.resolve(new ArrayBuffer(4));
    await userEvent.upload(
      document.querySelector<HTMLInputElement>("#font-upload-files")!,
      file,
    );

    await vi.waitFor(() => expect(loaded).toHaveLength(1));
    expect(loaded[0]).toMatch(/^tcu-[0-9a-f-]{36}$/);
    await vi.waitFor(() =>
      expect(screen.getByText("Aa Bb 0123").style.fontFamily).toContain(
        loaded[0],
      ),
    );
  });
});
