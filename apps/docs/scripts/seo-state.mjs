// A public manifest of canonical page fingerprints makes scheduled deploys
// idempotent and preserves lastmod when a page has not meaningfully changed.
import assert from "node:assert/strict";
import { site } from "../src/seo.mjs";

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
export function validDate(value) {
  return (
    typeof value === "string" &&
    datePattern.test(value) &&
    !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

export function validateState(value) {
  assert.equal(value?.version, 1, "Unsupported SEO manifest version");
  assert.ok(
    value.pages &&
      typeof value.pages === "object" &&
      !Array.isArray(value.pages),
    "Invalid SEO manifest pages",
  );
  for (const [route, page] of Object.entries(value.pages)) {
    const url = new URL(route, site);
    assert.ok(
      route.startsWith("/") &&
        url.origin === site &&
        url.pathname === route &&
        !url.search &&
        !url.hash &&
        route.endsWith("/"),
      `Invalid manifest route: ${route}`,
    );
    assert.match(page.fingerprint, /^[a-f0-9]{64}$/);
    assert.ok(
      page.lastmod === undefined || validDate(page.lastmod),
      `Invalid lastmod for ${route}`,
    );
  }
  return value;
}

export function buildState(pages, previous, sourceDates, today) {
  assert.ok(validDate(today));
  const state = { version: 1, pages: {} };
  const changed = [];
  for (const page of pages) {
    const old = previous?.pages[page.route];
    const same = old?.fingerprint === page.fingerprint;
    const lastmod = same
      ? old.lastmod
      : previous
        ? today
        : sourceDates.get(page.route);
    state.pages[page.route] = {
      fingerprint: page.fingerprint,
      ...(validDate(lastmod) && lastmod <= today ? { lastmod } : {}),
    };
    if (!same) changed.push(site + page.route);
  }
  for (const route of Object.keys(previous?.pages ?? {}))
    if (!Object.hasOwn(state.pages, route)) changed.push(site + route);
  return { state, changed };
}
