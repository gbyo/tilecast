// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
  act,
  render,
  screen,
  cleanup,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { api } from "../../api/client";
import { PlayerUpdatesPanel } from "./PlayerUpdatesPanel";
import {
  release,
  fleet,
  groups,
  deployment,
  detail,
  preview,
} from "./fixtures.test-support";

vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({ status: { csrfToken: "csrf", user: { role: "owner" } } }),
}));
let navigateHistory: ReturnType<typeof useNavigate>;
function Probe() {
  const navigate = useNavigate();
  useEffect(() => {
    navigateHistory = navigate;
  }, [navigate]);
  return (
    <>
      <span data-testid="url">{useLocation().search}</span>
      <button onClick={() => void navigate(-1)}>
        {/* i18n-ignore: test navigation control */}History back
      </button>
      <button onClick={() => void navigate(1)}>
        {/* i18n-ignore: test navigation control */}History forward
      </button>
    </>
  );
}
function mount(
  url = "/settings/player/updates?platform=edge&view=deployments",
  manageable = true,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rendered = render(
    <MemoryRouter initialEntries={[url]}>
      <QueryClientProvider client={client}>
        <PlayerUpdatesPanel owner={manageable} manageable={manageable} />
        <Probe />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return { ...rendered, client };
}
beforeEach(() => {
  vi.spyOn(api, "playerReleases").mockResolvedValue({
    repository: "Gibsonmb71/tilecast",
    manifestKeyConfigured: true,
    githubAuth: {
      available: false,
      connected: false,
      source: "anonymous",
      canDisconnect: false,
    },
    items: [release, { ...release, id: "r2", architecture: "aarch64" }],
  });
  vi.spyOn(api, "updateDeployments").mockResolvedValue({ items: [deployment] });
  vi.spyOn(api, "updateRecommendations").mockResolvedValue({
    items: [
      { screenId: "s1", releaseId: "r1", status: "available" },
      { screenId: "s2", releaseId: "r1", status: "available" },
      { screenId: "s3", releaseId: "r2", status: "available" },
    ],
  });
  vi.spyOn(api, "updateDeployment").mockResolvedValue(detail);
  vi.spyOn(api, "screens").mockResolvedValue({
    items: fleet,
    total: fleet.length,
  });
  vi.spyOn(api, "screenGroups").mockResolvedValue({
    items: groups,
    total: groups.length,
    page: 1,
    pageSize: 50,
  });
  vi.spyOn(api, "previewUpdateDeployment").mockImplementation((input) =>
    Promise.resolve(preview(input.screenIds)),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
describe("Player Updates workspace", () => {
  it("keeps terminal failures in history instead of active rollouts", async () => {
    vi.mocked(api.updateDeployments).mockResolvedValue({
      items: [
        { ...deployment, id: "normal", failedCount: 0, waitingForUserCount: 0 },
        {
          ...deployment,
          id: "blocked",
          status: "completed",
          failedCount: 0,
          waitingForUserCount: 0,
          incompatibleCount: 1,
        },
      ],
    });
    mount();
    const table = await screen.findByRole("table");
    expect(
      within(table).getByText("Incompatible screens: 1."),
    ).toBeInTheDocument();
    expect(
      within(table).getByRole("button", { name: "View rollout" }),
    ).toBeInTheDocument();
    const activeCard = screen
      .getAllByRole("button", { name: "View rollout" })[0]!
      .closest('[data-slot="card"]');
    expect(activeCard).not.toBeNull();
    expect(
      within(activeCard as HTMLElement).queryByText("Incompatible screens: 1."),
    ).not.toBeInTheDocument();
  });
  it("surfaces active rollouts needing attention in another family", async () => {
    vi.mocked(api.updateDeployments).mockResolvedValue({
      items: [
        deployment,
        {
          ...deployment,
          id: "windows-rollout",
          platform: "windows",
          playerFamily: "windows",
          failedCount: 2,
        },
      ],
    });
    mount("/settings/player/updates?platform=edge&view=deployments");
    const notice = await screen.findByText(
      "1 rollout needs attention in another Player type.",
    );
    expect(notice).toBeInTheDocument();
    await userEvent.click(
      within(notice.closest('[role="status"]') as HTMLElement).getByRole(
        "button",
        { name: /Windows/ },
      ),
    );
    expect(screen.getByTestId("url")).toHaveTextContent("platform=windows");
  });
  it("shows one semantic deployment row and keeps GitHub auth out of page chrome", async () => {
    mount();
    expect(screen.getByRole("tab", { name: "Deployments" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      await screen.findByText("1 screen needs a retry."),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: "View rollout" }),
    ).toHaveLength(1);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByText("One-time code")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Connect GitHub" }),
    ).not.toBeInTheDocument();
  });
  it("defaults to fleet overview and opens a review with the screen and artifact already selected", async () => {
    mount("/settings/player/updates");
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.getByRole("combobox", { name: "Player family" }),
    ).toHaveTextContent("All Players");
    await userEvent.click(
      await screen.findByRole("button", { name: "Update Lobby" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Lobby")).toBeInTheDocument();
    expect(within(dialog).queryByRole("combobox")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "Deploy update" }),
      ).toBeEnabled(),
    );
    expect(api.previewUpdateDeployment).toHaveBeenCalledWith(
      { releaseId: "r1", screenIds: ["s1"], groupIds: [] },
      "csrf",
    );
  });
  it("prepares an uncached signed artifact, rechecks the targets, then deploys", async () => {
    const catalog = await api.playerReleases();
    const current = {
      ...release,
      cacheStatus: "missing" as const,
      verificationStatus: "verified_manifest" as const,
    };
    let prepared = false;
    vi.mocked(api.playerReleases).mockImplementation(() =>
      Promise.resolve({
        ...catalog,
        items: [prepared ? release : current],
      }),
    );
    const cache = vi.spyOn(api, "cachePlayerRelease").mockImplementation(() => {
      prepared = true;
      return Promise.resolve({ id: "r1", cacheStatus: "downloading" });
    });
    const create = vi
      .spyOn(api, "createUpdateDeployment")
      .mockResolvedValue({ id: "d1", targetCount: 1 });
    mount("/settings/player/updates");
    await userEvent.click(
      await screen.findByRole("button", { name: "Update Lobby" }),
    );
    const dialog = await screen.findByRole("dialog");
    const submit = within(dialog).getByRole("button", {
      name: "Deploy update",
    });
    await waitFor(() => expect(submit).toBeEnabled());
    expect(api.previewUpdateDeployment).toHaveBeenCalledWith(
      { releaseId: "r1", screenIds: ["s1"], groupIds: [], allowUncached: true },
      "csrf",
    );
    expect(create).not.toHaveBeenCalled();
    await userEvent.click(submit);
    await waitFor(() => expect(cache).toHaveBeenCalledWith("r1", "csrf"));
    expect(create).not.toHaveBeenCalled();
    await waitFor(
      () =>
        expect(create).toHaveBeenCalledWith(
          expect.objectContaining({
            releaseId: "r1",
            screenIds: ["s1"],
            mode: "install_now",
          }),
          "csrf",
        ),
      { timeout: 4000 },
    );
    expect(api.previewUpdateDeployment).toHaveBeenCalledWith(
      { releaseId: "r1", screenIds: ["s1"], groupIds: [] },
      "csrf",
    );
    expect(cache.mock.invocationCallOrder[0]).toBeLessThan(
      create.mock.invocationCallOrder[0]!,
    );
  });
  it.each(["Cancel", "Escape"])(
    "stops an approved rollout with %s while the shared cache job is preparing",
    async (dismissal) => {
      const catalog = await api.playerReleases();
      const missing = {
        ...release,
        cacheStatus: "missing" as const,
        verificationStatus: "verified_manifest" as const,
      };
      vi.mocked(api.playerReleases).mockResolvedValue({
        ...catalog,
        items: [missing],
      });
      let finishCache!: () => void;
      const cache = vi.spyOn(api, "cachePlayerRelease").mockImplementation(
        () =>
          new Promise((resolve) => {
            finishCache = () =>
              resolve({ id: "r1", cacheStatus: "downloading" });
          }),
      );
      const create = vi
        .spyOn(api, "createUpdateDeployment")
        .mockResolvedValue({ id: "d1", targetCount: 1 });
      const { client } = mount("/settings/player/updates");
      await userEvent.click(
        await screen.findByRole("button", { name: "Update Lobby" }),
      );
      const dialog = await screen.findByRole("dialog");
      const submit = within(dialog).getByRole("button", {
        name: "Deploy update",
      });
      await waitFor(() => expect(submit).toBeEnabled());
      await userEvent.click(submit);
      await waitFor(() => expect(cache).toHaveBeenCalledWith("r1", "csrf"));
      expect(submit).toBeDisabled();
      if (dismissal === "Cancel") {
        await userEvent.click(
          within(dialog).getByRole("button", { name: "Cancel" }),
        );
      } else {
        await userEvent.keyboard("{Escape}");
      }
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
      // The shared Server job can finish successfully after closing the review.
      vi.mocked(api.playerReleases).mockResolvedValue({
        ...catalog,
        items: [release],
      });
      finishCache();
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(create).not.toHaveBeenCalled();
    },
  );

  it("can cancel while the fresh compatibility preview is in flight", async () => {
    const catalog = await api.playerReleases();
    const missing = {
      ...release,
      cacheStatus: "missing" as const,
      verificationStatus: "verified_manifest" as const,
    };
    vi.mocked(api.playerReleases).mockResolvedValue({
      ...catalog,
      items: [missing],
    });
    vi.spyOn(api, "cachePlayerRelease").mockImplementation(() => {
      vi.mocked(api.playerReleases).mockResolvedValue({
        ...catalog,
        items: [release],
      });
      return Promise.resolve({ id: "r1", cacheStatus: "downloading" });
    });
    let finishPreview!: () => void;
    const finalPreview = new Promise<ReturnType<typeof preview>>((resolve) => {
      finishPreview = () => resolve(preview(["s1"]));
    });
    vi.mocked(api.previewUpdateDeployment).mockImplementation((input) =>
      input.allowUncached
        ? Promise.resolve(preview(input.screenIds))
        : finalPreview,
    );
    const create = vi
      .spyOn(api, "createUpdateDeployment")
      .mockResolvedValue({ id: "d1", targetCount: 1 });
    const { client } = mount("/settings/player/updates");
    await userEvent.click(
      await screen.findByRole("button", { name: "Update Lobby" }),
    );
    const dialog = await screen.findByRole("dialog");
    const submit = within(dialog).getByRole("button", {
      name: "Deploy update",
    });
    await waitFor(() => expect(submit).toBeEnabled());
    await userEvent.click(submit);
    await waitFor(
      () =>
        expect(api.previewUpdateDeployment).toHaveBeenCalledWith(
          { releaseId: "r1", screenIds: ["s1"], groupIds: [] },
          "csrf",
        ),
      { timeout: 4000 },
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    finishPreview();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps a submitted rollout locked until its create request settles", async () => {
    let finishCreate!: () => void;
    const create = vi.spyOn(api, "createUpdateDeployment").mockImplementation(
      () =>
        new Promise((resolve) => {
          finishCreate = () => resolve({ id: "d1", targetCount: 1 });
        }),
    );
    const { client } = mount("/settings/player/updates");
    await userEvent.click(
      await screen.findByRole("button", { name: "Update Lobby" }),
    );
    const dialog = await screen.findByRole("dialog");
    const submit = within(dialog).getByRole("button", {
      name: "Deploy update",
    });
    await waitFor(() => expect(submit).toBeEnabled());
    await userEvent.click(submit);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(
      within(dialog).getByRole("button", { name: "Cancel" }),
    ).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    expect(dialog).toBeInTheDocument();
    finishCreate();
    await waitFor(() => expect(client.isMutating()).toBe(0));
  });

  it("groups only screens with the same recommended artifact", async () => {
    mount("/settings/player/updates");
    await userEvent.click(
      await screen.findByRole("button", { name: "Review 2 screen updates" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Lobby")).toBeInTheDocument();
    expect(within(dialog).getByText("Library")).toBeInTheDocument();
    expect(within(dialog).queryByText("ARM Hall")).not.toBeInTheDocument();
  });
  it("filters status, searches the visible fleet and offers a reset when nothing matches", async () => {
    vi.mocked(api.updateRecommendations).mockResolvedValue({
      items: [
        { screenId: "s1", releaseId: "r1", status: "available" },
        { screenId: "s2", status: "current" },
        { screenId: "s3", status: "unavailable" },
      ],
    });
    mount("/settings/player/updates");
    const available = await screen.findByRole("button", {
      name: /Updates available/,
    });
    expect(available).toHaveTextContent("1");
    await userEvent.click(available);
    expect(available).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("1 of 3 screens")).toBeInTheDocument();
    expect(screen.queryByText("Library")).not.toBeInTheDocument();
    await userEvent.type(
      screen.getByRole("textbox", { name: "Search screens" }),
      "Library",
    );
    expect(screen.getByText("No matching screens")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Clear filters" }),
    );
    expect(screen.getByText("3 of 3 screens")).toBeInTheDocument();
    expect(available).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(
      screen.getByRole("button", { name: /Unavailable or unknown/ }),
    );
    expect(screen.getByText("ARM Hall")).toBeInTheDocument();
    expect(screen.queryByText("Lobby")).not.toBeInTheDocument();
  });
  it("reviews only the selected screens for each exact artifact", async () => {
    mount("/settings/player/updates");
    await userEvent.click(
      await screen.findByRole("checkbox", { name: "Select Lobby" }),
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Select ARM Hall" }),
    );
    expect(
      screen.getByRole("checkbox", { name: "Select visible updates" }),
    ).toHaveAttribute("aria-checked", "mixed");
    expect(screen.getByText("2 screens selected")).toBeInTheDocument();
    const build = screen
      .getAllByRole("button", { name: "Review screen update" })
      .find((button) => button.closest("li")?.textContent?.includes("x86_64"));
    expect(build).toBeDefined();
    await userEvent.click(build!);
    const dialog = await screen.findByRole("dialog", {
      name: "Review Player update",
    });
    expect(within(dialog).getByText("Lobby")).toBeInTheDocument();
    expect(within(dialog).queryByText("Library")).not.toBeInTheDocument();
    expect(within(dialog).queryByText("ARM Hall")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(api.previewUpdateDeployment).toHaveBeenCalledWith(
        { releaseId: "r1", screenIds: ["s1"], groupIds: [] },
        "csrf",
      ),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Choose another version" }),
    );
    expect(
      within(dialog).getByRole("radio", { name: /x86_64/ }),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("radio", { name: /aarch64/ }),
    ).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Back" }));
    expect(within(dialog).getByText("Lobby")).toBeInTheDocument();
  });
  it("selects all visible eligible updates without retaining hidden selections", async () => {
    mount("/settings/player/updates");
    await userEvent.click(
      await screen.findByRole("checkbox", { name: "Select visible updates" }),
    );
    expect(
      screen.getByRole("checkbox", { name: "Select Library" }),
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Select ARM Hall" }),
    ).toBeChecked();
    const search = screen.getByRole("textbox", { name: "Search screens" });
    await userEvent.type(search, "Lobby");
    expect(
      screen.getByRole("checkbox", { name: "Select Lobby" }),
    ).not.toBeChecked();
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Select visible updates" }),
    );
    expect(
      screen.getByRole("checkbox", { name: "Select Lobby" }),
    ).toBeChecked();
    expect(screen.getByText("1 screen selected")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(
      screen.getByRole("checkbox", { name: "Select Library" }),
    ).not.toBeChecked();
  });
  it("does not offer fleet selection to read-only users", async () => {
    mount("/settings/player/updates", false);
    expect(await screen.findByText("Lobby")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Update Lobby" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Review .*screen update/ }),
    ).not.toBeInTheDocument();
  });
  it("uses a compact table for completed deployment history", async () => {
    vi.mocked(api.updateDeployments).mockResolvedValue({
      items: [
        {
          ...deployment,
          id: "completed",
          status: "completed",
          succeededCount: 3,
          failedCount: 0,
          waitingForUserCount: 0,
        },
      ],
    });
    mount();
    const table = await screen.findByRole("table");
    expect(within(table).getByText(release.versionName)).toBeInTheDocument();
    expect(within(table).getAllByText("Completed").length).toBeGreaterThan(0);
    expect(
      within(table).getByRole("button", { name: "View rollout" }),
    ).toBeInTheDocument();
  });
  it("uses URL-backed view and family with back/forward, preserving unrelated parameters", async () => {
    mount("/settings/player/updates?platform=edge&keep=yes");
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Releases" }));
    expect(await screen.findByText("Release library")).toBeInTheDocument();
    expect(screen.getByTestId("url")).toHaveTextContent("keep=yes");
    expect(screen.getByTestId("url")).toHaveTextContent("view=releases");
    const family = screen.getByRole("combobox", { name: "Player family" });
    await user.click(family);
    await user.click(await screen.findByRole("option", { name: "Windows" }));
    expect(screen.getByTestId("url")).toHaveTextContent("platform=windows");
    await user.click(screen.getByRole("button", { name: "History back" }));
    expect(
      screen.getByRole("combobox", { name: "Player family" }),
    ).toHaveTextContent("Tilecast Edge");
    await user.click(screen.getByRole("button", { name: "History forward" }));
    expect(
      screen.getByRole("combobox", { name: "Player family" }),
    ).toHaveTextContent("Windows");
  });
  it("discards a draft when navigating to another family and back", async () => {
    mount();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Deploy update" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /x86_64/ }));
    // Browser navigation can change the URL while the modal draft is open.
    await act(async () => {
      await navigateHistory("/settings/player/updates?platform=windows");
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "History back" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Deploy update" }));
    expect(
      screen
        .getAllByRole("radio")
        .every((r) => r.getAttribute("aria-checked") === "false"),
    ).toBe(true);
  });
  it("groups only GitHub tag variants and names each deployment action's architecture", async () => {
    mount("/settings/player/updates?platform=edge&view=releases");
    await screen.findByText("Release library");
    expect(
      screen.getAllByRole("button", { name: "0.26.0-beta.6" }),
    ).toHaveLength(1);
    expect(screen.getByText("x86_64")).toBeInTheDocument();
    expect(screen.getByText("aarch64")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Deploy aarch64" }),
    );
    const radio = await screen.findByRole("radio", {
      name: "0.26.0-beta.6 · Tilecast Edge · aarch64 · Beta",
    });
    // A concrete artifact is selected, even though the version is shared.
    expect(
      screen
        .getAllByRole("radio")
        .filter((r) => r.getAttribute("aria-checked") === "true"),
    ).toHaveLength(1);
    expect(radio).toHaveAttribute("aria-checked", "true");
    expect(radio).toBeInTheDocument();
  });
  it("does not merge direct uploads and shows actual cache bytes", async () => {
    vi.mocked(api.playerReleases).mockResolvedValue({
      repository: "Gibsonmb71/tilecast",
      manifestKeyConfigured: true,
      githubAuth: {
        available: true,
        connected: false,
        source: "anonymous",
        canDisconnect: false,
      },
      items: [
        { ...release, source: "upload", tag: "" },
        {
          ...release,
          id: "r2",
          source: "upload",
          tag: "",
          architecture: "aarch64",
          cacheStatus: "downloading",
          downloadedBytes: 20 * 1024 * 1024,
        },
      ],
    });
    mount("/settings/player/updates?platform=edge&view=releases");
    await screen.findByText(/20 MiB of 50 MiB/);
    expect(
      screen.getAllByRole("button", { name: release.versionName }),
    ).toHaveLength(2);
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "40",
    );
  });
  it("shows and retries a release sync failure while staying on Deployments", async () => {
    const sync = vi
      .spyOn(api, "checkPlayerReleases")
      .mockRejectedValueOnce(new Error("GitHub is unreachable"))
      .mockRejectedValueOnce(new Error("GitHub is still unreachable"));
    mount();
    await userEvent.click(
      screen.getByRole("button", { name: "Sync releases" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "GitHub releases could not be synchronized.",
    );
    expect(alert).toHaveTextContent("GitHub is unreachable");
    expect(screen.getByRole("tab", { name: "Deployments" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await userEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByText("GitHub is still unreachable"),
    ).toBeInTheDocument();
    expect(sync).toHaveBeenCalledTimes(2);
  });
  it("shows provider failure as an Alert and preserves releases", async () => {
    vi.mocked(api.playerReleases).mockResolvedValue({
      repository: "Gibsonmb71/tilecast",
      manifestKeyConfigured: true,
      githubAuth: {
        available: false,
        connected: false,
        source: "anonymous",
        canDisconnect: false,
      },
      providerError: "GitHub rate limit reached.",
      items: [release],
    });
    mount("/settings/player/updates?platform=edge&view=releases");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "GitHub rate limit reached.",
    );
    expect(screen.getByText(release.versionName)).toBeInTheDocument();
  });
  it("opens rollout detail and limits deployment commands by role", async () => {
    mount();
    await userEvent.click(
      await screen.findByRole("button", { name: "View rollout" }),
    );
    expect(await screen.findByText("Not enough storage.")).toBeInTheDocument();
    expect(screen.queryByText("Lobby")).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog")).getByText("Tilecast Edge · x86_64"),
    ).toBeInTheDocument();
    cleanup();
    mount("/settings/player/updates?platform=edge&view=releases", false);
    await screen.findByText("Release library");
    expect(
      screen.queryByRole("button", { name: /Deploy/ }),
    ).not.toBeInTheDocument();
  });
  it("keeps real rows during background refetch", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <MemoryRouter
        initialEntries={[
          "/settings/player/updates?platform=edge&view=deployments",
        ]}
      >
        <QueryClientProvider client={client}>
          <PlayerUpdatesPanel owner manageable />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await screen.findByText("1 screen needs a retry.");
    vi.mocked(api.updateDeployments).mockReturnValue(new Promise(() => {}));
    void client.invalidateQueries({ queryKey: ["update-deployments"] });
    await waitFor(() =>
      expect(client.isFetching({ queryKey: ["update-deployments"] })).toBe(1),
    );
    expect(screen.getByText("1 screen needs a retry.")).toBeInTheDocument();
  });
});
