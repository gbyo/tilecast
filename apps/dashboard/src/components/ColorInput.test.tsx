// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColorInput } from "./ColorInput";

afterEach(cleanup);

describe("shared hex color field", () => {
  it("preserves opacity when the native picker changes RGB", () => {
    const onChange = vi.fn();
    render(
      <ColorInput
        aria-label="Hex"
        pickerLabel="Picker"
        value="#12345680"
        allowAlpha
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByLabelText("Picker"), {
      target: { value: "#abcdef" },
    });
    expect(onChange).toHaveBeenCalledWith("#abcdef80");
  });
  it("does not persist partial hex values in a layout", () => {
    const onChange = vi.fn();
    render(
      <ColorInput
        aria-label="Hex"
        value="#12345680"
        validOnly
        allowAlpha
        onChange={onChange}
      />,
    );
    const field = screen.getByRole("textbox", { name: "Hex" });
    fireEvent.change(field, { target: { value: "#12" } });
    expect(field).toHaveValue("#12");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "#abcdef" } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "#abcdef8" } });
    fireEvent.blur(field);
    expect(field).toHaveValue("#12345680");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "#abcdef" } });
    fireEvent.change(field, { target: { value: "#abcdef80" } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(field);
    expect(onChange).toHaveBeenCalledExactlyOnceWith("#abcdef80");
  });
  it("commits an intentional RGB edit on Enter and does not commit again on blur", () => {
    const onChange = vi.fn();
    render(
      <ColorInput
        aria-label="Hex"
        value="#12345680"
        validOnly
        allowAlpha
        onChange={onChange}
      />,
    );
    const field = screen.getByRole("textbox", { name: "Hex" });
    field.focus();
    fireEvent.change(field, { target: { value: "#abcdef" } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onChange).toHaveBeenCalledExactlyOnceWith("#abcdef");
  });
  it("commits a native picker change immediately in valid-only mode", () => {
    const onChange = vi.fn();
    render(
      <ColorInput
        pickerLabel="Picker"
        value="#12345680"
        validOnly
        allowAlpha
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByLabelText("Picker"), {
      target: { value: "#abcdef" },
    });
    expect(onChange).toHaveBeenCalledExactlyOnceWith("#abcdef80");
  });
  it("lets optional colors inherit the theme", () => {
    const onChange = vi.fn();
    render(
      <ColorInput
        aria-label="Hex"
        clearLabel="Use theme"
        value="#123456"
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Use theme" }));
    expect(onChange).toHaveBeenCalledWith("");
  });
});
