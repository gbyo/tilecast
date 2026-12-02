import assert from "node:assert/strict";
import { test } from "node:test";
import {
  analyticsAllowed,
  analyticsPreferenceKey,
  analyticsPromptRequired,
  countryFromTrace,
  readAnalyticsPreference,
} from "./analytics-consent.ts";

test("analytics requires consent except for the US default and never runs on Setup Advisor", () => {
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

test("regional defaults never override a denial or privacy signal", () => {
  assert.equal(analyticsAllowed("/", null, "US"), true);
  for (const country of ["DE", "GB", "CH", "CA", "XX", null]) {
    assert.equal(analyticsAllowed("/", null, country), false);
    assert.equal(analyticsPromptRequired(null, country, false), true);
  }
  assert.equal(analyticsAllowed("/", "denied", "US"), false);
  assert.equal(analyticsAllowed("/", "allowed", "US", true), false);
  assert.equal(analyticsAllowed("/setup/", null, "US"), false);
  assert.equal(analyticsPromptRequired(null, "US", false), false);
  assert.equal(analyticsPromptRequired(null, null, true), false);
  assert.equal(analyticsPromptRequired("denied", null, false), false);
  assert.equal(analyticsPromptRequired("allowed", null, false), false);
});

test("country detection accepts a single well-formed country field", () => {
  assert.equal(countryFromTrace("h=tilecast.org\nloc=US\n"), "US");
  assert.equal(countryFromTrace("loc=GB\r\n"), "GB");
  for (const value of [
    "",
    "loc=usa",
    "loc=US\nloc=DE",
    "<html>loc=US</html>",
  ]) {
    assert.equal(countryFromTrace(value), null);
  }
});
