// Bindings that are secrets or test-only, so wrangler types does not see them.
interface Env {
  /** Development only: a JSON Web Key Set used instead of the Access team keys. */
  ACCESS_JWKS?: string;
  /** Optional read-only Analytics token for the quota panel. */
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  D1_DATABASE_ID?: string;
  WORKER_SCRIPT_NAME?: string;
  TEST_MIGRATIONS: D1Migration[];
}

declare namespace Cloudflare {
  interface Env {
    ACCESS_JWKS?: string;
    TEST_MIGRATIONS: D1Migration[];
    TEST_ACCESS_PRIVATE_JWK: string;
  }
}

declare module "*.css" {
  const content: string;
  export default content;
}
