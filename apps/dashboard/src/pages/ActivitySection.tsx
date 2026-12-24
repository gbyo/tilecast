import { cn } from "cn";
import type { ComponentProps, ReactNode } from "react";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../components/ui/card";
import { Table } from "../components/ui/table";

/**
 * One report section. Its content sits directly on the card: figures in a
 * MetricGrid, records in an ActivityTable or ActivityList, never in a second
 * bordered box.
 */
export function ActivitySection({
  title,
  badge,
  description,
  action,
  label,
  flush = false,
  children,
}: {
  title: string;
  /** A count or state beside the title. */
  badge?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  /** The region's accessible name, when it differs from the title. */
  label?: string;
  /** Lets tables and lists run to the card's edges. */
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <Card
      size="sm"
      role="region"
      aria-label={label ?? title}
      className={cn("min-w-0", flush && "pb-0")}
    >
      <CardHeader className="gap-0">
        <CardTitle
          role="heading"
          aria-level={2}
          className="flex min-h-8 items-center gap-2"
        >
          {title}
          {badge}
        </CardTitle>
        {description && (
          <CardDescription className="max-w-4xl">{description}</CardDescription>
        )}
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent className={cn("grid min-w-0 gap-4", flush && "gap-0 px-0")}>
        {children}
      </CardContent>
    </Card>
  );
}

/** Figures laid out on their section, separated by space rather than boxes. */
export function MetricGrid({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "grid grid-cols-2 gap-x-6 gap-y-5 lg:grid-cols-4",
        className,
      )}
      {...props}
    />
  );
}

/** A records table that runs to the edges of a flush section. */
export function ActivityTable({
  className,
  ...props
}: ComponentProps<typeof Table>) {
  return (
    <div className="border-t border-border [&_td:first-child]:ps-3 [&_td:last-child]:pe-3 [&_th]:h-9 [&_th]:text-xs [&_th]:text-muted-foreground [&_th:first-child]:ps-3 [&_th:last-child]:pe-3">
      <Table className={className} {...props} />
    </div>
  );
}

/** The narrow-screen form of a records table: one divided row per record. */
export function ActivityList({ className, ...props }: ComponentProps<"ul">) {
  return (
    <ul
      className={cn(
        "grid list-none divide-y divide-border border-t border-border p-0 [&>li]:px-3 [&>li]:py-3",
        className,
      )}
      {...props}
    />
  );
}
