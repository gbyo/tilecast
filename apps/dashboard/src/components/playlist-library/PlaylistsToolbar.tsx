import { Grid2X2, List } from "lucide-react";
import { useTranslation } from "react-i18next";
import { SingleToggleGroup } from "../content/SingleToggleGroup";
import { DashboardSearch } from "../DashboardListToolbar";
import { useCompactLayout } from "../../hooks/use-compact-layout";
import { useTypedFilter } from "../FilterBar";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import {
  playlistFilterOptions,
  playlistSortOptions,
  type PlaylistLibraryFilter,
  type PlaylistLibrarySort,
  type PlaylistLibraryView,
} from "./playlistLibraryModel";

/**
 * Search, filter, sort, and view. There are few enough choices that every
 * control stays visible; a narrow workspace gives the choices their own row.
 */
export function PlaylistsToolbar({
  search,
  onSearchChange,
  filter,
  onFilterChange,
  sort,
  onSortChange,
  view,
  onViewChange,
}: {
  search: string;
  onSearchChange: (value: string) => void;
  filter: PlaylistLibraryFilter;
  onFilterChange: (value: PlaylistLibraryFilter) => void;
  sort: PlaylistLibrarySort;
  onSortChange: (value: PlaylistLibrarySort) => void;
  view: PlaylistLibraryView;
  onViewChange: (value: PlaylistLibraryView) => void;
}) {
  const { t } = useTranslation(["playlists", "common"]);
  const compact = useCompactLayout();
  // Typing waits for a pause before it reaches the server query.
  const typed = useTypedFilter(search, onSearchChange);
  const choices = (
    <>
      <ChoiceSelect
        label={t("library.filterLabel")}
        value={filter}
        onChange={onFilterChange}
        options={playlistFilterOptions.map((option) => ({
          value: option.value,
          label: t(option.labelKey),
        }))}
        className={compact ? "min-w-0 flex-1" : "w-48"}
      />
      <ChoiceSelect
        label={t("library.sortLabel")}
        value={sort}
        onChange={onSortChange}
        options={playlistSortOptions.map((option) => ({
          value: option.value,
          label: t(option.labelKey),
        }))}
        className={compact ? "min-w-0 flex-1" : "w-48"}
      />
    </>
  );
  return (
    <div
      className="flex flex-wrap items-center gap-2"
      role="group"
      aria-label={t("common:filters.title")}
    >
      <div className="contents" onBlur={typed.onBlur}>
        <DashboardSearch
          value={typed.value}
          onValueChange={typed.onChange}
          label={t("library.searchLabel")}
          placeholder={t("library.searchPlaceholder")}
          className="max-w-none min-w-40 basis-40"
        />
      </div>
      {!compact && choices}
      <SingleToggleGroup
        label={t("library.viewLabel")}
        variant="outline"
        spacing={0}
        value={view}
        onChange={onViewChange}
        options={[
          {
            value: "grid",
            label: <Grid2X2 aria-hidden="true" />,
            text: t("library.gridView"),
          },
          {
            value: "list",
            label: <List aria-hidden="true" />,
            text: t("library.listView"),
          },
        ]}
      />
      {compact && <div className="flex w-full gap-2">{choices}</div>}
    </div>
  );
}

function ChoiceSelect<Value extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: Value;
  options: { value: Value; label: string }[];
  onChange: (value: Value) => void;
  className: string;
}) {
  return (
    <Select
      items={options}
      value={value}
      onValueChange={(next) => {
        if (next) onChange(next);
      }}
    >
      <SelectTrigger aria-label={label} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
