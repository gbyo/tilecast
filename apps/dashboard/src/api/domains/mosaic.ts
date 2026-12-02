/**
 * Mosaic, the installation-level usage and reliability reporting. Bodies are
 * typed by the generated contract. The preview report is the exact document
 * the Server would send, so Studio renders it as-is and never reshapes it.
 */
import { apiGet, apiPost, apiPut } from "../transport";
import type { components } from "@tilecast/api-schema/generated/openapi";

export type MosaicStatus = components["schemas"]["MosaicStatus"];
export type MosaicCategories = components["schemas"]["MosaicCategories"];
export type MosaicPreview = components["schemas"]["MosaicPreview"];
export type MosaicDecision =
  components["schemas"]["MosaicPreferencesRequest"]["decision"];

export function mosaicCategoryList(categories: MosaicCategories): string {
  const list: string[] = [];
  if (categories.installation) {
    list.push("installation");
    if (categories.reliability) list.push("reliability");
    if (categories.features) list.push("features");
  }
  return list.join(",");
}

export function getMosaic(options?: {
  signal?: AbortSignal;
}): Promise<MosaicStatus> {
  return apiGet("/api/v1/system/mosaic", options);
}

export function previewMosaic(
  categories: MosaicCategories | undefined,
  options?: { signal?: AbortSignal },
): Promise<MosaicPreview> {
  return apiGet("/api/v1/system/mosaic/preview", {
    ...options,
    params: {
      query: categories
        ? { categories: mosaicCategoryList(categories) }
        : undefined,
    },
  });
}

export function saveMosaicPreferences(
  input: {
    revision: number;
    decision: MosaicDecision;
    categories: MosaicCategories;
  },
  csrfToken: string,
): Promise<MosaicStatus> {
  return apiPut("/api/v1/system/mosaic/preferences", {
    body: input,
    csrfToken,
  });
}

export function claimMosaicPrompt(
  csrfToken: string,
): Promise<{ show: boolean }> {
  return apiPost("/api/v1/system/mosaic/prompt", { csrfToken });
}

export function sendMosaicReport(csrfToken: string): Promise<MosaicStatus> {
  return apiPost("/api/v1/system/mosaic/report", { csrfToken });
}

export function deleteMosaicData(csrfToken: string): Promise<MosaicStatus> {
  return apiPost("/api/v1/system/mosaic/deletion", { csrfToken });
}
