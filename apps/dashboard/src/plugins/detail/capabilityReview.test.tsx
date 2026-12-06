// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CapabilityReviewSection } from "./CapabilityReviewSection";
import type { PluginDetailViewModel } from "./detailView";

const view = (plugin: Record<string, unknown> | undefined) =>
  ({ plugin }) as unknown as PluginDetailViewModel;

afterEach(cleanup);

describe("CapabilityReviewSection", () => {
  it("lists each capability and the roles whose grants return", () => {
    render(
      <CapabilityReviewSection
        view={view({
          accessCapabilities: [
            {
              key: "plugin.queue.call",
              name: "call",
              title: "Call the next number",
              description: "Advance the queue from the counter.",
              requires: [],
            },
          ],
          capabilityHolders: [
            {
              roleKey: "custom.front_desk",
              roleName: "Front desk",
              capabilities: ["plugin.queue.call"],
            },
          ],
        })}
      />,
    );
    expect(screen.getByText("Role capabilities")).toBeInTheDocument();
    expect(screen.getByText("Call the next number")).toBeInTheDocument();
    expect(
      screen.getByText("Front desk: Call the next number"),
    ).toBeInTheDocument();
  });

  it("renders nothing for a plugin without capabilities", () => {
    const { container } = render(
      <CapabilityReviewSection view={view({ accessCapabilities: [] })} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
