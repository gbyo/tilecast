import { ArrowUpDown } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DashboardSearch } from "../DashboardListToolbar";
import { useTypedFilter } from "../FilterBar";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { useCompactLayout } from "../../hooks/use-compact-layout";
import type { ScheduleSort } from "../../api/types";
import { ScheduleFacetChips, ScheduleFilters } from "./ScheduleFilters";
import {
  activeScheduleFacetCount,
  scheduleSortOptions,
  type ScheduleFacetKey,
  type ScheduleFacetValues,
} from "./scheduleLibraryModel";

export type SchedulesToolbarProps = {
  search: string;
  onSearchChange: (value: string) => void;
  facets: ScheduleFacetValues;
  onFacetChange: (key: ScheduleFacetKey, value: string) => void;
  onClearFacets: () => void;
  sort: ScheduleSort;
  onSortChange: (value: ScheduleSort) => void;
  /** A phone keeps the primary action beside Search and the total beside Sort. */
  action?: ReactNode;
  summary?: ReactNode;
};

/**
 * Search, Filters, and Sort. Schedules have one useful presentation, so there
 * is no view control. Active facets surface as chips on a second row only
 * while there are any. Narrow workspaces put Search on its own row; exactly one
 * arrangement of each control is mounted.
 */
export function SchedulesToolbar({
  search,
  onSearchChange,
  facets,
  onFacetChange,
  onClearFacets,
  sort,
  onSortChange,
  action,
  summary,
}: SchedulesToolbarProps) {
  const { t } = useTranslation("schedules");
  const compact = useCompactLayout();
  const typedSearch = useTypedFilter(search, onSearchChange);

  return (
    <div className="space-y-2">
      <div
        className="flex flex-wrap items-center gap-2"
        role="group"
        aria-label={t("toolbar.groupLabel")}
      >
        <div
          className={compact ? "flex basis-full gap-2" : "contents"}
          onBlur={typedSearch.onBlur}
        >
          <DashboardSearch
            value={typedSearch.value}
            onValueChange={typedSearch.onChange}
            label={t("toolbar.search")}
            placeholder={t("toolbar.search")}
            className={
              compact
                ? "min-w-0 max-w-none flex-1"
                : "max-w-none min-w-40 basis-40"
            }
          />
          {action}
        </div>
        <ScheduleFilters
          values={facets}
          onChange={onFacetChange}
          onReset={onClearFacets}
        />
        {summary}
        <ScheduleSortMenu
          sort={sort}
          onSortChange={onSortChange}
          compact={compact}
        />
      </div>
      {activeScheduleFacetCount(facets) > 0 && (
        <ScheduleFacetChips
          values={facets}
          onChange={onFacetChange}
          onClear={onClearFacets}
        />
      )}
    </div>
  );
}

/**
 * Sort is a compact menu so its current value costs no permanent width. The
 * label gives way to the icon below the xl width on desktop; the accessible
 * name and tooltip keep stating the current sort either way. In a narrow workspace the
 * button reads just "Sort", pushed to the end of its row.
 */
function ScheduleSortMenu({
  sort,
  onSortChange,
  compact,
}: {
  sort: ScheduleSort;
  onSortChange: (value: ScheduleSort) => void;
  compact: boolean;
}) {
  const { t } = useTranslation("schedules");
  const current = scheduleSortOptions.find((option) => option.value === sort);
  const currentLabel = current ? t(current.labelKey) : sort;
  const name = t("toolbar.sortButtonLabel", { value: currentLabel });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="outline" className={compact ? "ml-auto" : ""} />
        }
        aria-label={name}
        title={name}
      >
        <ArrowUpDown aria-hidden="true" />
        {compact ? (
          t("toolbar.sortShort")
        ) : (
          <span className="max-xl:sr-only">{currentLabel}</span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("toolbar.sortMenuTitle")}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={sort}
            onValueChange={(next) => onSortChange(next as ScheduleSort)}
          >
            {scheduleSortOptions.map((option) => (
              <DropdownMenuRadioItem
                key={option.value}
                value={option.value}
                closeOnClick
              >
                {t(option.labelKey)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
