import { describe, expect, it } from "vitest";
import { confirmedSftpKey } from "./backupHostKey";

const saved = {
  endpoint: "nas.example.org:22",
  existingEndpoint: "nas.example.org:22",
  existingHostKey: "old-key",
  confirmed: false,
};
const scanned = {
  authorizedKey: "new-key",
  fingerprint: "SHA256:new",
  type: "ssh-ed25519",
};

describe("SFTP host key selection", () => {
  it("reuses a saved key only for the original host and port", () => {
    expect(confirmedSftpKey(saved)).toBe("old-key");
    expect(
      confirmedSftpKey({ ...saved, endpoint: "other.example.org:22" }),
    ).toBeUndefined();
    expect(
      confirmedSftpKey({ ...saved, endpoint: "nas.example.org:2222" }),
    ).toBeUndefined();
  });

  it("never accepts an unconfirmed replacement even if a saved key exists", () => {
    const replacement = {
      ...saved,
      scannedEndpoint: saved.endpoint,
      scannedKey: scanned,
    };
    expect(confirmedSftpKey(replacement)).toBeUndefined();
    expect(confirmedSftpKey({ ...replacement, confirmed: true })).toBe(
      "new-key",
    );
    expect(
      confirmedSftpKey({
        ...replacement,
        confirmed: true,
        endpoint: "nas.example.org:2222",
      }),
    ).toBeUndefined();
  });
});
