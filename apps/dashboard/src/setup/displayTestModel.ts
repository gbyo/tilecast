import { api } from "../api/client";
import type { Asset, PresentationOverride } from "../api/types";
import { readTestAsset } from "./setupIntent";
import type { SetupIntent } from "./setupJourney";

/** Minutes a display test lasts before the screen resumes its content. */
export const DISPLAY_TEST_MINUTES = 5;
const CHUNK = 4 * 1024 * 1024;
const POLL_MS = 1_000;
const POLL_ATTEMPTS = 120;

export async function uploadFile(
  file: File,
  folderId: string | undefined,
  csrfToken: string,
): Promise<Asset> {
  const session = await api.createUpload(
    {
      filename: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      ...(folderId ? { folderId } : {}),
    },
    csrfToken,
  );
  let offset = session.offset;
  while (offset < file.size)
    offset = await api.uploadChunk(
      session.id,
      offset,
      file.slice(offset, Math.min(file.size, offset + CHUNK)),
      csrfToken,
    );
  return api.completeUpload(session.id, csrfToken);
}

export async function waitUntilReady(asset: Asset): Promise<Asset> {
  let current = asset;
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
    if (current.processingStatus === "ready") return current;
    if (
      current.processingStatus === "failed" ||
      current.processingStatus === "deleted"
    )
      throw new Error(current.errorMessage || "processing_failed");
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    current = await api.asset(current.id);
  }
  throw new Error("processing_timeout");
}

/** The test image this browser made for the screen, if it is still usable. */
export async function reusableAsset(
  screenId: string,
  size: { width: number; height: number },
) {
  const stored = readTestAsset(screenId);
  if (!stored || stored.width !== size.width || stored.height !== size.height)
    return undefined;
  try {
    const asset = await api.asset(stored.assetId);
    return asset.processingStatus === "ready" ? asset : undefined;
  } catch {
    return undefined;
  }
}

export function testEnded(override: PresentationOverride | undefined) {
  if (!override) return false;
  return Boolean(
    override.stoppedAt ||
    (override.expiresAt && Date.parse(override.expiresAt) <= Date.now()),
  );
}

/** Whether the setup display test is the Quick Present showing now. */
export function displayTestRunning(
  intent: SetupIntent | undefined,
  override: PresentationOverride | undefined,
): override is PresentationOverride {
  return (
    intent?.source === "quick_present" &&
    intent.contentType === "asset" &&
    override?.id === intent.overrideId &&
    !testEnded(override)
  );
}
