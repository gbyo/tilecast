// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import QRCode from "qrcode";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddToTilecast, setupOrigin } from "./AddToTilecast";

vi.mock("qrcode", () => ({
  default: {
    toDataURL: vi.fn().mockResolvedValue("data:image/png;base64,AA=="),
  },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("server setup QR", () => {
  it("renders only the configured Studio origin on demand", async () => {
    const encode = QRCode.toDataURL;
    const view = render(
      <AddToTilecast address="https://Studio.example.org:443/" />,
    );
    expect(encode).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("button"));
    await waitFor(() =>
      expect(encode).toHaveBeenCalledWith(
        "https://studio.example.org",
        expect.any(Object),
      ),
    );
  });
  it("encodes only the configured origin", () => {
    expect(setupOrigin("https://Studio.example.org:443/")).toBe(
      "https://studio.example.org",
    );
    expect(setupOrigin("http://192.168.1.10:8080")).toBe(
      "http://192.168.1.10:8080",
    );
    expect(setupOrigin("http://studio.local")).toBe("http://studio.local");
  });
  it.each([
    undefined,
    "http://localhost",
    "http://127.0.0.1:8080",
    "http://public.org",
    "http://10.example.org",
    "https://example.org/pair",
    "https://example.org?code=secret",
    "https://user:pass@example.org",
    "https://example.org/#secret",
    "javascript:alert(1)",
  ])("rejects unsafe or unusable addresses (%s)", (address) => {
    expect(setupOrigin(address)).toBeUndefined();
  });
});
