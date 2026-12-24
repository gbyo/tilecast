// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { isValidElement, type ReactElement } from "react";
import {
  createMemoryRouter,
  RouterProvider,
  type RouteObject,
} from "react-router";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginManifestInput } from "@tilecast/plugin-sdk/manifest";
import { studioRoutes } from "../App";
import {
  discoverStudioPlugins,
  hasStudioRoute,
  studioPlugins,
} from "./discovery";
import type { DiscoveredStudioPlugin } from "./discovery";
import type { StudioPluginSecondaryNavItem } from "./kit";
import {
  assertStudioRouteCollisions,
  pluginRouteObjects,
  pluginStandaloneRouteObjects,
} from "./routes";
import { collectSecondaryNavItems } from "./secondaryNav";

afterEach(cleanup);

const manifest = (id: string, route?: string, additionalRoutes?: string[]) => ({
  apiVersion: 2 as const,
  id,
  definitionVersion: 1,
  name: "Sample",
  description: "Sample.",
  category: "Display" as const,
  icon: "hash",
  maintainers: ["@gbyo"],
  instanceNoun: { singular: "item", plural: "items" },
  ...(route
    ? {
        studio: {
          route,
          entrypoint: "./studio/index.tsx" as const,
          additionalRoutes,
        },
      }
    : {}),
});

it("generates Studio routes for API 3 manifests with omitted lists", () => {
  const settingsOnly = {
    ...manifest("settings_only"),
    apiVersion: 3,
    studio: { route: "/plugins/settings-only" },
    api: { basePaths: ["/plugins/settings-only"] },
    settings: {
      organization: [{ key: "title", label: "Title", control: "text" }],
    },
  } satisfies PluginManifestInput;
  const fieldless = {
    ...settingsOnly,
    id: "fieldless",
    studio: { route: "/plugins/fieldless" },
    api: { basePaths: ["/plugins/fieldless"] },
    instances: [
      {
        kind: "item",
        path: "items",
        noun: { singular: "item", plural: "items" },
        operations: { singular: "FieldlessItem", plural: "FieldlessItems" },
        targeting: "none",
        schedule: "none",
      },
    ],
  } satisfies PluginManifestInput;
  const plugins = discoverStudioPlugins(
    {
      "/plugins/settings-only/tilecast.plugin.json": settingsOnly,
      "/plugins/fieldless/tilecast.plugin.json": fieldless,
    },
    {},
  );
  expect(plugins[1]?.manifest).toMatchObject({ instances: [] });
  expect(plugins[0]?.manifest).toMatchObject({
    instances: [{ fields: [], schedule: "none" }],
  });
  const routes = pluginRouteObjects(plugins);
  expect(
    routes.find((route) => route.path === "settings-only")?.children?.[0]
      ?.index,
  ).toBe(true);
  expect(
    routes
      .find((route) => route.path === "fieldless")
      ?.children?.some((route) => route.path === "items/new"),
  ).toBe(true);
});

function discoverSample(
  id: string,
  route: string,
  additionalRoutes: string[] | undefined,
  standaloneRoutes: NonNullable<
    Parameters<typeof pluginStandaloneRouteObjects>[1] extends never
      ? never
      : import("./kit").StudioPluginDefinition["standaloneRoutes"]
  >,
) {
  return discoverStudioPlugins(
    {
      [`../../../../plugins/sample-${id}/tilecast.plugin.json`]: manifest(
        id,
        route,
        additionalRoutes,
      ),
    },
    {
      [`../../../../plugins/sample-${id}/studio/index.tsx`]: {
        default: { id, standaloneRoutes },
      },
    },
  );
}

