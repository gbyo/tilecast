// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FieldError } from "./field";

afterEach(cleanup);

describe("FieldError", () => {
  it("renders distinct validation messages with stable list items", () => {
    const { rerender } = render(
      <FieldError
        errors={[
          { message: "Required" },
          undefined,
          { message: "Too short" },
          { message: "Required" },
        ]}
      />,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    const required = screen.getByText("Required");
    rerender(
      <FieldError
        errors={[{ message: "Too short" }, { message: "Required" }]}
      />,
    );
    expect(screen.getByText("Required")).toBe(required);
  });

  it("omits empty messages and preserves a single message", () => {
    const { rerender } = render(<FieldError errors={[undefined, {}]} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    rerender(<FieldError errors={[undefined, { message: "Required" }]} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Required");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
});
