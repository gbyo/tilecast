// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../auth/AuthProvider";
import { i18n } from "../i18n";
import { AuthPage } from "./AuthPage";

const status = {
  setupRequired: false,
  authenticated: false,
  passkeysAvailable: true,
  passkeysUnavailableReason: "",
};

function renderLogin() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/login"]}>
        <AuthProvider>
          <AuthPage mode="login" />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/**
 * Realistic fetch stub body: the typed transport reads through
 * openapi-fetch (headers and all), so doubles must be real Responses,
 * not json-only fakes.
 */
function jsonResponse(data: unknown, ok = true, statusCode = 200) {
  return new Response(JSON.stringify(ok ? { data } : data), {
    status: statusCode,
    headers: { "Content-Type": "application/json" },
  });
}

/** The transport calls fetch(urlString, init); tolerate a Request too. */
function requestUrl(input: string | Request): string {
  return typeof input === "string" ? input : input.url;
}

async function signIn() {
  await userEvent.type(
    await screen.findByLabelText("Email or username"),
    "owner@example.org",
  );
  await userEvent.type(screen.getByLabelText("Password"), "a long password");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("sign-in with a second factor", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(cleanup);

  it("allows revealing a password without submitting the login form", async () => {
    const fetchMock = vi.fn((input: string | Request) => {
      if (requestUrl(input).endsWith("/auth/status"))
        return Promise.resolve(
          jsonResponse({ ...status, passkeysAvailable: false }),
        );
      throw new Error("Unexpected authentication request");
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLogin();

    const password = await screen.findByLabelText("Password");
    const toggle = screen.getByRole("button", { name: "Show password" });
    expect(password).toHaveAttribute("type", "password");
    await userEvent.type(password, "example-password");
    await userEvent.click(toggle);
    expect(password).toHaveAttribute("type", "text");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(password).toHaveValue("example-password");
    await userEvent.click(toggle);
    expect(password).toHaveAttribute("type", "password");
    expect(
      fetchMock.mock.calls.some(([input]) =>
        requestUrl(input).endsWith("/auth/login"),
      ),
    ).toBe(false);
  });

  it("associates invalid login fields with their error messages", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(jsonResponse({ ...status, passkeysAvailable: false })),
      ),
    );
    renderLogin();
    const password = await screen.findByLabelText("Password");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() =>
      expect(password).toHaveAttribute("aria-describedby", "password-error"),
    );
    expect(document.getElementById("password-error")).toBeInTheDocument();
    expect(password).toHaveAttribute("aria-invalid", "true");
  });

  it("asks for a code instead of signing in when the account is enrolled", async () => {
    const fetchMock = vi.fn((input: string | Request) => {
      const url = requestUrl(input);
      if (url.endsWith("/auth/status"))
        return Promise.resolve(jsonResponse(status));
      if (url.endsWith("/auth/login"))
        return Promise.resolve(
          jsonResponse({
            mfaRequired: true,
            challengeToken: "challenge-token",
            methods: ["totp", "recovery_code"],
          }),
        );
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderLogin();
    await signIn();

    expect(
      await screen.findByRole("heading", { name: "Two-step verification" }),
    ).toBeTruthy();
    // The password step must not have produced a session.
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  });

  it("sends the challenge token with the verification code", async () => {
    const verify = vi.fn();
    const fetchMock = vi.fn((input: string | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.endsWith("/auth/status"))
        return Promise.resolve(jsonResponse(status));
      if (url.endsWith("/auth/login"))
        return Promise.resolve(
          jsonResponse({
            mfaRequired: true,
            challengeToken: "challenge-token",
            methods: ["totp"],
          }),
        );
      if (url.endsWith("/auth/mfa/verify")) {
        verify(JSON.parse(init?.body as string));
        return Promise.resolve(
          jsonResponse({
            user: {
              id: "user-1",
              name: "Owner",
              username: "owner@example.org",
              role: "owner",
              active: true,
              createdAt: "2026-01-01T00:00:00Z",
            },
            csrfToken: "csrf",
            authMethod: "totp",
            mfaEnrollmentRequired: false,
          }),
        );
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderLogin();
    await signIn();
    await userEvent.type(
      await screen.findByLabelText("Verification code"),
      "123456",
    );
    await userEvent.click(screen.getByRole("button", { name: "Verify" }));

    await waitFor(() =>
      expect(verify).toHaveBeenCalledWith({
        challengeToken: "challenge-token",
        code: "123456",
      }),
    );
  });

  // A wrong code must leave the attempt open rather than dropping the user
  // back to the password form, which would waste the challenge.
  it("keeps the challenge open after an incorrect code", async () => {
    const fetchMock = vi.fn((input: string | Request) => {
      const url = requestUrl(input);
      if (url.endsWith("/auth/status"))
        return Promise.resolve(jsonResponse(status));
      if (url.endsWith("/auth/login"))
        return Promise.resolve(
          jsonResponse({
            mfaRequired: true,
            challengeToken: "challenge-token",
            methods: ["totp"],
          }),
        );
      if (url.endsWith("/auth/mfa/verify"))
        return Promise.resolve(
          jsonResponse(
            {
              error: {
                code: "invalid_code",
                message: "That code is not correct.",
              },
            },
            false,
            401,
          ),
        );
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderLogin();
    await signIn();
    await userEvent.type(
      await screen.findByLabelText("Verification code"),
      "000000",
    );
    await userEvent.click(screen.getByRole("button", { name: "Verify" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That code is not correct.",
    );
    expect(screen.getByLabelText("Verification code")).toBeTruthy();
  });

  it("waits for passkey autofill to settle before explicit passkey sign-in", async () => {
    let conditionalSignal: AbortSignal | undefined;
    let releaseConditional: (() => void) | undefined;
    let conditionalSettled = false;
    const getCredential = vi.fn(
      (options: CredentialRequestOptions): Promise<Credential | null> => {
        if (options.mediation === "conditional") {
          conditionalSignal = options.signal ?? undefined;
          return new Promise<Credential | null>((_, reject) => {
            releaseConditional = () =>
              reject(new DOMException("aborted", "AbortError"));
          }).finally(() => {
            conditionalSettled = true;
          });
        }
        expect(conditionalSignal?.aborted).toBe(true);
        expect(conditionalSettled).toBe(true);
        return Promise.reject(new DOMException("cancelled", "NotAllowedError"));
      },
    );
    vi.stubGlobal(
      "PublicKeyCredential",
      Object.assign(function () {} as unknown as typeof PublicKeyCredential, {
        isConditionalMediationAvailable: () => Promise.resolve(true),
      }),
    );
    vi.stubGlobal("navigator", { credentials: { get: getCredential } });

    const fetchMock = vi.fn((input: string | Request) => {
      const url = requestUrl(input);
      if (url.endsWith("/auth/status"))
        return Promise.resolve(jsonResponse(status));
      if (url.endsWith("/auth/passkey/login/options"))
        return Promise.resolve(
          jsonResponse({
            challengeToken: "passkey-challenge",
            options: {
              challenge: "aGVsbG8",
              rpId: "localhost",
              userVerification: "required",
            },
          }),
        );
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderLogin();
    await screen.findByLabelText("Email or username");
    await waitFor(() => expect(getCredential).toHaveBeenCalledTimes(1));

    await userEvent.click(
      screen.getByRole("button", { name: "Sign in with a passkey" }),
    );

    await waitFor(() => expect(conditionalSignal?.aborted).toBe(true));
    expect(getCredential).toHaveBeenCalledTimes(1);
    releaseConditional?.();
    await waitFor(() => expect(getCredential).toHaveBeenCalledTimes(2));
    expect(conditionalSettled).toBe(true);
    vi.unstubAllGlobals();
  });

  it("offers a passwordless passkey button only when the server supports it", async () => {
    const fetchMock = vi.fn((input: string | Request) => {
      const url = requestUrl(input);
      if (url.endsWith("/auth/status"))
        return Promise.resolve(
          jsonResponse({
            ...status,
            passkeysAvailable: false,
            passkeysUnavailableReason: "Passkeys require HTTPS.",
          }),
        );
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderLogin();
    await screen.findByLabelText("Email or username");
    expect(
      screen.queryByRole("button", { name: "Sign in with a passkey" }),
    ).toBeNull();
  });
});

describe("localized authentication errors", () => {
  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await i18n.changeLanguage("en");
  });

  it("presents login failures through the localized API error path", async () => {
    await i18n.changeLanguage("ru");
    const fetchMock = vi.fn((input: string | Request) => {
      const url = requestUrl(input);
      if (url.endsWith("/auth/status"))
        return Promise.resolve(jsonResponse(status));
      if (url.endsWith("/auth/login"))
        return Promise.resolve(
          jsonResponse(
            {
              error: {
                code: "rate_limited",
                message: "Server-provided login failure.",
              },
            },
            false,
            429,
          ),
        );
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderLogin();
    await userEvent.type(
      await screen.findByLabelText("Электронная почта или имя пользователя"),
      "owner@example.org",
    );
    await userEvent.type(screen.getByLabelText("Пароль"), "a long password");
    await userEvent.click(screen.getByRole("button", { name: "Войти" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Слишком много попыток. Подождите немного и повторите попытку.",
    );
    expect(alert).not.toHaveTextContent("Server-provided login failure.");
  });

  it("presents MFA verification failures through the localized API error path", async () => {
    await i18n.changeLanguage("ru");
    const fetchMock = vi.fn((input: string | Request) => {
      const url = requestUrl(input);
      if (url.endsWith("/auth/status"))
        return Promise.resolve(jsonResponse(status));
      if (url.endsWith("/auth/login"))
        return Promise.resolve(
          jsonResponse({
            mfaRequired: true,
            challengeToken: "challenge-token",
            methods: ["totp"],
          }),
        );
      if (url.endsWith("/auth/mfa/verify"))
        return Promise.resolve(
          jsonResponse(
            {
              error: {
                code: "rate_limited",
                message: "Server-provided verification failure.",
              },
            },
            false,
            429,
          ),
        );
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderLogin();
    await userEvent.type(
      await screen.findByLabelText("Электронная почта или имя пользователя"),
      "owner@example.org",
    );
    await userEvent.type(screen.getByLabelText("Пароль"), "a long password");
    await userEvent.click(screen.getByRole("button", { name: "Войти" }));
    await userEvent.type(
      await screen.findByLabelText("Код подтверждения"),
      "000000",
    );
    await userEvent.click(screen.getByRole("button", { name: "Проверить" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Слишком много попыток. Подождите немного и повторите попытку.",
    );
    expect(alert).not.toHaveTextContent(
      "Server-provided verification failure.",
    );
  });
});
