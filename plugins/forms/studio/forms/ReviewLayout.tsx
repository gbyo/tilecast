import {
  useEffect,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Link, useNavigate } from "react-router";
import { ArrowLeft, ChevronDown, ChevronUp } from "lucide-react";
import { useDesktopLayout, usePluginTranslation } from "@tilecast/studio";
import { Button } from "@tilecast/studio/ui/button";
import { Checkbox } from "@tilecast/studio/ui/checkbox";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemHeader,
  ItemTitle,
} from "@tilecast/studio/ui/item";
import { Sheet, SheetContent } from "@tilecast/studio/ui/sheet";
import { Skeleton } from "@tilecast/studio/ui/skeleton";
import en from "../locales/en.json";
import type { OnDecided } from "./RecordReview";

export type ReviewRow = {
  id: string;
  title: string;
  /** What the response says, or the form it belongs to. */
  description?: string;
  details: ReactNode;
  badge?: ReactNode;
  /** Whether it can be selected for a bulk decision. */
  selectable?: boolean;
};

type Selection = {
  ids: ReadonlySet<string>;
  toggle: (id: string, selected: boolean) => void;
};

/**
 * Responses to go through one by one: the list, and the open one beside it.
 * On a narrow screen the open one covers the page instead. The address names
 * the open response, so `hrefOf(id)` is its link and `hrefOf(null)` the list.
 */
