// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { UploadAttachment } from "./UploadAttachment";

afterEach(cleanup);

it("shows progress only during active transfer or processing", () => {
  const progress = { value: 50, label: "Upload progress" };
  const { rerender } = render(
    <UploadAttachment
      name="Poster"
      description="Waiting"
      state="idle"
      progress={progress}
    />,
  );
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  rerender(
    <UploadAttachment
      name="Poster"
      description="Uploading"
      state="uploading"
      progress={progress}
    />,
  );
  expect(
    screen.getByRole("progressbar", { name: "Upload progress" }),
  ).toBeInTheDocument();
  rerender(
    <UploadAttachment
      name="Poster"
      description="Failed"
      state="error"
      progress={progress}
    />,
  );
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  expect(screen.getByText("Failed")).toHaveAttribute("role", "status");
});
