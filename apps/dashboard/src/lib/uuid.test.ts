import { afterEach, describe, expect, it, vi } from "vitest";
import { newUuid } from "./uuid";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("newUuid", () => {
  it("uses native randomUUID when available", () => {
    const randomUUID = vi.fn(() => "11111111-2222-4333-8444-555555555555");
    vi.stubGlobal("crypto", {
      randomUUID,
      getRandomValues: vi.fn(),
    });

    expect(newUuid()).toBe("11111111-2222-4333-8444-555555555555");
    expect(randomUUID).toHaveBeenCalledOnce();
  });

  it("builds a v4 UUID using getRandomValues without randomUUID", () => {
    const getRandomValues = vi.fn((bytes: Uint8Array) => {
      for (let index = 0; index < bytes.length; index++) {
        bytes[index] = index * 0x11;
      }
      return bytes;
    });
    vi.stubGlobal("crypto", { getRandomValues });

    expect(newUuid()).toBe("00112233-4455-4677-8899-aabbccddeeff");
    expect(getRandomValues).toHaveBeenCalledOnce();
  });
});