describe("Studio plugin discovery", () => {
  it("finds every bundled plugin's Studio entry point at build time", () => {
    expect(studioPlugins().map((plugin) => plugin.id)).toEqual([
      "bell_schedule",
      "countdown_bar",
      "emergency_alerts",
      "forms",
      "menu_board",
      "now_serving",
      "planning_center",
      "room_sign",
    ]);
    expect(hasStudioRoute("/plugins/countdown-bar")).toBe(true);
    expect(hasStudioRoute("/plugins/some-future-plugin")).toBe(false);
    for (const plugin of studioPlugins()) {
      expect(plugin.definition.icon, plugin.id).toBeDefined();
    }
  });

  it("pairs manifests and entry points by directory and refuses a mismatch", () => {
    const found = discoverStudioPlugins(
      {
        "../../../../plugins/sample-tally/tilecast.plugin.json": manifest(
          "sample_tally",
          "/plugins/sample-tally",
        ),
      },
      {
        "../../../../plugins/sample-tally/studio/index.tsx": {
          default: {
            id: "sample_tally",
            routes: [{ index: true, element: <p>Sample</p> }],
          },
        },
      },
    );
    expect(found).toMatchObject([
      {
        id: "sample_tally",
        dir: "sample-tally",
        route: "/plugins/sample-tally",
      },
    ]);

    expect(() =>
      discoverStudioPlugins(
        {
          "../../../../plugins/sample-tally/tilecast.plugin.json": manifest(
            "sample_tally",
            "/plugins/sample-tally",
          ),
        },
        {
          "../../../../plugins/sample-tally/studio/index.tsx": {
            default: { id: "other_plugin" },
          },
        },
      ),
    ).toThrow(/must export defineStudioPlugin/);
    expect(() =>
      discoverStudioPlugins(
        {
          "../../../../plugins/sample-tally/tilecast.plugin.json":
            manifest("sample_tally"),
        },
        {
          "../../../../plugins/sample-tally/studio/index.tsx": {
            default: { id: "sample_tally" },
          },
        },
      ),
    ).toThrow(/declares no studio route/);
  });

  it("mounts a plugin's routes below /plugins behind the install gate", () => {
    const [route] = pluginRouteObjects(
      discoverStudioPlugins(
        {
          "../../../../plugins/sample-tally/tilecast.plugin.json": manifest(
            "sample_tally",
            "/plugins/sample-tally",
          ),
        },
        {
          "../../../../plugins/sample-tally/studio/index.tsx": {
            default: {
              id: "sample_tally",
              routes: [
                { index: true, element: <p>Sample</p> },
                {
                  path: "new",
                  element: <p>New</p>,
                  handle: { breadcrumb: "New", breadcrumbKey: "crumbs.new" },
                },
              ],
            },
          },
        },
      ),
    );
    expect(route?.path).toBe("sample-tally");
    expect(route?.handle).toEqual({
      breadcrumb: "Sample",
      pluginManagementRoute: "sample_tally",
    });
    expect(isValidElement(route?.element)).toBe(true);
    expect(
      (route?.element as { props: { pluginId: string } }).props.pluginId,
    ).toBe("sample_tally");
    expect(route?.children).toHaveLength(2);
    // A plugin's breadcrumb key is qualified with its own namespace.
    expect(route?.children?.[1]?.handle).toEqual({
      breadcrumb: "New",
      breadcrumbKey: { ns: "plugin.sample_tally", key: "crumbs.new" },
    });
  });

  it("mounts standalone routes at their absolute paths with per-route gates", () => {
    const plugins = discoverSample(
      "sample_tally",
      "/plugins/sample-tally",
      ["/tally", "/tally-inbox"],
      [
        {
          path: "/tally",
          gate: "install",
          topLevel: true,
          children: [{ index: true, element: <p>Tally</p> }],
        },
        {
          path: "/tally-inbox",
          gate: "none",
          topLevel: false,
          children: [{ index: true, element: <p>Inbox</p> }],
        },
      ],
    );
    const top = pluginStandaloneRouteObjects({ topLevel: true }, plugins);
    expect(top.map((route) => route.path)).toEqual(["/tally"]);
    expect(isValidElement(top[0]?.element)).toBe(true);
    const app = pluginStandaloneRouteObjects({ topLevel: false }, plugins);
    expect(app.map((route) => route.path)).toEqual(["/tally-inbox"]);
    // No gate means no wrapper element inside the Studio chrome.
    expect(app[0]?.element).toBeUndefined();
  });

  it("requires plugins.use for in-chrome routes and bounds top-level ones", () => {
    const plugins = discoverSample(
      "sample_tally",
      "/plugins/sample-tally",
      ["/tally", "/tally-inbox"],
      [
        {
          path: "/tally",
          gate: "none",
          topLevel: true,
          children: [{ index: true, element: <p>Tally</p> }],
        },
        {
          path: "/tally-inbox",
          gate: "none",
          topLevel: false,
          children: [{ index: true, element: <p>Inbox</p> }],
        },
      ],
    );
    const [inChrome] = pluginStandaloneRouteObjects(
      { topLevel: false },
      plugins,
    );
    expect(inChrome?.handle).toMatchObject({
      pluginStandaloneRoute: "sample_tally",
      capabilities: ["plugins.use"],
    });
    const [top] = pluginStandaloneRouteObjects({ topLevel: true }, plugins);
    expect(top?.handle).not.toHaveProperty("capabilities");
    expect(isValidElement(top?.element)).toBe(true);
    expect((top?.element as ReactElement).type).toBeInstanceOf(Function);
  });

  it("recovers from a standalone child crash on back navigation", async () => {
    function Crash(): never {
      throw new Error("test portal crash");
    }
    const plugins = discoverSample(
      "sample_tally",
      "/plugins/sample-tally",
      ["/tally"],
      [
        {
          path: "/tally",
          gate: "none",
          topLevel: true,
          children: [
            { index: true, element: <p>Tally list</p> },
            { path: "broken", element: <Crash /> },
          ],
        },
      ],
    );
    const router = createMemoryRouter(
      pluginStandaloneRouteObjects({ topLevel: true }, plugins),
      { initialEntries: ["/tally", "/tally/broken"], initialIndex: 1 },
    );
    render(<RouterProvider router={router} />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await act(async () => {
      await router.navigate(-1);
    });
    expect(await screen.findByText("Tally list")).toBeInTheDocument();
  });

  it("refuses standalone routes that collide or escape their declaration", () => {
    const declared = ["/tally"];
    const routes = [
      {
        path: "/tally",
        gate: "none" as const,
        topLevel: false as const,
        children: [{ index: true, element: <p>Tally</p> }],
      },
    ];
    // Two plugins claiming one path fail instead of silently overriding.
    expect(() =>
      pluginStandaloneRouteObjects({ topLevel: false }, [
        ...discoverSample("sample_a", "/plugins/sample-a", declared, routes),
        ...discoverSample("sample_b", "/plugins/sample-b", declared, routes),
      ]),
    ).toThrow(/both plugins/);
    // Below /plugins belongs to the management subtree, not standalone routes.
    expect(() =>
      pluginStandaloneRouteObjects(
        { topLevel: false },
        discoverSample(
          "sample_a",
          "/plugins/sample-a",
          ["/plugins/extra"],
          [
            {
              path: "/plugins/extra",
              gate: "none" as const,
              topLevel: false as const,
              children: [],
            },
          ],
        ),
      ),
    ).toThrow(/must not live below \/plugins/);
    // A route the manifest never declared never mounts.
    expect(() =>
      pluginStandaloneRouteObjects(
        { topLevel: false },
        discoverSample("sample_a", "/plugins/sample-a", undefined, routes),
      ),
    ).toThrow(/additionalRoutes/);
  });

  it("gives every plugin standalone route exactly one place in the Studio router", () => {
    const collect = (routes: RouteObject[], prefix: string, out: string[]) => {
      for (const route of routes) {
        const path = route.path ?? "";
        const full = path.startsWith("/")
          ? path
          : `${prefix}/${path}`.replace(/\/+/g, "/");
        // Only routes that declare their own path claim an address;
        // pathless layout routes share their parent's.
        if (path && full !== "/") out.push(full.replace(/\/$/, ""));
        collect(route.children ?? [], full || prefix, out);
      }
    };
    const paths: string[] = [];
    collect(studioRoutes, "", paths);
    const counts = new Map<string, number>();
    for (const path of paths) counts.set(path, (counts.get(path) ?? 0) + 1);
    for (const plugin of studioPlugins()) {
      for (const standalone of plugin.definition.standaloneRoutes ?? []) {
        expect(
          counts.get(standalone.path),
          `${plugin.id} ${standalone.path}`,
        ).toBe(1);
      }
    }
  });

  it("refuses a plugin that shadows a core Studio route", () => {
    // The composed tree with every bundled plugin is collision-free: the
    // App module itself asserts this at startup, and the test proves the
    // assertion holds on the real tree.
    expect(() => assertStudioRouteCollisions(studioRoutes)).not.toThrow();
    // A standalone route over a core address fails instead of overriding it.
    const shadowing = discoverSample(
      "sample_shadow",
      "/plugins/sample-shadow",
      ["/activity"],
      [
        {
          path: "/activity",
          gate: "none" as const,
          topLevel: false as const,
          children: [{ index: true, element: <p>Shadow</p> }],
        },
      ],
    );
    const routes: RouteObject[] = [
      { path: "activity", element: <p>Core activity</p> },
      ...pluginStandaloneRouteObjects({ topLevel: false }, shadowing),
    ];
    expect(() => assertStudioRouteCollisions(routes)).toThrow(
      /claimed by core and sample_shadow/,
    );
  });

  it("keeps every plugin management route below its own directory", () => {
    for (const plugin of studioPlugins()) {
      if (!plugin.definition.routes?.length) continue;
      expect(plugin.route).toBe(`/plugins/${plugin.dir}`);
    }
    expect(() =>
      pluginRouteObjects(
        discoverStudioPlugins(
          {
            "../../../../plugins/sample-tally/tilecast.plugin.json": manifest(
              "sample_tally",
              "/plugins/somewhere-else",
            ),
          },
          {
            "../../../../plugins/sample-tally/studio/index.tsx": {
              default: {
                id: "sample_tally",
                routes: [{ index: true, element: <p>Sample</p> }],
              },
            },
          },
        ),
      ),
    ).toThrow(/management route/);
  });

  it("gives every discovered plugin route a place in the Studio router", () => {
    const plugins = studioRoutes
      .flatMap((route) => route.children ?? [])
      .find((route) => route.path === "plugins");
    const paths = new Set(plugins?.children?.map((route) => route.path));
    for (const plugin of studioPlugins()) {
      expect(paths.has(plugin.route.replace("/plugins/", "")), plugin.id).toBe(
        true,
      );
    }
  });
});

describe("plugin secondary navigation", () => {
  const navItem = (id: string, to: string): StudioPluginSecondaryNavItem => ({
    id,
    to,
    icon: () => null,
    labelKey: `nav.${id}`,
  });

  const discovered = (
    id: string,
    dir: string,
    route: string,
    additionalRoutes: string[],
    secondaryNavigation: StudioPluginSecondaryNavItem[],
  ): DiscoveredStudioPlugin => ({
    id,
    dir,
    name: id,
    route,
    additionalRoutes,
    manifest: { apiVersion: 2 } as DiscoveredStudioPlugin["manifest"],
    definition: { id, secondaryNavigation },
  });

  it("collects contributions in deterministic order", () => {
    const items = collectSecondaryNavItems(
      [
        discovered(
          "forms",
          "forms",
          "/plugins/forms",
          ["/approvals"],
          [
            navItem("inbox", "/approvals/inbox"),
            navItem("approvals", "/approvals"),
          ],
        ),
        discovered(
          "alerts",
          "alerts",
          "/plugins/alerts",
          [],
          [navItem("review", "/plugins/alerts/review")],
        ),
      ],
      ["/activity", "/settings"],
    );
    expect(items.map(({ pluginId, item }) => `${pluginId}/${item.id}`)).toEqual(
      ["alerts/review", "forms/approvals", "forms/inbox"],
    );
  });

  it("refuses duplicate item ids, unowned paths, and core collisions", () => {
    const forms = (secondaryNavigation: StudioPluginSecondaryNavItem[]) =>
      discovered(
        "forms",
        "forms",
        "/plugins/forms",
        ["/approvals"],
        secondaryNavigation,
      );
    // Two plugins contributing one item id fail instead of merging.
    expect(() =>
      collectSecondaryNavItems(
        [
          forms([navItem("approvals", "/approvals")]),
          discovered(
            "other",
            "other",
            "/plugins/other",
            ["/other"],
            [navItem("approvals", "/other")],
          ),
        ],
        [],
      ),
    ).toThrow(/both plugins\/forms and plugins\/other/);
    // A path outside the plugin's declared studio routes never renders.
    expect(() =>
      collectSecondaryNavItems([forms([navItem("sneaky", "/settings")])], []),
    ).toThrow(/outside its declared studio routes/);
    // A contributed item must not shadow a core secondary entry.
    expect(() =>
      collectSecondaryNavItems(
        [forms([navItem("settings", "/plugins/forms/settings")])],
        ["/plugins/forms/settings"],
      ),
    ).toThrow(/collides with the core Studio route/);
    // An empty id fails rather than rendering a duplicate key.
    expect(() =>
      collectSecondaryNavItems([forms([navItem("", "/approvals")])], []),
    ).toThrow(/without an id/);
    // The id becomes part of an opaque native destination id.
    expect(() =>
      collectSecondaryNavItems(
        [forms([navItem("My Inbox", "/approvals")])],
        [],
      ),
    ).toThrow(/lowercase letters, digits, and hyphens/);
    expect(() =>
      collectSecondaryNavItems(
        [
          forms([
            { ...navItem("approvals", "/approvals"), iconToken: "Inbox Tray" },
          ]),
        ],
        [],
      ),
    ).toThrow(/invalid iconToken/);
  });
});
