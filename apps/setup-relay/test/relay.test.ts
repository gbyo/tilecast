import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { slotName } from "../src/protocol";
import fixture from "../../../packages/player-contracts/fixtures/phone-setup-envelope.json";
import { setupCode, normalizeSetupCode } from "../public/code.js";

const ORIGIN = "https://relay.test";

const envelope = {
  v: 2,
  enc: "A".repeat(1494),
  ct: "A".repeat(40),
};

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function put(id: string | null, body: string, ip = "198.51.100.1") {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "CF-Connecting-IP": ip,
  };
  if (id !== null) headers.Authorization = `Rendezvous ${id}`;
  return exports.default.fetch(`${ORIGIN}/v2/rendezvous`, {
    method: "PUT",
    headers,
    body,
  });
}

interface PlayerSocket {
  socket: WebSocket;
  messages: string[];
  closed: Promise<{ code: number; reason: string }>;
}

function upgrade(id: string, owner?: string) {
  const headers: Record<string, string> = {
    Upgrade: "websocket",
    Authorization: `Rendezvous ${id}`,
  };
  if (owner !== undefined) headers["Tilecast-Setup-Owner"] = owner;
  return exports.default.fetch(`${ORIGIN}/v2/rendezvous`, { headers });
}

async function connect(id: string, owner?: string): Promise<PlayerSocket> {
  const response = await upgrade(id, owner);
  expect(response.status).toBe(101);
  const socket = response.webSocket;
  if (socket === null) throw new Error("no WebSocket in response");
  const messages: string[] = [];
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    socket.addEventListener("close", (event) =>
      resolve({ code: event.code, reason: event.reason }),
    );
  });
  socket.addEventListener("message", (event) => {
    messages.push(String(event.data));
  });
  socket.accept();
  return { socket, messages, closed };
}

async function stub(id: string) {
  return env.RENDEZVOUS.get(env.RENDEZVOUS.idFromName(await slotName(id)));
}

