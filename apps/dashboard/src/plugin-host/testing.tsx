/**
 * `@tilecast/studio/testing` — render a plugin page the way Studio does,
 * with a query client, a router, and a signed-in user, but no server.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { catalogPlugin } from "../plugins/catalogFixtures";
export { i18n } from "../i18n";
import type { ReactNode } from "react";
import { RouterProvider, createMemoryRouter } from "react-router";
import { StudioSessionProvider, type StudioSession } from "./session";
import { builtinCapabilities } from "../test/capabilities";
import { RethrowRouteError } from "../test/RethrowRouteError";
export { StudioSessionProvider };

/**
 * A signed-in plugin session for `role`. It carries the built-in role's
 * capabilities unless a custom list is given, like the server's auth status.
 */
export function testStudioSession(
  role = "viewer",
  capabilities?: readonly string[],
): StudioSession {
  const grants = capabilities ?? builtinCapabilities(role);
  return {
    csrfToken: "tok",
    role,
    canManage: grants.includes("plugins.manage"),
    capabilities: grants,
    can: (capability) => grants.includes(capability),
    authenticated: true,
    setupRequired: false,
    isLoading: false,
    isSubmitting: false,
    logout: () => Promise.resolve(),
  };
}

export function renderPluginRoute(
  element: ReactNode,
  {
    path,
    patterns = [],
    role = "owner",
    capabilities,
  }: {
    /** The URL to open, for example "/plugins/countdown-bar/new". */
    path: string;
    /** Route patterns the element is mounted at, most specific first. */
    patterns?: string[];
    role?: string;
    /**
     * The core capabilities the signed-in user holds. Defaults to the
     * built-in role's bundle; pass a list to model a custom role.
     */
    capabilities?: string[];
  },
) {
  const grants = capabilities ?? builtinCapabilities(role);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // A data router like production Studio, so plugin editors under test get
  // the same navigation blocking the shipped shell provides.
  const router = createMemoryRouter(
    [
      ...patterns.map((pattern) => ({
        path: pattern,
        element,
        errorElement: <RethrowRouteError />,
      })),
      { path: "*", element, errorElement: <RethrowRouteError /> },
    ],
    { initialEntries: [path] },
  );
  const view = render(
    <QueryClientProvider client={client}>
      <StudioSessionProvider
        session={{
          csrfToken: "csrf",
          role,
          canManage: grants.includes("plugins.manage"),
          capabilities: grants,
          can: (capability) => grants.includes(capability),
          authenticated: true,
          setupRequired: false,
          isLoading: false,
          isSubmitting: false,
          logout: () => Promise.resolve(),
        }}
      >
        <RouterProvider router={router} />
      </StudioSessionProvider>
    </QueryClientProvider>,
  );
  return { ...view, queryClient: client };
}

/** Base UI Select hides its native control, so pick the way a person does. */
export async function chooseOption(
  selectLabel: string | RegExp,
  optionLabel: string,
) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: selectLabel }));
  await user.click(await screen.findByRole("option", { name: optionLabel }));
}

/**
 * Replace `fetch` with a small fake of the Tilecast API. `respond` answers
 * the plugin's own GET paths (return undefined to fall through); writes are
 * recorded in `submitted` and answered with an empty success. Screens, sync
 * groups, locations, and the plugin catalog get plausible defaults, with the
 * given plugins installed.
 */
export function stubStudioApi({
  respond = () => undefined,
  installed = [],
}: {
  respond?: (path: string) => unknown;
  installed?: string[];
} = {}) {
  const submitted: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const path =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const reply = (data: unknown) =>
        Promise.resolve(new Response(JSON.stringify({ data })));
      if (init?.method && init.method !== "GET") {
        submitted.push(
          JSON.parse(
            typeof init.body === "string" ? init.body : "{}",
          ) as Record<string, unknown>,
        );
        // A write answers the saved document, as the Server does.
        return reply(respond(path) ?? {});
      }
      const answer = respond(path);
      if (answer !== undefined) return reply(answer);
      if (path.endsWith("/plugins")) {
        return reply({
          items: installed.map((id) => catalogPlugin({ id })),
          unsupportedInstallations: [],
        });
      }
      if (path.endsWith("/screens")) {
        return reply({
          items: [{ id: "screen-1", name: "Cafeteria" }],
          total: 1,
        });
      }
      if (path.includes("screen-groups")) {
        return reply({ items: [], total: 0, page: 1, pageSize: 100 });
      }
      return reply({ items: [], total: 0 });
    }),
  );
  return { submitted };
}
