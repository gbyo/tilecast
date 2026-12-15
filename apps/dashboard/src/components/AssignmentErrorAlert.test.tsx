// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, type RouteObject } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import { StudioRoutesProvider } from "../navigation/studioRoutes";
import { builtinCapabilities } from "../test/capabilities";
import { AssignmentErrorAlert } from "./AssignmentErrorAlert";

let capabilities: string[] = [];
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ status: { csrfToken: "csrf", capabilities } }),
}));

const routes: RouteObject[] = [
  {
    path: "/",
    children: [
      {
        path: "content-review",
        handle: {
          capabilities: [
            "content.review",
            "playlist.edit",
            "layout.edit",
            "campaign.edit",
          ],
        },
      },
    ],
  },
];

const notApproved = new ApiError(
  "This playlist has not been approved at its current revision. Approve it under Content review first.",
  409,
  "content_not_approved",
);

function renderAlert(error: unknown) {
  render(
    <MemoryRouter>
      <StudioRoutesProvider routes={routes}>
        <AssignmentErrorAlert title="Could not assign" error={error} />
      </StudioRoutesProvider>
    </MemoryRouter>,
  );
}

describe("AssignmentErrorAlert", () => {
  afterEach(() => cleanup());

  it("links a reviewer to the queue for unapproved content", () => {
    capabilities = builtinCapabilities("editor");
    renderAlert(notApproved);
    expect(
      screen.getByText(/has not been approved at its current revision/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open Content review to approve it" }),
    ).toHaveAttribute("href", "/content-review");
  });

  it("names who can approve it for an account that cannot open the queue", () => {
    capabilities = ["screen.read", "screen.assign"];
    renderAlert(notApproved);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "Ask someone who reviews content to approve it under Content review.",
      ),
    ).toBeInTheDocument();
  });

  it("shows only the Server's reason for any other refusal", () => {
    capabilities = builtinCapabilities("editor");
    renderAlert(new ApiError("Screen not found.", 404, "screen_not_found"));
    expect(screen.getByText("Screen not found.")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
