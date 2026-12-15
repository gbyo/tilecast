import { DurableObject } from "cloudflare:workers";

const CODE_LIFETIME_MS = 30 * 60 * 1000;
type Bundle = { r: string; k: string };
type Entry = { expiresAt: number; bundle: Bundle | null };

// One short code, one lookup. A tombstone prevents reuse until expiration.
// A failed lookup does not write storage or schedule an alarm.
export class SetupCode extends DurableObject<Env> {
  async register(bundle: Bundle): Promise<boolean> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const entry = await this.ctx.storage.get<Entry>("entry");
      if (entry && entry.expiresAt > Date.now()) return false;
      const expiresAt = Date.now() + CODE_LIFETIME_MS;
      await this.ctx.storage.put("entry", { expiresAt, bundle });
      await this.ctx.storage.setAlarm(expiresAt);
      return true;
    });
  }

  async resolve(): Promise<Bundle | null> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const entry = await this.ctx.storage.get<Entry>("entry");
      if (!entry || entry.expiresAt <= Date.now() || !entry.bundle) return null;
      await this.ctx.storage.put("entry", {
        expiresAt: entry.expiresAt,
        bundle: null,
      });
      return entry.bundle;
    });
  }

  async revoke(bundle: Bundle): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      const entry = await this.ctx.storage.get<Entry>("entry");
      if (entry?.bundle?.r === bundle.r && entry.bundle.k === bundle.k) {
        await this.ctx.storage.put("entry", {
          expiresAt: entry.expiresAt,
          bundle: null,
        });
      }
    });
  }

  async alarm(): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      const entry = await this.ctx.storage.get<Entry>("entry");
      if (entry && entry.expiresAt > Date.now()) {
        await this.ctx.storage.setAlarm(entry.expiresAt);
        return;
      }
      await this.ctx.storage.deleteAll();
    });
  }
}
