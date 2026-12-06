// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../auth/AuthProvider";
import "../i18n";
import { AuthPage } from "./AuthPage";
import { LOGIN_THEME_COLOR, withViewportFitCover } from "./loginDocumentChrome";

const viewport = "width=device-width, initial-scale=1.0";
const studioThemeColor = "#18201d";

function renderLogin(loginBackground?: "default" | "custom") {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              setupRequired: false,
              authenticated: false,
              passkeysAvailable: false,
              passkeysUnavailableReason: "",
              loginBackground,
            },
          }),
          { headers: { "Content-Type": "application/json" } },
        ),
      ),
    ),
  );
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

function meta(name: string) {
  return document.head
    .querySelector(`meta[name="${name}"]`)
    ?.getAttribute("content");
}

describe("sign-in background", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    document.head.innerHTML = `<meta name="viewport" content="${viewport}"><meta name="theme-color" content="${studioThemeColor}">`;
  });
  afterEach(cleanup);

  it("draws the built-in background as layers and never requests the image route", async () => {
    const { container } = renderLogin("default");
    await screen.findByLabelText("Password");

    expect(container.querySelector(".login-glass")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("main")).toHaveClass("login-backdrop");
  });

  it("shows an administrator's image instead of the built-in layers", async () => {
    const { container } = renderLogin("custom");
    await screen.findByLabelText("Password");

    expect(container.querySelector("img")).toHaveAttribute(
      "src",
      "/api/v1/auth/background",
    );
    expect(container.querySelector(".login-glass")).toBeNull();
  });

  it("falls back to the built-in layers when the custom image fails", async () => {
    const { container } = renderLogin("custom");
    await screen.findByLabelText("Password");

    fireEvent.error(container.querySelector("img")!);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".login-glass")).toBeInTheDocument();
  });

  it("extends the backdrop to the document only while the page shows", async () => {
    const view = renderLogin("default");
    await screen.findByLabelText("Password");

    const root = document.documentElement;
    expect(root).toHaveAttribute("data-login-backdrop");
    expect(meta("theme-color")).toBe(LOGIN_THEME_COLOR);
    expect(meta("viewport")).toBe(`${viewport}, viewport-fit=cover`);

    view.unmount();

    expect(root).not.toHaveAttribute("data-login-backdrop");
    expect(meta("theme-color")).toBe(studioThemeColor);
    expect(meta("viewport")).toBe(viewport);
  });

  it("adds a theme colour for the page and removes it afterwards when the document has none", async () => {
    document.head.querySelector('meta[name="theme-color"]')?.remove();
    const view = renderLogin("default");
    await screen.findByLabelText("Password");
    expect(meta("theme-color")).toBe(LOGIN_THEME_COLOR);

    view.unmount();

    expect(document.head.querySelector('meta[name="theme-color"]')).toBeNull();
  });
});

describe("withViewportFitCover", () => {
  it("adds viewport-fit=cover once and keeps the other settings", () => {
    expect(withViewportFitCover(viewport)).toBe(
      `${viewport}, viewport-fit=cover`,
    );
    expect(
      withViewportFitCover(
        "width=device-width,viewport-fit=auto, initial-scale=1",
      ),
    ).toBe("width=device-width, initial-scale=1, viewport-fit=cover");
  });
});