export function ReviewLayout({
  label,
  rows,
  loading,
  stale = false,
  listKey,
  openId: chosenId,
  hrefOf,
  firstPosition = 1,
  total,
  selection,
  toolbar,
  footer,
  empty,
  beside = true,
  children,
  renderReview,
}: {
  label: string;
  rows: ReviewRow[];
  loading: boolean;
  /** Whether the rows are still those of the list before this one. */
  stale?: boolean;
  /** Names the list. Another list starts at its own first row. */
  listKey: string;
  openId: string | null;
  hrefOf: (id: string | null) => string;
  /** The position of the first row among every match, for a later page. */
  firstPosition?: number;
  total: number;
  selection?: Selection;
  toolbar?: ReactNode;
  footer?: ReactNode;
  /** Shown when the list has no rows: why, or what went wrong. */
  empty: ReactNode;
  /** Whether a wide screen shows the open response next to the list. */
  beside?: boolean;
  /** Replaces the list of rows, such as with a table. */
  children?: ReactNode;
  /**
   * `keepOpen` puts the response in the address, so it stays open when the
   * list beside it changes.
   */
  renderReview: (id: string, keepOpen: () => void) => ReactNode;
}) {
  const { t } = usePluginTranslation("forms", en);
  const navigate = useNavigate();
  const split = useDesktopLayout() && beside;

  // Beside the list something is always open: the first row, until the reader
  // picks one. It is kept, so a newer response does not take its place.
  const [first, setFirst] = useState<{ list: string; id: string } | null>(null);
  const kept = first && (stale || first.list === listKey) ? first : null;
  const picked =
    split && !chosenId && rows.length > 0
      ? (kept ?? (stale ? null : { list: listKey, id: rows[0]!.id }))
      : null;
  if (picked?.id !== first?.id || picked?.list !== first?.list)
    setFirst(picked);
  const firstId = picked?.id ?? null;
  const openId = chosenId ?? firstId;

  const index = rows.findIndex((row) => row.id === openId);
  const step = (offset: number) =>
    index < 0 ? undefined : rows[index + offset]?.id;
  // Moving through a list beside its detail is not a trail worth going back
  // through. On a phone, Back must return to the list.
  const open = (id: string | null) =>
    void navigate(hrefOf(id), { replace: true, flushSync: true });

  // The sheet keeps the last response while it slides away.
  const [lastOpenId, setLastOpenId] = useState(openId);
  if (openId && openId !== lastOpenId) setLastOpenId(openId);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    if (
      target.closest(
        "input, textarea, select, [contenteditable], [role=dialog] [role=dialog]",
      )
    )
      return;
    const next =
      event.key === "j" ? step(1) : event.key === "k" ? step(-1) : undefined;
    if (!next) return;
    event.preventDefault();
    open(next);
    const list = target.closest("[data-review-list]");
    list
      ?.querySelector<HTMLElement>(`[data-review-link="${CSS.escape(next)}"]`)
      ?.focus();
  };

  const review = (id: string) => (
    <>
      <div className="flex min-h-12 items-center gap-1 border-b border-border p-2 sm:px-4">
        {!split && (
          <Button variant="ghost" size="sm" onClick={() => open(null)}>
            <ArrowLeft
              data-icon="inline-start"
              aria-hidden="true"
              className="rtl:rotate-180"
            />
            {t("responses.back")}
          </Button>
        )}
        {index >= 0 && (
          <span className="ms-auto text-sm text-muted-foreground tabular-nums">
            {t("responses.position", {
              position: firstPosition + index,
              total,
            })}
          </span>
        )}
        <Button
          variant="ghost"
          size="icon"
          className={index < 0 ? "ms-auto" : undefined}
          disabled={!step(-1)}
          aria-label={t("responses.previous")}
          aria-keyshortcuts="K"
          title={`${t("responses.previous")} (K)`}
          onClick={() => open(step(-1) ?? null)}
        >
          <ChevronUp aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          disabled={!step(1)}
          aria-label={t("responses.next")}
          aria-keyshortcuts="J"
          title={`${t("responses.next")} (J)`}
          onClick={() => open(step(1) ?? null)}
        >
          <ChevronDown aria-hidden="true" />
        </Button>
      </div>
      {renderReview(id, () => {
        if (!chosenId) open(id);
      })}
    </>
  );

  const list = (
    <div
      className={
        split
          ? "flex w-80 shrink-0 flex-col border-e border-border xl:w-96"
          : "flex min-w-0 flex-col overflow-hidden rounded-xl border border-border"
      }
    >
      {toolbar && (
        <div className="flex min-h-12 flex-col justify-center border-b border-border p-2">
          {toolbar}
        </div>
      )}
      <div
        data-review-list
        className={
          split
            ? "min-h-0 flex-1 overflow-y-auto overscroll-contain"
            : undefined
        }
      >
        {loading ? (
          <ListSkeleton />
        ) : rows.length === 0 ? (
          empty
        ) : (
          (children ?? (
            <ItemGroup
              render={<ul />}
              aria-label={label}
              className="gap-0 divide-y divide-border"
            >
              {rows.map((row) => (
                <Row
                  key={row.id}
                  row={row}
                  href={hrefOf(row.id)}
                  current={split && row.id === openId}
                  replace={split}
                  selection={selection}
                />
              ))}
            </ItemGroup>
          ))
        )}
      </div>
      {footer && <div className="border-t border-border p-2">{footer}</div>}
    </div>
  );

  if (split)
    return (
      <div
        role="region"
        aria-label={label}
        onKeyDown={onKeyDown}
        className="flex min-h-[28rem] grow basis-0 overflow-hidden rounded-xl border border-border"
      >
        {list}
        <div className="flex min-w-0 flex-1 flex-col">
          {openId ? (
            review(openId)
          ) : (
            <p className="m-auto p-6 text-sm text-muted-foreground">
              {loading || stale ? "" : t("responses.pick")}
            </p>
          )}
        </div>
      </div>
    );
  return (
    <>
      {list}
      <Sheet
        open={openId !== null}
        onOpenChange={(next) => {
          if (!next) open(null);
        }}
      >
        <SheetContent
          showCloseButton={false}
          aria-label={t("responses.sheetLabel")}
          onKeyDown={onKeyDown}
          className="gap-0 data-[side=inline-end]:w-full sm:max-w-xl"
        >
          {(openId ?? lastOpenId) && review((openId ?? lastOpenId)!)}
        </SheetContent>
      </Sheet>
    </>
  );
}

