// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../auth/AuthProvider";
import { i18n } from "../i18n";
import { AuthPage } from "./AuthPage";
import { browserTimezone } from "./setupDraft";

function renderSetup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/setup"]}>
        <AuthProvider>
          <AuthPage mode="setup" />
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

async function fillAccount() {
  await userEvent.type(
    await screen.findByLabelText("Your name"),
    "Ada Lovelace",
  );
  await userEvent.type(screen.getByLabelText("Email or username"), "ada");
  await userEvent.type(
    screen.getByLabelText("Password"),
    "a very long password",
  );
}

describe("guided first-install setup", () => {
  afterEach(() => {
    cleanup();
    sessionStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("walks Organization, Owner account, then Review before creating", async () => {
    const resolved = Intl.DateTimeFormat().resolvedOptions();
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
      ...resolved,
      timeZone: "Pacific/Chatham",
    });
    vi.spyOn(Intl, "supportedValuesOf").mockReturnValue(["America/New_York"]);
    const requests: { url: string; body?: unknown }[] = [];
    const fetchMock = vi.fn((input: string | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.endsWith("/auth/status"))
        return Promise.resolve(
          jsonResponse({ setupRequired: true, authenticated: false }),
        );
      if (url.endsWith("/auth/setup")) {
        requests.push({
          url,
          body: JSON.parse(init?.body as string) as unknown,
        });
        return Promise.resolve(
          jsonResponse({
            user: {
              id: "user-1",
              name: "Ada Lovelace",
              username: "ada",
              role: "owner",
              active: true,
              createdAt: "2026-01-01T00:00:00Z",
            },
            csrfToken: "csrf",
            authMethod: "password",
            mfaEnrollmentRequired: false,
          }),
        );
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderSetup();

    expect(
      await screen.findByRole("heading", { name: "Set up Tilecast" }),
    ).toBeInTheDocument();
    await userEvent.type(
      screen.getByLabelText("Organization name"),
      " Acme Library ",
    );
    await userEvent.keyboard("{Enter}");
    await fillAccount();
    await userEvent.type(
      await screen.findByLabelText("Confirm password"),
      "a very long password",
    );
    await userEvent.click(screen.getByRole("button", { name: "Review" }));

    // The review step summarizes without echoing the password, and the
    // installation is created only from there.
    expect(
      await screen.findByRole("heading", { name: "Review and create" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Acme Library")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Review and create" }),
    ).toHaveFocus();
    // The organization timezone comes from this browser and is shown before
    // it is stored.
    const timezone = browserTimezone();
    expect(screen.getByLabelText("Time zone")).toHaveValue(timezone);
    await userEvent.selectOptions(
      screen.getByLabelText("Time zone"),
      "America/New_York",
    );
    await userEvent.selectOptions(screen.getByLabelText("Time zone"), timezone);
    expect(screen.getByLabelText("Time zone")).toHaveValue(timezone);
    await userEvent.selectOptions(
      screen.getByLabelText("Time zone"),
      "America/New_York",
    );
    expect(requests).toHaveLength(0);
    expect(screen.queryByDisplayValue("a very long password")).toBeNull();
    // Review lists the answers, never the password as text.
    expect(document.body.textContent).not.toContain("a very long password");
    await userEvent.click(
      screen.getByRole("button", { name: "Edit Organization" }),
    );
    const organization = screen.getByLabelText("Organization name");
    await userEvent.clear(organization);
    await userEvent.type(organization, " City Library ");
    await userEvent.click(screen.getByRole("button", { name: "Review" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit Sign-in name" }),
    );
    expect(screen.getByLabelText("Email or username")).toHaveFocus();
    expect(screen.getByLabelText("Email or username")).toHaveValue("ada");
    await userEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText("City Library")).toBeVisible();
    expect(requests).toHaveLength(0);

    await userEvent.click(
      screen.getByRole("button", { name: "Create installation" }),
    );
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]?.url).toContain("/auth/setup");
    expect(requests[0]?.body).toEqual({
      organizationName: "City Library",
      ownerName: "Ada Lovelace",
      username: "ada",
      password: "a very long password",
      timezone: "America/New_York",
    });
  });

  it("falls back to UTC for a numeric browser timezone offset", () => {
    const resolved = Intl.DateTimeFormat().resolvedOptions();
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
      ...resolved,
      timeZone: "+00:00",
    });
    expect(browserTimezone()).toBe("UTC");
  });

  it("guides a Managed installation through the code, account, and organization", async () => {
    const setupRequests: Record<string, unknown>[] = [];
    const codeChecks: unknown[] = [];
    let codeAttempts = 0;
    const fetchMock = vi.fn((input: string | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.endsWith("/auth/status"))
        return Promise.resolve(
          jsonResponse({
            setupRequired: true,
            setupCodeRequired: true,
            authenticated: false,
          }),
        );
      if (url.endsWith("/auth/setup/code")) {
        codeChecks.push(JSON.parse(init?.body as string) as unknown);
        codeAttempts += 1;
        return Promise.resolve(
          codeAttempts === 1
            ? jsonResponse(
                {
                  error: {
                    code: "setup_code_invalid",
                    message: "The setup code is not correct.",
                  },
                },
                false,
                403,
              )
            : new Response(null, { status: 204 }),
        );
      }
      if (url.endsWith("/auth/setup")) {
        setupRequests.push(
          JSON.parse(init?.body as string) as Record<string, unknown>,
        );
        return Promise.resolve(
          jsonResponse(
            {
              error: {
                code: "setup_code_expired",
                message: "The setup code has expired.",
              },
            },
            false,
            403,
          ),
        );
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderSetup();

    expect(
      await screen.findByRole("heading", { name: "Tilecast is installed" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Get started" }));
    // The recovery command is offered on the host, never a code.
    expect(
      await screen.findByText("sudo tilecast-admin setup-code"),
    ).toBeInTheDocument();
    await userEvent.type(
      screen.getByLabelText("Setup code"),
      "k7qm-4rtx-9wzd{Enter}",
    );
    expect(
      await screen.findByText("The setup code is not correct."),
    ).toBeInTheDocument();
    const code = screen.getByLabelText("Setup code");
    expect(code).toHaveAccessibleDescription(/The setup code is not correct/);
    await userEvent.clear(code);
    await userEvent.type(code, " k7qm-4rtx-9wzc ");
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(
      await screen.findByRole("heading", {
        name: "Create your administrator account",
      }),
    ).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Your name"), "Ada Lovelace");
    await userEvent.type(screen.getByLabelText("Email or username"), "ada");
    await userEvent.type(
      screen.getByLabelText("Password"),
      "a very long password",
    );
    await userEvent.type(
      screen.getByLabelText("Confirm password"),
      "a different password",
    );
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(
      await screen.findByText("Passwords do not match"),
    ).toBeInTheDocument();
    const confirm = screen.getByLabelText("Confirm password");
    expect(confirm).toHaveFocus();
    expect(confirm).toHaveAccessibleDescription("Passwords do not match");
    await userEvent.clear(confirm);
    await userEvent.type(confirm, "a very long password");
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.type(
      await screen.findByLabelText("Organization name"),
      "Acme Library",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Create installation" }),
    );

    await waitFor(() => expect(setupRequests).toHaveLength(1));
    expect(setupRequests[0]).toEqual({
      organizationName: "Acme Library",
      ownerName: "Ada Lovelace",
      username: "ada",
      password: "a very long password",
      // The account request carries the code as the Server compares it.
      setupCode: "K7QM4RTX9WZC",
    });
    expect(codeChecks).toEqual([
      { setupCode: "k7qm-4rtx-9wzd" },
      { setupCode: "k7qm-4rtx-9wzc" },
    ]);
    // A code that stopped working returns to the code step with the reason.
    expect(
      await screen.findByText(
        "The setup code has expired. Run tilecast-admin setup-code on the server to issue a new one.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Secure your installation" }),
    ).toBeInTheDocument();
    // The code never reaches a URL or this tab's storage.
    expect(
      fetchMock.mock.calls.every(
        ([input]) => !requestUrl(input).toLowerCase().includes("k7qm"),
      ),
    ).toBe(true);
    expect(JSON.stringify({ ...sessionStorage })).not.toMatch(
      /k7qm|very long password/i,
    );
  });

  it("refuses to advance with an invalid answer and keeps the schema message", async () => {
    const fetchMock = vi.fn((input: string | Request) => {
      if (requestUrl(input).endsWith("/auth/status"))
        return Promise.resolve(
          jsonResponse({ setupRequired: true, authenticated: false }),
        );
      throw new Error(`unexpected request: ${requestUrl(input)}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderSetup();
    await screen.findByLabelText("Organization name");

    await userEvent.type(screen.getByLabelText("Organization name"), "A");
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    // One character is below the schema minimum, so the flow stays and
    // reports the same message the single-form setup used.
    expect(
      await screen.findByText("Enter an organization name"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Organization name")).toHaveFocus();
  });

  it("catches a mismatched confirmation on review submit", async () => {
    const fetchMock = vi.fn((input: string | Request) => {
      if (requestUrl(input).endsWith("/auth/status"))
        return Promise.resolve(
          jsonResponse({ setupRequired: true, authenticated: false }),
        );
      throw new Error(`unexpected request: ${requestUrl(input)}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderSetup();

    await userEvent.type(
      await screen.findByLabelText("Organization name"),
      "Acme Library{Enter}",
    );
    await fillAccount();
    await userEvent.type(
      await screen.findByLabelText("Confirm password"),
      "a different password!",
    );
    await userEvent.click(screen.getByRole("button", { name: "Review" }));

    expect(
      await screen.findByText("Passwords do not match"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Review and create" }),
    ).toBeNull();
  });
});

describe("localized setup errors", () => {
  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await i18n.changeLanguage("en");
  });

  it("presents setup failures through the localized API error path", async () => {
    await i18n.changeLanguage("ru");
    const fetchMock = vi.fn((input: string | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.endsWith("/auth/status"))
        return Promise.resolve(
          jsonResponse({ setupRequired: true, authenticated: false }),
        );
      if (url.endsWith("/auth/setup"))
        return Promise.resolve(
          jsonResponse(
            {
              error: {
                code: "rate_limited",
                message: "Server-provided setup failure.",
              },
            },
            false,
            429,
          ),
        );
      throw new Error(`unexpected request: ${url} ${init?.method}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderSetup();

    await userEvent.type(
      await screen.findByLabelText("Название организации"),
      "Acme Library{Enter}",
    );
    await userEvent.type(
      await screen.findByLabelText("Ваше имя"),
      "Ada Lovelace",
    );
    await userEvent.type(
      screen.getByLabelText("Электронная почта или имя пользователя"),
      "ada",
    );
    await userEvent.type(
      screen.getByLabelText("Пароль"),
      "a very long password",
    );
    await userEvent.type(
      await screen.findByLabelText("Подтверждение пароля"),
      "a very long password",
    );
    await userEvent.click(screen.getByRole("button", { name: "К проверке" }));
    expect(
      await screen.findByRole("heading", { name: "Проверьте и создайте" }),
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Создать установку" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Слишком много попыток. Подождите немного и повторите попытку.",
    );
    expect(alert).not.toHaveTextContent("Server-provided setup failure.");
  });
});
