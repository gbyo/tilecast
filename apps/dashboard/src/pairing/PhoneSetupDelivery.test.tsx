// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://signage.example.org/"}
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { builtinCapabilities } from "../test/capabilities";
import { PairScreenDialog } from "./PairScreenDialog";
import { sendPhoneSetup } from "./phoneSetup";
import fixture from "../../../../packages/player-contracts/fixtures/phone-setup-envelope.json";

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: {
      csrfToken: "csrf",
      user: { role: "owner" },
      capabilities: builtinCapabilities("owner"),
    },
  }),
}));
vi.mock("./phoneSetup", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./phoneSetup")>()),
  sendPhoneSetup: vi.fn(),
}));

const setupPath = `/screens/setup#v=2&r=${fixture.player.setupCode}&k=${fixture.player.publicKey}`;
const identity = {
  product: "tilecast",
  installationId: fixture.payload.installationId,
  organizationName: "Greenwood Schools",
  apiVersion: "v1",
  pairingEnabled: true,
} as const;

function PathProbe() {
  const { pathname, hash } = useLocation();
  return (
    <output data-testid="path">
      {pathname}
      {hash ? " (fragment)" : ""}
    </output>
  );
}

function renderSetup(path = setupPath) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/screens/setup"
            element={<PairScreenDialog phoneSetup />}
          />
          <Route path="/screens/pair" element={<PairScreenDialog />} />
          <Route path="/screens" element={<p>Screens</p>} />
        </Routes>
        <PathProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("crypto", { subtle: {} });
  vi.spyOn(api, "systemIdentity").mockResolvedValue(identity);
  vi.mocked(sendPhoneSetup).mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("phone setup experience", () => {
  it("confirms the server, sends only after the user's action, and advances to approval without the QR fragment", async () => {
    const user = userEvent.setup();
    vi.mocked(sendPhoneSetup).mockResolvedValue("accepted");
    renderSetup();
    expect(await screen.findByText("Greenwood Schools")).toBeInTheDocument();
    expect(screen.getByText("https://signage.example.org")).toBeInTheDocument();
    expect(sendPhoneSetup).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Send address" }));
    expect(
      await screen.findByRole("heading", { name: "Look at your screen" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Pairing code" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("path")).toHaveTextContent(/^\/screens\/pair$/),
    );
    expect(sendPhoneSetup).toHaveBeenCalledTimes(1);
  });

  it("gives expired codes a recovery path without trying to send them again", async () => {
    const user = userEvent.setup();
    vi.mocked(sendPhoneSetup).mockResolvedValue("expired");
    renderSetup();
    await screen.findByText("Greenwood Schools");
    await user.click(screen.getByRole("button", { name: "Send address" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "already used or expired",
    );
    expect(
      screen.queryByRole("button", { name: "Send address" }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Use pairing code instead" }),
    );
    expect(
      await screen.findByRole("textbox", { name: "Pairing code" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("path")).toHaveTextContent(/^\/screens\/pair$/),
    );
    expect(sendPhoneSetup).toHaveBeenCalledTimes(1);
  });

  it("explains uncertain delivery and allows an explicit retry", async () => {
    const user = userEvent.setup();
    vi.mocked(sendPhoneSetup)
      .mockResolvedValueOnce("failed")
      .mockResolvedValueOnce("accepted");
    renderSetup();
    await screen.findByText("Greenwood Schools");
    await user.click(screen.getByRole("button", { name: "Send address" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not confirm delivery",
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("heading", { name: "Look at your screen" }),
    ).toBeInTheDocument();
    expect(sendPhoneSetup).toHaveBeenCalledTimes(2);
  });

  it("reports disabled pairing instead of claiming a network failure", async () => {
    vi.mocked(api.systemIdentity).mockResolvedValue({
      ...identity,
      pairingEnabled: false,
    });
    renderSetup();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Screen pairing is disabled",
    );
    expect(screen.getByRole("button", { name: "Send address" })).toBeDisabled();
    expect(sendPhoneSetup).not.toHaveBeenCalled();
  });

  it("recovers when the server identity request fails", async () => {
    const user = userEvent.setup();
    vi.mocked(api.systemIdentity)
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(identity);
    renderSetup();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not check this server",
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Send address" }),
      ).toBeEnabled(),
    );
  });

  it("explains an invalid setup code and offers manual pairing", () => {
    renderSetup("/screens/setup#v=1");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This setup QR code is invalid",
    );
    expect(
      screen.getByRole("textbox", { name: "Pairing code" }),
    ).toBeInTheDocument();
    expect(sendPhoneSetup).not.toHaveBeenCalled();
  });

  it("does not offer sending when Web Crypto is unavailable", async () => {
    vi.stubGlobal("isSecureContext", false);
    renderSetup();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Phone setup requires HTTPS",
    );
    expect(screen.getByRole("button", { name: "Send address" })).toBeDisabled();
  });
});
