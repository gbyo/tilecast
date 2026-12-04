import { expect, it } from "vitest";
import fixture from "./fixtures/go-ml-dsa-65.json";
import { readHeaders, verify } from "../src/signature";

it("verifies Go ML-DSA-65 in the production-compatible Workers runtime", async () => {
  const headers = new Headers(fixture.headers);
  const auth = readHeaders(headers, fixture.timestamp);
  expect(auth.ok).toBe(true);
  if (!auth.ok) throw new Error(auth.code);
  const body = Uint8Array.from(new TextEncoder().encode(fixture.body));
  expect(await verify(auth.value, "POST", "/v1/delete", body)).toBe(true);
  expect(await verify(auth.value, "POST", "/v1/reports", body)).toBe(false);
  expect(
    await verify(
      { ...auth.value, installationId: "AAAAAAAAAAAAAAAAAAAAAB" },
      "POST",
      "/v1/delete",
      body,
    ),
  ).toBe(false);
  body[0] = 0;
  expect(await verify(auth.value, "POST", "/v1/delete", body)).toBe(false);
  headers.delete("Mosaic-Algorithm");
  expect(readHeaders(headers, fixture.timestamp).ok).toBe(false);
  headers.set("Mosaic-Algorithm", "ML-DSA-44");
  expect(readHeaders(headers, fixture.timestamp).ok).toBe(false);
  headers.set("Mosaic-Algorithm", "ML-DSA-65");
  headers.set("Mosaic-Key", fixture.headers["Mosaic-Key"].slice(0, -1) + "B");
  expect(readHeaders(headers, fixture.timestamp).ok).toBe(false);
});
