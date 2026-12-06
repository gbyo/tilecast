import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";
import fixture from "../../../packages/player-contracts/fixtures/phone-setup-envelope.json";

// The Studio and Rust tests decrypt this same HPKE vector. The relay has
// neither keys nor a crypto dependency and must carry the envelope unchanged.
it("carries the shared HPKE envelope from Studio to a waiting Player", async () => {
  const id = fixture.player.setupCode;
  const headers = { Authorization: `Rendezvous ${id}` };
  const url = "https://relay.test/v2/rendezvous";
  const response = await exports.default.fetch(url, {
    headers: { ...headers, Upgrade: "websocket" },
  });
  expect(response.status).toBe(101);
  const socket = response.webSocket!;
  const received = new Promise<string>((resolve) =>
    socket.addEventListener("message", (event) => resolve(String(event.data))),
  );
  socket.accept();
  const delivered = await exports.default.fetch(url, {
    method: "PUT",
    headers,
    body: JSON.stringify(fixture.envelope),
  });
  expect(delivered.status).toBe(202);
  expect(JSON.parse(await received)).toEqual(fixture.envelope);
  expect(
    (
      await exports.default.fetch(url, {
        method: "PUT",
        headers,
        body: JSON.stringify(fixture.envelope),
      })
    ).status,
  ).toBe(410);
});
