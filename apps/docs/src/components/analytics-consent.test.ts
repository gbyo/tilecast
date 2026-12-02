import assert from "node:assert/strict";
import { test } from "node:test";
import {
  analyticsAllowed,
  analyticsPreferenceKey,
  readAnalyticsPreference,
} from "./analytics-consent.ts";

test("analytics requires explicit consent and never runs on Setup Advisor", () => {
  for (const preference of [null, "denied", "", "other"]) {
    assert.equal(analyticsAllowed("/getting-started/", preference), false);
  }
  assert.equal(analyticsAllowed("/getting-started/", "allowed"), true);
  assert.equal(analyticsAllowed("/setup", "allowed"), false);
  assert.equal(analyticsAllowed("/setup/", "allowed"), false);
});

test("unavailable browser storage does not grant consent", () => {
  assert.equal(
    readAnalyticsPreference({
      getItem() {
        throw new Error("blocked");
      },
    }),
    null,
  );
  assert.equal(
    readAnalyticsPreference({
      getItem(key) {
        assert.equal(key, analyticsPreferenceKey);
        return "allowed";
      },
    }),
    "allowed",
  );
});
