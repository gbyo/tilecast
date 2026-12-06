// @vitest-environment jsdom

import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MosaicStatus } from "@/api/domains/mosaic";
import { applyCategoryChange } from "./categoryPreferences";
import { MosaicPanel } from "./MosaicPanel";
import { MosaicPrompt } from "./MosaicPrompt";
import { MosaicConsentDialog } from "./MosaicConsentDialog";

const capabilities = { systemManage: true, demoMode: false };

vi.mock("@/auth/AuthProvider", () => ({
  useAuth: () => ({
    status: { csrfToken: "token", demoMode: capabilities.demoMode },
  }),
}));
vi.mock("@/auth/capabilities", () => ({
  useCapabilities: () => ({
    can: (capability: string) =>
      capability === "system.manage" && capabilities.systemManage,
  }),
}));

function status(overrides: Partial<MosaicStatus> = {}): MosaicStatus {
  return {
    consent: "pending",
    categories: { installation: false, reliability: false, features: false },
    recommended: { installation: true, reliability: true, features: true },
    policyVersion: 0,
    currentPolicyVersion: 1,
    reviewRequired: false,
    revision: 3,
    promptPending: true,
    identityAssigned: false,
    documentation: "https://github.com/gbyo/tilecast/blob/main/docs/mosaic.md",
    metrics: { total: 84 },
    categoryInfo: [],
    reporting: {
      availability: "available",
      status: "idle",
      destination: "https://mosaic.tilecast.org",
      intervalHours: 24,
    },
    deletion: { status: "none" },
    ...overrides,
  };
}

type Call = { method: string; url: string; body: unknown };

function stubServer(
  initial: MosaicStatus,
  handlers: Record<string, (call: Call) => Response> = {},
) {
  const calls: Call[] = [];
  let current = initial;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request =
        input instanceof Request ? input : new Request(String(input), init);
      const text = request.method === "GET" ? "" : await request.text();
      const call = {
        method: request.method,
        url:
          new URL(request.url, "http://localhost").pathname +
          new URL(request.url, "http://localhost").search,
        body: text ? (JSON.parse(text) as unknown) : undefined,
      };
      calls.push(call);
      const key = `${call.method} ${new URL(request.url, "http://localhost").pathname}`;
      if (handlers[key]) return handlers[key](call);
      if (key === "GET /api/v1/system/mosaic") return json({ data: current });
      if (key === "GET /api/v1/system/mosaic/preview")
        return json({
          data: {
            report: { schema: 1, categories: ["installation"] },
            bytes: 2048,
            destination: "https://mosaic.tilecast.org",
          },
        });
      if (key === "POST /api/v1/system/mosaic/prompt")
        return json({ data: { show: true } });
      if (key === "PUT /api/v1/system/mosaic/preferences") {
        const body = call.body as {
          decision: string;
          categories: MosaicStatus["categories"];
          reviewedPolicyVersion?: number;
        };
        const enabled =
          body.decision === "share" && body.categories.installation;
        const policyVersion = enabled
          ? (body.reviewedPolicyVersion ?? current.policyVersion)
          : 0;
        current = status({
          ...current,
          policyVersion,
          reviewRequired:
            enabled && policyVersion < current.currentPolicyVersion,
          consent:
            body.decision === "share" && body.categories.installation
              ? "enabled"
              : "declined",
          categories:
            body.decision === "decline"
              ? { installation: false, reliability: false, features: false }
              : body.categories,
          revision: current.revision + 1,
          promptPending: false,
        });
        return json({ data: current });
      }
      return new Response("{}", { status: 404 });
    }),
  );
  return calls;
}

function isChecked(element: HTMLElement) {
  return element.getAttribute("aria-checked") === "true";
}

function json(body: unknown, statusCode = 200) {
  return new Response(JSON.stringify(body), {
    status: statusCode,
    headers: { "Content-Type": "application/json" },
  });
}

function renderWithClient(node: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  capabilities.systemManage = true;
  capabilities.demoMode = false;
});

describe("category rules", () => {
  it("turns dependents off with the parent and never back on silently", () => {
    const all = { installation: true, reliability: true, features: true };
    const off = applyCategoryChange(all, "installation", false);
    expect(off).toEqual({
      installation: false,
      reliability: false,
      features: false,
    });
    expect(applyCategoryChange(off, "reliability", true)).toEqual(off);
    expect(applyCategoryChange(off, "installation", true)).toEqual({
      installation: true,
      reliability: false,
      features: false,
    });
  });
});

