// Shared Vitest setup for the dashboard suite.
//
// Testing Library's async helpers default to a one-second timeout. That is generous for a single
// file but not when Vitest runs many jsdom environments in parallel on a small machine: CI runners
// have two cores, and under that contention a render that normally settles in tens of milliseconds
// can cross the deadline. The result was a suite that failed a different test on each run — the
// symptom of a timeout, not of a broken assertion.
//
// Raising the ceiling does not hide real failures. A test whose condition never becomes true still
// fails; it simply waits longer before saying so.
import { configure } from "@testing-library/dom";
import { initI18n } from "./i18n";

configure({ asyncUtilTimeout: 5000 });

if (typeof window !== "undefined") {
  let storageAvailable = false;
  try {
    storageAvailable = Boolean(window.localStorage);
  } catch {
    // JSDOM can disable storage when a test does not have an origin.
  }
  if (!storageAvailable) {
    const values = new Map<string, string>();
    const storage: Storage = {
      get length() {
        return values.size;
      },
      clear: () => values.clear(),
      getItem: (key) => values.get(String(key)) ?? null,
      key: (index) => [...values.keys()][index] ?? null,
      removeItem: (key) => values.delete(String(key)),
      setItem: (key, value) => values.set(String(key), String(value)),
    };
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: storage,
    });
  }
}

// jsdom 31.2 evaluates media queries against its fixed 1024px viewport, which
// is below Studio's off-canvas navigation boundary. Tests start from a
// viewport where no query matches; a test that needs a match stubs its own.
if (typeof window !== "undefined") {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  });
}

// jsdom has no IntersectionObserver. A default that never reports an entry
// keeps visibility-gated work (such as screen preview requests) idle; a test
// that needs entries stubs its own with vi.stubGlobal.
if (typeof window !== "undefined" && !window.IntersectionObserver) {
  class IdleIntersectionObserver {
    readonly root = null;
    readonly rootMargin = "";
    readonly scrollMargin = "";
    readonly thresholds = [0];
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  Object.defineProperty(window, "IntersectionObserver", {
    configurable: true,
    writable: true,
    value: IdleIntersectionObserver,
  });
}

// Components render English text through i18next, so tests keep asserting on
// the English copy they always have.
await initI18n("en");
