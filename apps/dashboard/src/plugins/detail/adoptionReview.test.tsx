// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import type { PackageAdoptionPlan } from "../../api/types";
import { PackageAdoptionReview } from "./PackageAdoptionReview";

afterEach(cleanup);

const plan = (blocked: string[] = []): PackageAdoptionPlan => ({
  feed: "repositories",
  feedTitle: "Repositories",
  dataSource: { id: "11111111-1111-4111-8111-111111111111", name: "Repos" },
  widget: { id: "22222222-2222-4222-8222-222222222222", name: "Repo board" },
  playlist: { id: "33333333-3333-4333-8333-333333333333", name: "Repo loop" },
  uses: 2,
  blocked,
});

function Harness({
  adoption,
  onChange,
}: {
  adoption: PackageAdoptionPlan;
  onChange: (confirmed: boolean) => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  return (
    <PackageAdoptionReview
      plan={adoption}
      confirmed={confirmed}
      onConfirmedChange={(next) => {
        setConfirmed(next);
        onChange(next);
      }}
    />
  );
}

describe("adoption review", () => {
  it("names what moves and asks the operator to confirm", () => {
    const onChange = vi.fn();
    render(<Harness adoption={plan()} onChange={onChange} />);
    expect(screen.getByText("Repo loop")).toBeInTheDocument();
    expect(screen.getByText("Playlist · used in 2 places")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Data Source · becomes the feed “Repositories” and keeps its ID",
      ),
    ).toBeInTheDocument();
    const confirm = screen.getByRole("checkbox", {
      name: "Move the data to “Repositories”",
    });
    fireEvent.click(confirm);
    expect(onChange).toHaveBeenLastCalledWith(true);
  });

  it("names the screens that block the move and offers no confirmation", () => {
    render(<Harness adoption={plan(["Lobby", "Gym"])} onChange={() => {}} />);
    expect(screen.getByText("Update these Players first")).toBeInTheDocument();
    expect(
      screen.getByText(/^Lobby, Gym cannot remove the data when it expires/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
});