describe("routing", () => {
  it("reports health", async () => {
    const response = await exports.default.fetch(`${ORIGIN}/healthz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { status: "ok" } });
  });

  it("returns a JSON error for an unknown path", async () => {
    const response = await exports.default.fetch(`${ORIGIN}/v1/other`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: { code: "not_found" },
    });
  });

  it("answers the CORS preflight", async () => {
    const response = await exports.default.fetch(`${ORIGIN}/v2/rendezvous`, {
      method: "OPTIONS",
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("Access-Control-Allow-Headers")).toContain(
      "Authorization",
    );
  });

  it("refuses other methods", async () => {
    const response = await exports.default.fetch(`${ORIGIN}/v2/rendezvous`, {
      method: "DELETE",
    });
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("GET, PUT, POST, OPTIONS");
  });

  it("requires a WebSocket upgrade for the Player", async () => {
    const response = await exports.default.fetch(`${ORIGIN}/v2/rendezvous`, {
      headers: { Authorization: `Rendezvous ${newId()}` },
    });
    expect(response.status).toBe(426);
  });
});

describe("delivery validation", () => {
  it("requires the setup code in the Authorization header", async () => {
    const response = await put(null, JSON.stringify(envelope));
    expect(response.status).toBe(401);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("rejects a malformed setup code", async () => {
    const response = await put("short", JSON.stringify(envelope));
    expect(response.status).toBe(401);
  });

  it.each([
    ["not JSON", "{"],
    ["an array", "[]"],
    ["an unknown field", JSON.stringify({ ...envelope, extra: 1 })],
    ["a missing field", JSON.stringify({ ...envelope, ct: undefined })],
    ["another version", JSON.stringify({ ...envelope, v: 1 })],
    [
      "a short encapsulation",
      JSON.stringify({ ...envelope, enc: "A".repeat(44) }),
    ],
    [
      "an invalid encapsulation",
      JSON.stringify({ ...envelope, enc: "B".repeat(1494) }),
    ],
    ["padding", JSON.stringify({ ...envelope, ct: `${"C".repeat(38)}==` })],
  ])("rejects %s", async (_, body) => {
    const response = await put(newId(), body);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "invalid_envelope" },
    });
  });

  it("rejects an envelope larger than the limit", async () => {
    const response = await put(newId(), "x".repeat(4097));
    expect(response.status).toBe(413);
  });
});

describe("rendezvous", () => {
  it("holds an envelope until the Player connects", async () => {
    const id = newId();
    const stored = await put(id, JSON.stringify(envelope));
    expect(stored.status).toBe(202);
    expect(await stored.json()).toEqual({ data: { delivered: false } });

    const player = await connect(id);
    expect(await player.closed).toEqual({ code: 1000, reason: "Delivered." });
    expect(player.messages.map((message) => JSON.parse(message))).toEqual([
      envelope,
    ]);
  });

  it("sends an envelope to a Player that is already waiting", async () => {
    const id = newId();
    const player = await connect(id);

    const response = await put(id, JSON.stringify(envelope));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ data: { delivered: true } });
    expect((await player.closed).code).toBe(1000);
    expect(player.messages).toEqual([JSON.stringify(envelope)]);
  });

  it("refuses a second envelope while one is waiting", async () => {
    const id = newId();
    expect((await put(id, JSON.stringify(envelope))).status).toBe(202);
    const second = await put(id, JSON.stringify(envelope));
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({
      error: { code: "rendezvous_occupied" },
    });
  });

  it("closes the slot after delivery", async () => {
    const id = newId();
    await put(id, JSON.stringify(envelope));
    await (
      await connect(id)
    ).closed;

    const again = await put(id, JSON.stringify(envelope));
    expect(again.status).toBe(410);
    const reconnect = await exports.default.fetch(`${ORIGIN}/v2/rendezvous`, {
      headers: { Upgrade: "websocket", Authorization: `Rendezvous ${id}` },
    });
    expect(reconnect.status).toBe(410);
    expect(await reconnect.json()).toMatchObject({
      error: { code: "rendezvous_closed" },
    });
  });

  it("holds the envelope when the Player does not acknowledge it", async () => {
    const id = newId();
    // A socket that is never accepted reads nothing and answers no close
    // frame, like a Player whose network dropped without closing.
    const silent = await exports.default.fetch(`${ORIGIN}/v2/rendezvous`, {
      headers: { Upgrade: "websocket", Authorization: `Rendezvous ${id}` },
    });
    expect(silent.status).toBe(101);

    const response = await put(id, JSON.stringify(envelope));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ data: { delivered: false } });

    const second = await put(id, JSON.stringify(envelope));
    expect(second.status).toBe(409);

    const player = await connect(id);
    expect((await player.closed).code).toBe(1000);
    expect(player.messages).toEqual([JSON.stringify(envelope)]);
  }, 15_000);

  it("replaces an older Player connection", async () => {
    const id = newId();
    const first = await connect(id);
    const second = await connect(id);
    expect((await first.closed).code).toBe(4409);

    await put(id, JSON.stringify(envelope));
    expect((await second.closed).code).toBe(1000);
    expect(second.messages).toHaveLength(1);
  });

  it("keeps the slot for the Player that owns it", async () => {
    const id = newId();
    const owner = newId();
    const player = await connect(id, owner);
    for (const other of [undefined, newId(), "short"]) {
      const refused = await upgrade(id, other);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        error: { code: "rendezvous_owned" },
      });
    }

    const response = await put(id, JSON.stringify(envelope), "198.51.100.13");
    expect(await response.json()).toEqual({ data: { delivered: true } });
    expect((await player.closed).code).toBe(1000);
    expect(player.messages).toEqual([JSON.stringify(envelope)]);
  });

  it("lets the owner connect again", async () => {
    const id = newId();
    const owner = newId();
    const first = await connect(id, owner);
    const second = await connect(id, owner);
    expect((await first.closed).code).toBe(4409);
    await put(id, JSON.stringify(envelope), "198.51.100.13");
    expect((await second.closed).code).toBe(1000);
  });

  it("gives a slot without an owner to the first Player with a token", async () => {
    const id = newId();
    const early = await connect(id);
    await connect(id, newId());
    expect((await early.closed).code).toBe(4409);
    expect((await upgrade(id)).status).toBe(409);
  });

  it("closes a Player that sends a data message", async () => {
    const player = await connect(newId());
    player.socket.send("ping");
    expect((await player.closed).code).toBe(1003);
  });

  it("closes the Player socket and forgets the slot when it expires", async () => {
    const id = newId();
    const player = await connect(id);
    expect(await runDurableObjectAlarm(await stub(id))).toBe(true);
    expect(await player.closed).toEqual({ code: 4408, reason: "Expired." });
  });

  it("refuses a slot whose time has passed before the alarm runs", async () => {
    const id = newId();
    const slot = await stub(id);
    await put(id, JSON.stringify(envelope));
    await runInSlot(slot, (storage) =>
      storage.put("expiresAt", Date.now() - 1),
    );
    expect((await put(id, JSON.stringify(envelope))).status).toBe(410);
  });
});

describe("rate limiting", () => {
  it("limits deliveries from one address", async () => {
    const ip = "203.0.113.9";
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 25; attempt += 1) {
      statuses.push((await put(newId(), "{}", ip)).status);
    }
    expect(statuses).toContain(429);
  });
});

async function runInSlot(
  slot: DurableObjectStub,
  action: (storage: DurableObjectStorage) => Promise<void>,
) {
  await runInDurableObject(slot, (_, state) => action(state.storage));
}

describe("typeable setup codes", () => {
  const k = "A".repeat(1622);
  function post(auth: string, body?: string, owner?: string) {
    return exports.default.fetch(`${ORIGIN}/v2/rendezvous`, {
      method: "POST",
      headers: {
        Authorization: auth,
        "Content-Type": "application/json",
        ...(owner !== undefined && { "Tilecast-Setup-Owner": owner }),
      },
      body,
    });
  }

  it("derives the same commitment as Player Core", async () => {
    expect(
      await setupCode(fixture.player.setupCode, fixture.player.publicKey),
    ).toBe("VCPGYHV2");
  });

  it("accepts grouped, pasted and case-insensitive codes", () => {
    expect(normalizeSetupCode(" k7mf-2x9p ")).toBe("K7MF2X9P");
    expect(normalizeSetupCode("OIl2-3456")).toBe("01123456");
    expect(normalizeSetupCode("K7MF2X9")).toBeNull();
    expect(normalizeSetupCode("K7MF2X9U")).toBeNull();
  });

  it("registers only a separate public key and returns it to exactly one lookup", async () => {
    const r = newId();
    const code = await setupCode(r, k);
    const registered = await post(`Rendezvous ${r}`, JSON.stringify({ k }));
    expect(registered.status).toBe(201);
    expect(await registered.json()).toEqual({ data: { code } });
    expect((await post(`Rendezvous ${r}`, JSON.stringify({ k }))).status).toBe(
      409,
    );
    const responses = await Promise.all([
      post(`SetupCode ${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`),
      post(`SetupCode ${code}`),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 404,
    ]);
    expect(
      await responses.find((response) => response.status === 200)!.json(),
    ).toEqual({ data: { r, k } });
    expect((await post(`Rendezvous ${r}`, JSON.stringify({ k }))).status).toBe(
      409,
    );
    expect((await post(`SetupCode ${code}`)).status).toBe(404);
  });

  it("revokes a rotated code without opening its slot again", async () => {
    const r = newId();
    const code = await setupCode(r, k);
    expect((await post(`Rendezvous ${r}`, JSON.stringify({ k }))).status).toBe(
      201,
    );
    expect(
      (await post(`Rendezvous ${r}`, JSON.stringify({ k, revoke: true })))
        .status,
    ).toBe(204);
    expect((await post(`SetupCode ${code}`)).status).toBe(404);
    expect((await post(`Rendezvous ${r}`, JSON.stringify({ k }))).status).toBe(
      409,
    );
    expect(
      (await put(r, JSON.stringify(envelope), "198.51.100.11")).status,
    ).toBe(410);
  });

  it("lets only the owner revoke an owned slot", async () => {
    const r = newId();
    const owner = newId();
    const code = await setupCode(r, k);
    await post(`Rendezvous ${r}`, JSON.stringify({ k }), owner);
    const player = await connect(r, owner);
    const revoke = (as?: string) =>
      post(`Rendezvous ${r}`, JSON.stringify({ k, revoke: true }), as);
    expect((await revoke()).status).toBe(409);
    expect((await revoke(newId())).status).toBe(409);
    expect((await post(`SetupCode ${code}`)).status).toBe(200);
    expect((await revoke(owner)).status).toBe(204);
    expect(await player.closed).toEqual({ code: 4408, reason: "Revoked." });
  });

  it("refuses delivery from a page that resolved a code before rotation", async () => {
    const r = newId();
    const code = await setupCode(r, k);
    expect((await post(`Rendezvous ${r}`, JSON.stringify({ k }))).status).toBe(
      201,
    );
    const lookup = await post(`SetupCode ${code}`);
    expect(lookup.status).toBe(200);
    expect(await lookup.json()).toEqual({ data: { r, k } });
    const player = await connect(r);
    const replacementId = newId();
    const replacement = await connect(replacementId);
    const revoke = () =>
      post(`Rendezvous ${r}`, JSON.stringify({ k, revoke: true }));
    expect((await revoke()).status).toBe(204);
    expect(await player.closed).toEqual({ code: 4408, reason: "Revoked." });
    const stale = await put(r, JSON.stringify(envelope), "198.51.100.12");
    expect(stale.status).toBe(410);
    expect(await stale.json()).toMatchObject({
      error: { code: "rendezvous_closed" },
    });
    expect(player.messages).toEqual([]);
    expect((await revoke()).status).toBe(204);
    expect(
      (
        await exports.default.fetch(`${ORIGIN}/v2/rendezvous`, {
          headers: { Upgrade: "websocket", Authorization: `Rendezvous ${r}` },
        })
      ).status,
    ).toBe(410);
    expect(
      (await put(replacementId, JSON.stringify(envelope), "198.51.100.12"))
        .status,
    ).toBe(202);
    expect((await replacement.closed).code).toBe(1000);
    expect(replacement.messages).toEqual([JSON.stringify(envelope)]);
  });

  it("discards a queued envelope and preserves the slot expiry on revoke", async () => {
    const r = newId();
    const code = await setupCode(r, k);
    expect((await post(`Rendezvous ${r}`, JSON.stringify({ k }))).status).toBe(
      201,
    );
    expect((await post(`SetupCode ${code}`)).status).toBe(200);
    expect(
      (await put(r, JSON.stringify(envelope), "198.51.100.13")).status,
    ).toBe(202);
    const slot = await stub(r);
    let expiresAt: number | undefined;
    await runInSlot(slot, async (storage) => {
      expiresAt = await storage.get<number>("expiresAt");
      expect(await storage.get("envelope")).toBeDefined();
    });
    expect(
      (await post(`Rendezvous ${r}`, JSON.stringify({ k, revoke: true })))
        .status,
    ).toBe(204);
    await runInSlot(slot, async (storage) => {
      expect(await storage.get("envelope")).toBeUndefined();
      expect(await storage.get("expiresAt")).toBe(expiresAt);
    });
    expect(
      (await put(r, JSON.stringify(envelope), "198.51.100.13")).status,
    ).toBe(410);
    expect(await runDurableObjectAlarm(slot)).toBe(true);
  });

  it("rejects invalid keys and expires a registered code", async () => {
    const r = newId();
    expect(
      (await post(`Rendezvous ${r}`, JSON.stringify({ k: "too short" })))
        .status,
    ).toBe(400);
    const code = await setupCode(r, k);
    expect((await post(`Rendezvous ${r}`, JSON.stringify({ k }))).status).toBe(
      201,
    );
    const stub = env.SETUP_CODES.get(env.SETUP_CODES.idFromName(code));
    await runInDurableObject(stub, async (_, state) => {
      await state.storage.put("entry", {
        expiresAt: Date.now() - 1,
        bundle: { r, k },
      });
    });
    expect((await post(`SetupCode ${code}`)).status).toBe(404);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
  });
});
