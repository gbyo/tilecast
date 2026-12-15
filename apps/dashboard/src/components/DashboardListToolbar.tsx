import type { ReactNode } from "react";
import { cn } from "cn";

export { SearchField as DashboardSearch } from "@tilecast/ui/search-field";

export function DashboardListToolbar({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("mb-4 flex w-full flex-wrap items-center gap-2", className)}
    >
      {children}
    </div>
  );
}
