import type { Asset } from "../../../api/types";
import type { StudioActionGroup } from "../../studio/ActionMenu";

/** One asset as the grid, the table and the narrow list all receive it. */
export type MediaEntryProps = {
  asset: Asset;
  archived: boolean;
  selected: boolean;
  folderNames?: ReadonlyMap<string, string>;
  /** Empty while a selection is active. */
  actions: StudioActionGroup[];
  onOpen: () => void;
  /** Absent for accounts with no bulk action. */
  onToggle?: () => void;
};

export type MediaListProps = {
  entries: MediaEntryProps[];
  allSelected: boolean;
  someSelected: boolean;
  onToggleAll?: () => void;
};
