// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { Aes256Gcm, CipherSuite, HkdfSha256 } from "@hpke/core";
import { XWing } from "@hpke/hybridkem-x-wing";
import fixture from "../../../../packages/player-contracts/fixtures/phone-setup-envelope.json";
import {
  parsePhoneSetupFragment,
  parsePhoneSetupQr,
  sealPhoneSetup,
  PHONE_SETUP_RELAY,
  sendPhoneSetup,
} from "./phoneSetup";
const { player, payload, envelope } = fixture;
const fragment = `#v=2&r=${player.setupCode}&k=${player.publicKey}`;
const suite = new CipherSuite({
  kem: new XWing(),
  kdf: new HkdfSha256(),
  aead: new Aes256Gcm(),
});
const decode = (data: string) => Buffer.from(data, "base64url");
const t = new TextEncoder();
async function open(
  wire: { enc: string; ct: string },
  code: string,
): Promise<unknown> {
  const recipientKey = await suite.kem.deserializePrivateKey(
    decode(player.privateKey),
  );
  return JSON.parse(
    new TextDecoder().decode(
      await suite.open(
        {
          recipientKey,
          enc: decode(wire.enc),
          info: t.encode("tilecast-setup-v2"),
        },
        decode(wire.ct),
        t.encode(code),
      ),
    ),
  );
}
describe("phone setup", () => {
  it("accepts the shared QR and only the fixed relay origin", () => {
    expect(parsePhoneSetupQr(`${PHONE_SETUP_RELAY}/${fragment}`)).toEqual({
      code: player.setupCode,
      key: player.publicKey,
    });
    expect(
      parsePhoneSetupQr(`https://attacker.invalid/${fragment}`),
    ).toBeNull();
    expect(parsePhoneSetupFragment(fragment.replace("v=2", "v=1"))).toBeNull();
    expect(
      parsePhoneSetupFragment(`${fragment}&r=${player.setupCode}`),
    ).toBeNull();
    expect(parsePhoneSetupFragment(`${fragment}A`)).toBeNull();
  });
  it("opens the cross-language vector and binds the setup code", async () => {
    expect(await open(envelope, player.setupCode)).toEqual(payload);
    await expect(open(envelope, "A".repeat(22))).rejects.toThrow();
  });
  it("sends only to the fixed relay, with the code in the header and no cookies", async () => {
    const setup = parsePhoneSetupFragment(fragment)!;
    vi.stubGlobal("window", {
      isSecureContext: true,
      location: { origin: payload.serverUrl },
      crypto: globalThis.crypto,
    });
    const fetchMock = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      expect(
        await sendPhoneSetup(
          setup,
          payload.installationId,
          new AbortController().signal,
        ),
      ).toBe("accepted");
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe(`${PHONE_SETUP_RELAY}/v2/rendezvous`);
      expect(init).toMatchObject({
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers: { Authorization: `Rendezvous ${setup.code}` },
      });
      if (typeof init.body !== "string") throw new Error("Expected JSON body");
      expect(
        await open(
          JSON.parse(init.body) as { enc: string; ct: string },
          setup.code,
        ),
      ).toEqual(payload);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("seals Studio's real payload for the Player key", async () => {
    const sealed = await sealPhoneSetup(
      parsePhoneSetupFragment(fragment)!,
      payload,
    );
    expect(sealed.v).toEqual(2);
    expect(await open(sealed, player.setupCode)).toEqual(payload);
    const tampered = decode(sealed.ct);
    tampered[0] = tampered[0]! ^ 1;
    await expect(
      open({ ...sealed, ct: tampered.toString("base64url") }, player.setupCode),
    ).rejects.toThrow();
  });
});
