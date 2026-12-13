// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { SecurityStatus } from "../api/types";
import { SecurityPanels } from "./SecurityPage";

const authStatus: { csrfToken: string; demoMode?: boolean } = {
  csrfToken: "csrf",
};
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ status: authStatus }),
}));

afterEach(() => {
  cleanup();
  delete authStatus.demoMode;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "credentials");
});

// input-otp probes a password-manager overlay using this browser API.
if (!document.elementFromPoint) {
  document.elementFromPoint = () => null;
}

const tabs = [
  "Authenticator app",
  "Passkeys",
  "Recovery codes",
  "Authorized operators",
  "Personal access tokens",
] as const;

function renderPanels(status?: Partial<SecurityStatus>) {
  vi.spyOn(api, "listOAuthGrants").mockResolvedValue({ grants: [] });
  vi.spyOn(api, "listPersonalAccessTokens").mockResolvedValue({ pats: [] });
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter>
        <SecurityPanels
          status={{
            relyingPartyId: "tilecast.test",
            userHandle: "",
            totpEnrolled: false,
            passkeys: [],
            recoveryCodesRemaining: 10,
            enrolled: false,
            passkeysAvailable: false,
            passkeysUnavailableReason: "unsupported",
            required: true,
            policy: "all",
            authMethod: "password",
            ...status,
          }}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function panel(name: string) {
  const heading = screen.getByRole("heading", { name, hidden: true });
  const tabpanel = heading.closest<HTMLElement>('[role="tabpanel"]');
  expect(tabpanel).not.toBeNull();
  return tabpanel!;
}

describe("SecurityPanels sections", () => {
  it("opens on the authenticator section with every area one tab away", () => {
    renderPanels();
    const tablist = screen.getByRole("tablist");
    expect(
      within(tablist)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual([...tabs]);
    expect(
      within(tablist).getByRole("tab", { name: "Authenticator app" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(panel("Authenticator app")).toBeVisible();
    expect(panel("Passkeys")).not.toBeVisible();
  });

  it("switches sections without unmounting the others", () => {
    renderPanels();
    fireEvent.click(screen.getByRole("tab", { name: "Passkeys" }));
    expect(screen.getByRole("tab", { name: "Passkeys" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(panel("Passkeys")).toBeVisible();
    expect(panel("Authenticator app")).not.toBeVisible();
    // Inactive panels stay mounted so in-progress flows survive switching.
    expect(
      screen.getByRole("heading", { name: "Authenticator app", hidden: true }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Recovery codes", hidden: true }),
    ).toBeInTheDocument();
  });

  it("reaches every section from its tab", async () => {
    renderPanels();
    // The grant and token sections render once their queries resolve.
    await screen.findByRole("heading", {
      name: "Authorized operators",
      hidden: true,
    });
    await screen.findByRole("heading", {
      name: "Personal access tokens",
      hidden: true,
    });
    for (const name of tabs) {
      fireEvent.click(screen.getByRole("tab", { name }));
      expect(panel(name)).toBeVisible();
    }
  });
});

// Removing a factor already needs the password. Adding one does too, so a
// borrowed session cannot add a factor that outlives it.
describe("adding a factor", () => {
  it("sends the password with the authenticator code", async () => {
    vi.spyOn(api, "beginTotpEnrollment").mockResolvedValue({
      provisioningUri: "otpauth://totp/Tilecast:owner?secret=ABCDEF",
      secret: "ABCDEF",
    });
    const confirm = vi
      .spyOn(api, "confirmTotpEnrollment")
      .mockResolvedValue({} as SecurityStatus);
    renderPanels();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Set up" }));
    await user.type(await screen.findByLabelText("Six-digit code"), "123456");
    const submit = screen.getByRole("button", { name: "Confirm" });
    expect(submit).toBeDisabled();
    await user.type(
      screen.getByLabelText("Account password"),
      "correct horse battery staple",
    );
    await user.click(submit);

    expect(confirm).toHaveBeenCalledWith(
      "123456",
      "correct horse battery staple",
      "csrf",
    );
  });

  it("asks for the password before it starts a passkey", async () => {
    vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: { create: vi.fn().mockResolvedValue(null), get: vi.fn() },
    });
    const options = vi
      .spyOn(api, "passkeyRegistrationOptions")
      .mockResolvedValue({
        challengeToken: "challenge",
        options: {},
      });
    renderPanels({ passkeysAvailable: true, passkeysUnavailableReason: "" });
    const user = userEvent.setup();

    await user.click(screen.getByRole("tab", { name: "Passkeys" }));
    await user.click(screen.getByRole("button", { name: "Add a passkey" }));
    // The dialog asks first; nothing reaches the server without a password.
    const dialog = await screen.findByRole("dialog");
    expect(options).not.toHaveBeenCalled();
    const submit = within(dialog).getByRole("button", {
      name: "Add a passkey",
    });
    expect(submit).toBeDisabled();
    await user.type(
      within(dialog).getByLabelText("Account password"),
      "correct horse battery staple",
    );
    await user.click(submit);

    expect(options).toHaveBeenCalledWith(
      "correct horse battery staple",
      "csrf",
    );
  });

  it("stops a passkey registration when the dialog is cancelled", async () => {
    vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
    const create = vi.fn().mockResolvedValue({});
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: { create, get: vi.fn() },
    });
    let answerOptions: (value: {
      challengeToken: string;
      options: Record<string, unknown>;
    }) => void = () => {};
    vi.spyOn(api, "passkeyRegistrationOptions").mockImplementation(
      () =>
        new Promise((resolve) => {
          answerOptions = resolve;
        }),
    );
    const save = vi.spyOn(api, "registerPasskey");
    renderPanels({ passkeysAvailable: true, passkeysUnavailableReason: "" });
    const user = userEvent.setup();

    await user.click(screen.getByRole("tab", { name: "Passkeys" }));
    await user.click(screen.getByRole("button", { name: "Add a passkey" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByLabelText("Account password"),
      "correct horse battery staple",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Add a passkey" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    answerOptions({
      challengeToken: "challenge",
      options: { challenge: "AAAA", user: { id: "AAAA", name: "owner" } },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(create).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("offers no new factor in Demo Mode, which has no password to enter", () => {
    authStatus.demoMode = true;
    vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: { create: vi.fn(), get: vi.fn() },
    });
    renderPanels({ passkeysAvailable: true, passkeysUnavailableReason: "" });

    expect(
      screen.queryByRole("button", { name: "Set up" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add a passkey", hidden: true }),
    ).not.toBeInTheDocument();
    expect(
      within(panel("Authenticator app")).getByText(
        /Demo Mode can't add sign-in methods/,
      ),
    ).toBeInTheDocument();
  });
});
