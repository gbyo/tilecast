import { queryOptions } from "@tanstack/react-query";
import {
  getMosaic,
  mosaicCategoryList,
  previewMosaic,
  type MosaicCategories,
} from "../api/domains/mosaic";

export const mosaicKeys = {
  all: ["mosaic"] as const,
  status: ["mosaic", "status"] as const,
  preview: (categories: MosaicCategories | undefined) =>
    [
      "mosaic",
      "preview",
      categories ? mosaicCategoryList(categories) : "stored",
    ] as const,
};

export const mosaicQueries = {
  status: () =>
    queryOptions({
      queryKey: mosaicKeys.status,
      queryFn: ({ signal }) => getMosaic({ signal }),
    }),
  preview: (categories?: MosaicCategories) =>
    queryOptions({
      queryKey: mosaicKeys.preview(categories),
      queryFn: ({ signal }) => previewMosaic(categories, { signal }),
      staleTime: 30_000,
    }),
};