describe("Mosaic consent prompt", () => {
  it("offers all three categories checked and saves the choice when sharing selected data", async () => {
    const user = userEvent.setup();
    const calls = stubServer(status());
    renderWithClient(<MosaicPrompt suppressed={false} />);
    const dialog = await screen.findByRole("dialog", {
      name: "Help improve Tilecast",
    });
    const fields = within(dialog).getByRole("group", {
      name: "Information to share",
    });
    expect(within(fields).getAllByRole("checkbox")).toHaveLength(3);
    for (const name of [
      "Installation statistics",
      "Reliability and performance",
      "Feature usage",
    ]) {
      expect(isChecked(within(dialog).getByRole("checkbox", { name }))).toBe(
        true,
      );
    }
    expect(within(dialog).getByText(/never included/)).toBeTruthy();
    // Nothing is saved by showing the dialog.
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
    await user.click(
      within(dialog).getByRole("checkbox", { name: "Feature usage" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Share selected data" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const put = calls.find((call) => call.method === "PUT");
    expect(put?.body).toEqual({
      revision: 3,
      reviewedPolicyVersion: 1,
      decision: "share",
      categories: { installation: true, reliability: true, features: false },
    });
  });

  it("explains disabling crash reporting without blocking the choice", async () => {
    const user = userEvent.setup();
    const calls = stubServer(status());
    renderWithClient(<MosaicPrompt suppressed={false} />);
    const dialog = await screen.findByRole("dialog");
    const reliability = within(dialog).getByRole("checkbox", {
      name: "Reliability and performance",
    });
    const notice = "Crash reporting is disabled";
    expect(within(dialog).queryByText(notice)).toBeNull();
    await user.click(reliability);
    expect(within(dialog).getByText(notice)).toBeTruthy();
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
    await user.click(reliability);
    expect(within(dialog).queryByText(notice)).toBeNull();
    await user.click(reliability);
    await user.click(
      within(dialog).getByRole("button", { name: "Share selected data" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((call) => call.method === "PUT")?.body).toMatchObject({
      categories: { installation: true, reliability: false, features: true },
    });
  });

  it("saves every category off on Don't share", async () => {
    const user = userEvent.setup();
    const calls = stubServer(status());
    renderWithClient(<MosaicPrompt suppressed={false} />);
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Don't share" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((call) => call.method === "PUT")?.body).toMatchObject({
      decision: "decline",
    });
  });

  it("disables dependent categories while installation statistics is off", async () => {
    const user = userEvent.setup();
    stubServer(status());
    renderWithClient(<MosaicPrompt suppressed={false} />);
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("checkbox", { name: "Installation statistics" }),
    );
    const reliability = within(dialog).getByRole("checkbox", {
      name: "Reliability and performance",
    });
    expect(isChecked(reliability)).toBe(false);
    expect(
      reliability.getAttribute("aria-disabled") === "true" ||
        reliability.hasAttribute("data-disabled"),
    ).toBe(true);
    await user.click(
      within(dialog).getByRole("checkbox", { name: "Installation statistics" }),
    );
    expect(
      isChecked(
        within(dialog).getByRole("checkbox", {
          name: "Reliability and performance",
        }),
      ),
    ).toBe(false);
  });

  it("closing the dialog records no decision", async () => {
    const user = userEvent.setup();
    const calls = stubServer(status());
    renderWithClient(<MosaicPrompt suppressed={false} />);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });

  it("submits the opening revision and policy if a newer status arrives while editing", async () => {
    const user = userEvent.setup();
    const calls = stubServer(status(), {
      "PUT /api/v1/system/mosaic/preferences": () =>
        json(
          { error: { code: "mosaic_preferences_changed", message: "changed" } },
          409,
        ),
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const onOpenChange = vi.fn();
    const dialog = (value: MosaicStatus) => (
      <QueryClientProvider client={client}>
        <MosaicConsentDialog status={value} open onOpenChange={onOpenChange} />
      </QueryClientProvider>
    );
    const { rerender } = render(dialog(status()));
    await screen.findByRole("dialog");
    rerender(
      dialog(
        status({ revision: 4, consent: "declined", currentPolicyVersion: 2 }),
      ),
    );
    await user.click(
      screen.getByRole("button", { name: "Share selected data" }),
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(calls.find((call) => call.method === "PUT")?.body).toMatchObject({
      revision: 3,
      reviewedPolicyVersion: 1,
    });
  });

  it("shows a decision made elsewhere instead of overwriting it", async () => {
    const user = userEvent.setup();
    const calls = stubServer(status(), {
      "PUT /api/v1/system/mosaic/preferences": () =>
        json(
          { error: { code: "mosaic_preferences_changed", message: "changed" } },
          409,
        ),
    });
    renderWithClient(<MosaicPrompt suppressed={false} />);
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Share selected data" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.filter((call) => call.method === "PUT")).toHaveLength(1);
  });

  it("is never shown to accounts without system.manage, in Demo Mode or when another admin claimed it", async () => {
    capabilities.systemManage = false;
    const calls = stubServer(status());
    renderWithClient(<MosaicPrompt suppressed={false} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls).toHaveLength(0);
    cleanup();

    capabilities.systemManage = true;
    capabilities.demoMode = true;
    renderWithClient(<MosaicPrompt suppressed={false} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();

    capabilities.demoMode = false;
    stubServer(status(), {
      "POST /api/v1/system/mosaic/prompt": () =>
        json({ data: { show: false } }),
    });
    renderWithClient(<MosaicPrompt suppressed={false} />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Mosaic settings panel", () => {
  it("saves ordinary preferences without accepting the expanded policy", async () => {
    const user = userEvent.setup();
    const calls = stubServer(
      status({
        consent: "enabled",
        categories: { installation: true, reliability: true, features: false },
        policyVersion: 2,
        currentPolicyVersion: 3,
        reviewRequired: true,
        promptPending: false,
      }),
    );
    renderWithClient(<MosaicPanel />);
    await user.click(
      await screen.findByRole("checkbox", { name: "Feature usage" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Save Mosaic preferences" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Save Mosaic preferences" }),
      ).toBeNull(),
    );
    const puts = () => calls.filter((call) => call.method === "PUT");
    expect(puts()[0]?.body).toEqual({
      revision: 3,
      decision: "share",
      categories: { installation: true, reliability: true, features: true },
    });
    await user.click(screen.getByRole("button", { name: "Review changes" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        /playback failures and recoveries by Player version/,
      ),
    ).toBeTruthy();
    await user.click(
      within(dialog).getByRole("button", { name: "Share selected data" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Review changes" }),
      ).toBeNull(),
    );
    expect(puts()[1]?.body).toMatchObject({
      revision: 4,
      reviewedPolicyVersion: 3,
    });
  });

  it("requires an explicit policy review when re-enabling sharing", async () => {
    const user = userEvent.setup();
    const calls = stubServer(
      status({
        consent: "declined",
        currentPolicyVersion: 3,
        promptPending: false,
      }),
    );
    renderWithClient(<MosaicPanel />);
    await user.click(
      await screen.findByRole("checkbox", { name: "Installation statistics" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Save Mosaic preferences" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(calls.filter((call) => call.method === "PUT")).toHaveLength(0);
    await user.click(
      within(dialog).getByRole("button", { name: "Share selected data" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      revision: 3,
      reviewedPolicyVersion: 3,
      decision: "share",
      categories: { installation: true, reliability: false, features: false },
    });
  });

  it("shows pending state with a way to decide later", async () => {
    stubServer(status({ promptPending: false }));
    renderWithClient(<MosaicPanel />);
    expect(
      await screen.findByText("Mosaic is waiting for a choice"),
    ).toBeTruthy();
    expect(screen.getByText("No choice yet")).toBeTruthy();
    expect(screen.queryByText("Crash reporting is disabled")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Review and choose" }),
    ).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Send report now" })
        .disabled,
    ).toBe(true);
  });

  it("shows schedule, destination and the exact preview when enabled", async () => {
    const user = userEvent.setup();
    stubServer(
      status({
        consent: "enabled",
        categories: { installation: true, reliability: false, features: true },
        promptPending: false,
        identityAssigned: true,
        reporting: {
          availability: "available",
          status: "sent",
          destination: "https://mosaic.tilecast.org",
          intervalHours: 24,
          lastSuccessAt: "2026-11-30T01:30:00Z",
          nextReportAt: "2026-12-01T01:30:00Z",
        },
      }),
    );
    renderWithClient(<MosaicPanel />);
    expect(await screen.findByText("Sharing")).toBeTruthy();
    expect(screen.getByText("Crash reporting is disabled")).toBeTruthy();
    expect(screen.getByText("About once a day")).toBeTruthy();
    expect(screen.getByText("https://mosaic.tilecast.org")).toBeTruthy();
    expect(
      isChecked(
        screen.getByRole("checkbox", { name: "Reliability and performance" }),
      ),
    ).toBe(false);
    await user.click(
      screen.getByRole("button", {
        name: "Show the report that would be sent",
      }),
    );
    const preview = await screen.findByLabelText("Mosaic report preview");
    expect(preview.textContent).toContain('"schema": 1');
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Delete submitted data",
      }).disabled,
    ).toBe(false);
  });

  it("locks the controls when the deployment disables Mosaic", async () => {
    stubServer(
      status({
        promptPending: false,
        reporting: {
          availability: "disabled_by_deployment",
          status: "idle",
          destination: "https://mosaic.tilecast.org",
          intervalHours: 24,
        },
      }),
    );
    renderWithClient(<MosaicPanel />);
    expect(
      await screen.findByText("Disabled by deployment policy"),
    ).toBeTruthy();
    expect(screen.queryByText("Mosaic is waiting for a choice")).toBeNull();
    for (const checkbox of screen.getAllByRole("checkbox")) {
      expect(
        checkbox.getAttribute("aria-disabled") === "true" ||
          checkbox.hasAttribute("data-disabled"),
      ).toBe(true);
    }
  });

  it("explains development builds and an unreachable collector", async () => {
    stubServer(
      status({
        consent: "enabled",
        categories: { installation: true, reliability: true, features: true },
        promptPending: false,
        reporting: {
          availability: "development_build",
          status: "collector_unavailable",
          destination: "https://mosaic.tilecast.org",
          intervalHours: 72,
        },
      }),
    );
    renderWithClient(<MosaicPanel />);
    expect(
      await screen.findByText("This build does not send reports"),
    ).toBeTruthy();
    expect(screen.getByText("Collector unreachable, will retry")).toBeTruthy();
    expect(screen.getByText("About every 72 hours")).toBeTruthy();
  });
});
