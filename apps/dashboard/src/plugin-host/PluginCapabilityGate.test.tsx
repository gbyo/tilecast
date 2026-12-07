// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockAuthAs } from "../test/capabilities";
import { PluginCapabilityGate } from "./PluginCapabilityGate";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PluginCapabilityGate", () => {
  it("shows a staff page to a role that holds the plugin capability", () => {
    mockAuthAs("custom.clerk", ["plugins.use", "plugin.queue.call"]);
    render(
      <PluginCapabilityGate capability="plugin.queue.call">
        <p>Keypad</p>
      </PluginCapabilityGate>,
    );
    expect(screen.getByText("Keypad")).toBeInTheDocument();
  });

  it("explains the missing capability to anyone else", () => {
    mockAuthAs("editor");
    render(
      <PluginCapabilityGate capability="plugin.queue.call">
        <p>Keypad</p>
      </PluginCapabilityGate>,
    );
    expect(screen.queryByText("Keypad")).toBeNull();
    expect(screen.getByText("You can't open this page")).toBeInTheDocument();
  });
});