function Row({
  row,
  href,
  current,
  replace,
  selection,
}: {
  row: ReviewRow;
  href: string;
  current: boolean;
  replace: boolean;
  selection?: Selection;
}) {
  const { t } = usePluginTranslation("forms", en);
  const selected = selection?.ids.has(row.id) ?? false;
  return (
    <li className={`relative flex items-stretch ${current ? "bg-muted" : ""}`}>
      {selection && (
        <span className="flex w-9 shrink-0 justify-center pt-3 any-pointer-coarse:w-11">
          {row.selectable && (
            <Checkbox
              checked={selected}
              aria-label={t("responses.select", { title: row.title })}
              onCheckedChange={(checked) => selection.toggle(row.id, checked)}
            />
          )}
        </span>
      )}
      <Item
        className={`min-w-0 flex-1 rounded-none focus-visible:ring-inset ${selection ? "ps-0" : ""}`}
        render={
          <Link
            to={href}
            replace={replace}
            data-review-link={row.id}
            aria-current={current ? "true" : undefined}
            onClick={(event: MouseEvent) => {
              // The open row has nowhere to go, so it must not ask to leave.
              if (current) event.preventDefault();
            }}
          />
        }
      >
        <ItemContent className="gap-0.5">
          <ItemHeader>
            <ItemTitle className="line-clamp-2">{row.title}</ItemTitle>
            {row.badge}
          </ItemHeader>
          {row.description && (
            <ItemDescription className="line-clamp-1">
              {row.description}
            </ItemDescription>
          )}
          <ItemFooter className="justify-start gap-x-1 text-xs text-muted-foreground">
            {row.details}
          </ItemFooter>
        </ItemContent>
      </Item>
    </li>
  );
}

function ListSkeleton() {
  const { t } = usePluginTranslation("forms", en);
  return (
    <div
      role="status"
      aria-label={t("detail.loadingResponses")}
      className="grid gap-4 p-4"
    >
      {[0, 1, 2].map((row) => (
        <div key={row} className="grid gap-2">
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-3 w-3/4" />
        </div>
      ))}
    </div>
  );
}

/**
 * Moves to the last page when the address asks for one after it, such as when
 * a decision empties the last page. `total` is what the Server counted, and
 * undefined until the list loads. It does not count a decision that is still
 * on its way, because the address changes with that decision too.
 */
export function useValidPage(
  page: number,
  pageSize: number,
  total: number | undefined,
  hrefOf: (page: number) => string,
) {
  const navigate = useNavigate();
  const pages = Math.max(1, Math.ceil((total ?? 0) / pageSize));
  const href = total !== undefined && page > pages ? hrefOf(pages) : null;
  useEffect(() => {
    if (href) void navigate(href, { replace: true });
  }, [href, navigate]);
}

/** The page of a list that the address asks for. */
export function pageOf(params: URLSearchParams): number {
  return Math.max(1, Math.trunc(Number(params.get("page"))) || 1);
}

/**
 * The rows still to show, and what to open after a decision. A decided
 * response leaves at once, before the refetched list confirms it.
 */
export function useReviewQueue<Row extends { id: string }>(
  loaded: Row[],
  hrefOf: (id: string | null) => string,
  openId: string | null,
) {
  const navigate = useNavigate();
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());
  const [moved, setMoved] = useState<{
    to: string;
    message: string;
    arrived: boolean;
  } | null>(null);
  // What was decided is news on the next response only, and only once.
  if (moved && !moved.arrived && openId === moved.to)
    setMoved({ ...moved, arrived: true });
  if (moved?.arrived && openId !== moved.to) setMoved(null);
  const rows = decided.size
    ? loaded.filter((row) => !decided.has(row.id))
    : loaded;

  const advance: OnDecided = (id, message, refreshed) => {
    const index = rows.findIndex((row) => row.id === id);
    // A response opened from a link is not in the list, so it stays open.
    if (index < 0) return undefined;
    const next = rows[index + 1] ?? rows[index - 1];
    setDecided((current) => new Set(current).add(id));
    setMoved(next ? { to: next.id, message, arrived: false } : null);
    void navigate(hrefOf(next?.id ?? null), { replace: true });
    void refreshed.finally(() =>
      setDecided((current) => {
        const rest = new Set(current);
        rest.delete(id);
        return rest;
      }),
    );
    return next ? "next" : "closed";
  };
  return {
    rows,
    hidden: loaded.length - rows.length,
    advance,
    previousDecision: (id: string) =>
      moved?.to === id ? moved.message : undefined,
  };
}
