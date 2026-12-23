import { describe, expect, it } from "vitest";
import { isLoopbackAddress } from "./screens";

describe("loopback Server addresses", () => {
  it("recognizes IPv4, IPv6, IPv4-mapped and localhost loopback", () => {
    for (const address of [
      "http://localhost:8080",
      "http://studio.localhost",
      "http://127.0.0.1:8080",
      "http://[::1]:8080",
      "http://[::ffff:127.0.0.1]:8080",
      "http://[::ffff:7f00:1]",
    ])
      expect(isLoopbackAddress(address), address).toBe(true);
  });

  it("keeps mapped and ordinary LAN addresses usable", () => {
    for (const address of [
      "http://[::ffff:192.168.1.20]:8080",
      "http://192.168.1.20:8080",
      "https://signage.example.org",
      "not a url",
    ])
      expect(isLoopbackAddress(address), address).toBe(false);
  });
});
