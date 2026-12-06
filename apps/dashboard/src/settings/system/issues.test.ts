import { expect, it } from "vitest";
import type { ManagedIssue } from "../../api/domains/installation";
import { sortIssues } from "./issues";

it("sorts equal-severity issues chronologically, including fractional timestamps", () => {
  const whole: ManagedIssue = {
    key: "whole",
    title: "Whole",
    severity: "warning",
    since: "2026-12-01T12:00:00Z",
  };
  const fractional: ManagedIssue = {
    ...whole,
    key: "fractional",
    since: "2026-12-01T12:00:00.5Z",
  };
  const critical: ManagedIssue = {
    ...whole,
    key: "critical",
    severity: "critical",
    since: "2026-12-01T13:00:00Z",
  };
  expect(sortIssues([fractional, whole, critical])).toEqual([
    critical,
    whole,
    fractional,
  ]);
});
