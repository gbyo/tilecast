// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import type {
  GitHubInstallReview,
  InstalledPackage,
  PackageAdoptionPlan,
} from "../../api/types";
import { PackageReviewDialog } from "./PackageReviewDialog";

vi.mock("./ReviewBody", () => ({ ReviewBody: () => null }));

afterEach(cleanup);

const adoption: PackageAdoptionPlan = {
  feed: "repositories",
  feedTitle: "Repositories",
  dataSource: { id: "11111111-1111-4111-8111-111111111111", name: "Repos" },
  widget: { id: "22222222-2222-4222-8222-222222222222", name: "Repo board" },
  playlist: { id: "33333333-3333-4333-8333-333333333333", name: "Repo loop" },
  uses: 1,
  blocked: [],
};

const review = {
  packageId: "example.repository-status",
  version: "2.0.0",
  manifest: { name: "Repository Status" },
  compatible: true,
  contributions: [],
  digest: "sha256:" + "a".repeat(64),
} as unknown as GitHubInstallReview;

const installed = {
  packageId: "example.repository-status",
  version: "1.0.0",
} as unknown as InstalledPackage;

function Harness({ onConfirm }: { onConfirm: (adopt: boolean) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Reopen
      </button>
      <PackageReviewDialog
        open={open}
        onOpenChange={setOpen}
        review={review}
        installed={installed}
        adoption={adoption}
        canConfirm
        confirming={false}
        onConfirm={onConfirm}
      />
    </>
  );
}

describe("package update review", () => {
  it("asks for the adoption again after the review is cancelled", () => {
    const onConfirm = vi.fn();
    render(<Harness onConfirm={onConfirm} />);
    const update = () =>
      screen.getByRole("button", { name: "Update to 2.0.0" });
    expect(update()).toBeDisabled();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Move the data to “Repositories”" }),
    );
    expect(update()).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
    expect(update()).toBeDisabled();
    expect(
      screen.getByRole("checkbox", { name: "Move the data to “Repositories”" }),
    ).not.toBeChecked();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
