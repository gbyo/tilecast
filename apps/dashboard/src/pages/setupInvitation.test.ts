import { describe, expect, it } from "vitest";
import { setupInvites } from "./setupInvitation";

describe("guided setup invitation", () => {
  it("follows an active setup to any browser and address", () => {
    expect(
      setupInvites({
        state: "active",
        managed: false,
        createdInThisBrowser: false,
      }),
    ).toBe(true);
  });
  it("does not invite older, adopted or restored Container installations", () => {
    expect(
      setupInvites({
        state: "pending",
        managed: false,
        createdInThisBrowser: false,
      }),
    ).toBe(false);
  });
  it("invites a Managed Owner and the Owner who just created the installation", () => {
    expect(
      setupInvites({
        state: "pending",
        managed: true,
        createdInThisBrowser: false,
      }),
    ).toBe(true);
    expect(
      setupInvites({
        state: "pending",
        managed: false,
        createdInThisBrowser: true,
      }),
    ).toBe(true);
  });
  it("never invites after completion or dismissal", () => {
    for (const state of ["completed", "dismissed"] as const)
      expect(
        setupInvites({ state, managed: true, createdInThisBrowser: true }),
      ).toBe(false);
  });
});
