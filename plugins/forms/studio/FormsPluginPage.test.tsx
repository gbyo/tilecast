// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n, renderPluginRoute } from "@tilecast/studio/testing";
import { formsApi } from "./api";
import { FormsPluginPage } from "./FormsPluginPage";
import { ApiError } from "@tilecast/studio";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Forms plugin", () => {
  it("lists accessible forms and links to canonical plugin routes", async () => {
    vi.spyOn(formsApi, "listForms").mockResolvedValue([
      {
        id: "form-1",
        name: "Staff announcements",
        description: "Collect announcements for review.",
        publishedRevisionNumber: 2,
        grantedCapabilities: ["manage"],
        submissionCounts: {
          draft: 0,
          submitted: 0,
          changesRequested: 0,
          total: 0,
        },
      },
    ]);

    renderPluginRoute(<FormsPluginPage />, {
      path: "/plugins/forms",
      patterns: ["/plugins/forms"],
      role: "owner",
    });

    expect(
      await screen.findByRole("link", { name: "Staff announcements" }),
    ).toHaveAttribute("href", "/plugins/forms/form-1");
    expect(screen.getByText("Published")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /New form/ })).toHaveAttribute(
      "href",
      "/plugins/forms/new",
    );
  });

  it("keeps the delete dialog open with the reason a form cannot be deleted", async () => {
    vi.spyOn(formsApi, "listForms").mockResolvedValue([
      {
        id: "form-1",
        name: "Staff announcements",
        description: "",
        grantedCapabilities: ["manage"],
        submissionCounts: {
          draft: 0,
          submitted: 0,
          changesRequested: 0,
          total: 0,
        },
      },
    ]);
    const deleteForm = vi
      .spyOn(formsApi, "deleteForm")
      .mockRejectedValue(
        new ApiError("Used by Lobby news.", 409, "resource_in_use"),
      );
    const user = userEvent.setup();
    renderPluginRoute(<FormsPluginPage />, {
      path: "/plugins/forms",
      patterns: ["/plugins/forms"],
      role: "owner",
    });

    await user.click(
      await screen.findByRole("button", {
        name: "Actions for Staff announcements",
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete form" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Delete form" }),
    );
    expect(await screen.findByText("Used by Lobby news.")).toBeInTheDocument();
    expect(deleteForm).toHaveBeenCalledWith("form-1", expect.any(String));
  });

  it("offers creation only to roles the server accepts", async () => {
    vi.spyOn(formsApi, "listForms").mockResolvedValue([]);
    renderPluginRoute(<FormsPluginPage />, {
      path: "/plugins/forms",
      patterns: ["/plugins/forms"],
      role: "contributor",
    });
    expect(await screen.findByText("No forms yet")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /New form/ })).toBeNull();
  });

  it("renders only the load error when the initial forms query fails", async () => {
    vi.spyOn(formsApi, "listForms").mockRejectedValue(new Error("offline"));

    renderPluginRoute(<FormsPluginPage />, {
      path: "/plugins/forms",
      patterns: ["/plugins/forms"],
      role: "owner",
    });

    expect(await screen.findByText("Could not load forms")).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByText("No forms yet")).not.toBeInTheDocument();
  });

  it("presents library load failures through the localized API error path", async () => {
    await i18n.changeLanguage("ru");
    vi.spyOn(formsApi, "listForms").mockRejectedValue(
      new ApiError("Server-provided forms failure.", 429, "rate_limited"),
    );

    renderPluginRoute(<FormsPluginPage />, {
      path: "/plugins/forms",
      patterns: ["/plugins/forms"],
      role: "owner",
    });

    expect(
      await screen.findByText(
        "Слишком много попыток. Подождите немного и повторите попытку.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Server-provided forms failure.")).toBe(null);
  });
});
