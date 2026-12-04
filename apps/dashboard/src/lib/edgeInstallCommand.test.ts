import { describe, expect, it } from "vitest";
import { edgeInstallCommand } from "./edgeInstallCommand";

describe("Edge bootstrap commands", () => {
  it("uses authenticated HTTPS for installation and configured local routing", () => {
    expect(
      edgeInstallCommand("https://signage.example.org", { local: true }),
    ).toBe(
      "curl --disable --globoff --proto '=https' -fsS 'https://signage.example.org/install-edge.sh?network=local' | sudo bash",
    );
    expect(
      edgeInstallCommand("https://signage.example.org", { migrate: true }),
    ).toMatch(/install-edge\.sh' \| sudo bash -s -- --migrate$/);
  });

  it.each([
    "http://192.168.1.10:8080",
    "https://user:secret@signage.example.org",
    "https://signage.example.org/path",
    "https://signage.example.org/?network=local",
    "https://signage.example.org:0",
    "not a URL",
  ])("does not generate an executable command for %s", (origin) => {
    expect(edgeInstallCommand(origin)).toBeUndefined();
  });
});
