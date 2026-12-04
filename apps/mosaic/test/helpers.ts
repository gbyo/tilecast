import { exports } from "cloudflare:workers";

export const ORIGIN = "https://mosaic.test";
let counter = 0;

export function encode(bytes: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function randomId(): string {
  return encode(crypto.getRandomValues(new Uint8Array(16)));
}

export type Installation = {
  id: string;
  publicKey: string;
  privateKey: CryptoKey;
  algorithm?: "ML-DSA-65";
};

export async function newInstallation(
  algorithm?: "ML-DSA-65",
): Promise<Installation> {
  const pair = (await crypto.subtle.generateKey(algorithm ?? "Ed25519", true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = (await crypto.subtle.exportKey(
    algorithm ? "raw-public" : "raw",
    pair.publicKey,
  )) as ArrayBuffer;
  return {
    id: randomId(),
    publicKey: encode(raw),
    privateKey: pair.privateKey,
    algorithm,
  };
}

export async function signedHeaders(
  installation: Installation,
  path: string,
  body: Uint8Array,
  options: { timestamp?: number; signPath?: string; ip?: string } = {},
): Promise<Record<string, string>> {
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
  const hex = Array.from(digest, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const prefix = installation.algorithm
    ? `mosaic-v2\n${installation.id}`
    : "mosaic-v1";
  const message = new TextEncoder().encode(
    `${prefix}\nPOST\n${options.signPath ?? path}\n${timestamp}\n${hex}`,
  );
  const signature = await crypto.subtle.sign(
    installation.algorithm ?? "Ed25519",
    installation.privateKey,
    message,
  );
  counter += 1;
  return {
    "Content-Type": "application/json",
    "CF-Connecting-IP":
      options.ip ??
      `198.51.${Math.floor(counter / 250) % 250}.${counter % 250}`,
    "Mosaic-Installation": installation.id,
    "Mosaic-Key": installation.publicKey,
    "Mosaic-Timestamp": String(timestamp),
    "Mosaic-Signature": encode(signature),
    ...(installation.algorithm
      ? { "Mosaic-Algorithm": installation.algorithm }
      : {}),
  };
}

export async function send(
  installation: Installation,
  path: "/v1/reports" | "/v1/delete",
  body: unknown,
  options: {
    timestamp?: number;
    signPath?: string;
    ip?: string;
    tamper?: (text: string) => string;
  } = {},
): Promise<Response> {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const bytes = new TextEncoder().encode(text);
  const headers = await signedHeaders(installation, path, bytes, options);
  const sent = options.tamper ? options.tamper(text) : text;
  return exports.default.fetch(`${ORIGIN}${path}`, {
    method: "POST",
    headers,
    body: sent,
  });
}

export function dayIso(day: number): string {
  return new Date(day * 86_400_000).toISOString().replace(".000Z", "Z");
}

export function today(): number {
  return Math.floor(Date.now() / 86_400_000);
}

export type ReportOptions = {
  windowEndDay?: number;
  windowDays?: number;
  reportId?: string;
  categories?: string[];
  serverVersion?: string;
  os?: string;
  screens?: number;
  families?: Record<string, number>;
  playback?: {
    family: string;
    version: string;
    observed: number;
    healthy: number;
  }[];
  updates?: {
    family: string;
    target: string;
    succeeded: number;
    failed: number;
  }[];
  widgets?: Record<string, number>;
  extra?: Record<string, unknown>;
};

/** A valid report under the registry. */
export function report(
  installation: Installation,
  options: ReportOptions = {},
): Record<string, unknown> {
  const end = options.windowEndDay ?? today();
  const categories = options.categories ?? [
    "installation",
    "reliability",
    "features",
  ];
  const document: Record<string, unknown> = {
    schema: 1,
    policy: 1,
    installationId: installation.id,
    reportId: options.reportId ?? randomId(),
    window: {
      start: dayIso(end - (options.windowDays ?? 1)),
      end: dayIso(end),
    },
    categories,
    installation: {
      server: {
        version: options.serverVersion ?? "0.27.0",
        channel: "stable",
        os: options.os ?? "linux",
        architecture: "amd64",
        cpus: "3-4",
      },
      screens: {
        registered: options.screens ?? 4,
        active1d: options.screens ?? 4,
        active7d: 4,
        active30d: 4,
        size: "2-5",
        groups: 1,
      },
      players: {
        families: options.families ?? { edge: 3, android: 1 },
        versions: [{ family: "edge", version: "0.27.0", screens: 3 }],
      },
    },
  };
  if (categories.includes("reliability")) {
    document["reliability"] = {
      coverage: { screens: 4, partial: false },
      playback: (
        options.playback ?? [
          {
            family: "edge",
            version: "0.27.0",
            observed: 86400,
            healthy: 86000,
          },
        ]
      ).map((row) => ({
        family: row.family,
        version: row.version,
        screens: 1,
        observed: row.observed,
        healthy: row.healthy,
        stalled: row.observed - row.healthy,
        black: 0,
        rendererCrashes: 0,
        events: { "renderer.failure": 1 },
      })),
      connectivity: { requests: 100, roundTrip: [1, 2, 0, 0, 0, 0] },
      updates: (options.updates ?? []).map((row) => ({
        family: row.family,
        target: row.target,
        channel: "stable",
        outcomes: { succeeded: row.succeeded, failed: row.failed },
        ...(row.failed > 0 ? { failedAt: { install: row.failed } } : {}),
      })),
    };
  }
  if (categories.includes("features")) {
    document["features"] = {
      widgets: options.widgets ?? { clock: 2, weather: 1 },
      content: { layouts: 3, playlists: 2 },
    };
  }
  return { ...document, ...options.extra };
}
