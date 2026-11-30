import type { MosaicCategories } from "@/api/domains/mosaic";

type CategoryId = keyof MosaicCategories;

/**
 * Installation statistics is the parent category. Turning it off turns the
 * dependents off; turning it back on leaves them off until they are chosen
 * again, so a declined category is never re-enabled silently. The Server
 * enforces the same rule.
 */
export function applyCategoryChange(
  current: MosaicCategories,
  category: CategoryId,
  checked: boolean,
): MosaicCategories {
  if (category === "installation") {
    return checked
      ? { ...current, installation: true }
      : { installation: false, reliability: false, features: false };
  }
  if (!current.installation) return current;
  return { ...current, [category]: checked };
}

