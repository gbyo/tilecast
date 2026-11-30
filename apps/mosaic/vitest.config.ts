import { generateKeyPairSync } from "node:crypto";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// A throwaway Access signing key for the maintainer tests. The Worker honors
// ACCESS_JWKS only in the development environment.
const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const publicJwk = {
  ...publicKey.export({ format: "jwk" }),
  kid: "test",
  alg: "RS256",
  use: "sig",
};
const privateJwk = {
  ...privateKey.export({ format: "jwk" }),
  kid: "test",
  alg: "RS256",
};

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            MIN_CONTRIBUTORS: "3",
            ACCESS_TEAM_DOMAIN: "tilecast.cloudflareaccess.com",
            ACCESS_AUD: "mosaic-test-audience",
            ACCESS_JWKS: JSON.stringify({ keys: [publicJwk] }),
            TEST_ACCESS_PRIVATE_JWK: JSON.stringify(privateJwk),
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"], testTimeout: 300_000 },
  };
});
