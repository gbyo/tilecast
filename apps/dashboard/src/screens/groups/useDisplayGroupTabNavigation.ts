import { useCallback, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import {
  groupDetailTabs,
  normalizeGroupDetailTab,
  type GroupDetailTab,
} from "./displayGroupModel";

/** Tabs that can hold work the person has not saved. */
export type DirtySection = "display" | "policy";

const sectionTab: Record<DirtySection, GroupDetailTab> = {
  display: "display",
  policy: "policy",
};

/**
 * URL-backed tab selection with one discard guard. A section reports whether
 * it holds unsaved work; leaving its tab then waits for confirmLeave, which
 * resolves true when the person discards. Only the visible tab can be dirty,
 * because the others are not mounted.
 */
export function useDisplayGroupTabNavigation(
  confirmLeave: (section: DirtySection) => Promise<boolean>,
) {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = normalizeGroupDetailTab(searchParams.get("tab"));
  const [dirty, setDirty] = useState<Record<DirtySection, boolean>>({
    display: false,
    policy: false,
  });
  // A second tab change while the prompt shows does nothing.
  const asking = useRef(false);

  const reportDisplayDirty = useCallback(
    (value: boolean) => setDirty((current) => ({ ...current, display: value })),
    [],
  );
  const reportPolicyDirty = useCallback(
    (value: boolean) => setDirty((current) => ({ ...current, policy: value })),
    [],
  );

  const dirtySection: DirtySection | null =
    (["display", "policy"] as const).find(
      (section) => sectionTab[section] === tab && dirty[section],
    ) ?? null;

  const commit = (destination: GroupDetailTab) => {
    const next = new URLSearchParams(searchParams);
    if (destination === "overview") next.delete("tab");
    else next.set("tab", destination);
    setSearchParams(next);
    setDirty({ display: false, policy: false });
  };

  const selectTab = (requested: string) => {
    if (!groupDetailTabs.includes(requested as GroupDetailTab)) return;
    if (requested === tab) return;
    if (dirtySection) {
      if (asking.current) return;
      asking.current = true;
      void confirmLeave(dirtySection)
        .then((discard) => {
          if (discard) commit(requested as GroupDetailTab);
        })
        .finally(() => {
          asking.current = false;
        });
      return;
    }
    commit(requested as GroupDetailTab);
  };

  return {
    tab,
    selectTab,
    reportDisplayDirty,
    reportPolicyDirty,
    /** For the "Unsaved" badge on the Player policy tab. */
    policyUnsaved: dirty.policy,
  };
}
