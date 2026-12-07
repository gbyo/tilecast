// @vitest-environment jsdom

import { afterEach, expect, it } from "vitest";
import {
  clearPendingOrganizationTimezone,
  pendingOrganizationTimezone,
  setPendingOrganizationTimezone,
} from "./onboardingHandoff";

afterEach(() => clearPendingOrganizationTimezone("America/New_York"));

it("keeps a pending timezone until the settings write succeeds", () => {
  setPendingOrganizationTimezone("America/New_York");
  expect(sessionStorage.getItem("tilecast.onboarding.timezone")).toBe(
    "America/New_York",
  );
  expect(pendingOrganizationTimezone()).toBe("America/New_York");
  expect(pendingOrganizationTimezone()).toBe("America/New_York");
  clearPendingOrganizationTimezone("America/New_York");
  expect(pendingOrganizationTimezone()).toBeUndefined();
  expect(sessionStorage.getItem("tilecast.onboarding.timezone")).toBeNull();
});
