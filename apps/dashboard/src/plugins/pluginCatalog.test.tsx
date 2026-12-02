// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { PropsWithChildren } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { contentKeys } from "../data/content";
import {
  packagesQueryKey,
  pluginStoreQueryKey,
  usePackageLifecycle,
} from "./pluginCatalog";

const packageId = "acme.kiosk";
const jobs = ["package-jobs", packageId];
const otherJobs = ["package-jobs", "acme.other"];
const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

function renderLifecycle() {
  const client = new QueryClient();
  for (const key of [
    packagesQueryKey,
    pluginStoreQueryKey,
    contentKeys.definitions,
    jobs,
    otherJobs,
  ]) {
    client.setQueryData(key, []);
  }
  const hook = renderHook(() => usePackageLifecycle("csrf"), {
    wrapper: ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { client, ...hook };
}

describe("package lifecycle cache", () => {
  it.each(["update", "rollback"] as const)(
    "invalidates the affected package jobs and content definitions after %s",
    async (operation) => {
      server.use(
        http.post(`*/api/v1/packages/${packageId}/${operation}`, () =>
          HttpResponse.json({ data: {} }),
        ),
      );
      const { client, result, unmount } = renderLifecycle();
      try {
        await act(async () => {
          if (operation === "update") {
            await result.current.applyUpdate.mutateAsync({
              packageId,
              digest: "sha256:approved",
            });
          } else {
            await result.current.rollback.mutateAsync(packageId);
          }
        });
        for (const key of [
          packagesQueryKey,
          pluginStoreQueryKey,
          contentKeys.definitions,
          jobs,
        ]) {
          expect(client.getQueryState(key)?.isInvalidated).toBe(true);
        }
        expect(client.getQueryState(otherJobs)?.isInvalidated).toBe(false);
      } finally {
        unmount();
        client.clear();
      }
    },
  );
});
