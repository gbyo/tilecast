import { api } from "../../api/client";
import type { Asset } from "../../api/types";

/**
 * A thumbnail is a small JPEG: it blurs at canvas size and turns transparency
 * black. Videos keep their poster.
 */
export const stillUrl = (asset: Asset) =>
  asset.type === "image" && asset.processingStatus === "ready"
    ? api.assetPreviewUrl(asset.id)
    : asset.thumbnailUrl;
