import type { ReactNode } from "react";
import { cn } from "cn";

/**
 * A plugin as a product page: hero, optional screenshots, main content, and a
 * sticky sidebar on wide viewports; one column on narrow ones, with the
 * status card directly below the hero.
 *
 * The grid's source order is the narrow-viewport reading order, set with
 * `order`. At the wide breakpoint every `order` resets and explicit columns
 * take over, so the DOM order stays the tab order on both.
 */
export function PluginDetailLayout({
  as: Element = "div",
  back,
  hero,
  alerts,
  screenshots,
  lead,
  status,
  about,
  technical,
  manage,
  children,
  footer,
}: {
  as?: "div" | "main";
  back: ReactNode;
  hero: ReactNode;
  /** What went wrong or blocks the action. */
  alerts?: ReactNode;
  screenshots?: ReactNode;
  /** What the content opens with; above the status card on narrow viewports. */
  lead?: ReactNode;
  status: ReactNode;
  about: ReactNode;
  technical?: ReactNode;
  /** What the person can manage, below the content. */
  manage?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Element className="mx-auto grid w-full max-w-6xl gap-6">
      {back}
      {hero}
      <div className="grid gap-x-10 gap-y-6 xl:grid-cols-[minmax(0,1fr)_20rem] xl:gap-y-8">
        {alerts && (
          <div className="order-2 grid gap-3 xl:order-none xl:-order-1 xl:col-span-2">
            {alerts}
          </div>
        )}
        {screenshots && (
          <div className="order-3 xl:order-none xl:col-span-2">
            {screenshots}
          </div>
        )}
        {lead && <div className="min-w-0 xl:col-start-1">{lead}</div>}
        <div className="order-4 grid content-start gap-8 xl:order-none xl:col-start-1">
          {children}
        </div>
        <div
          className={cn(
            "contents xl:sticky xl:top-6 xl:col-start-2 xl:grid xl:content-start xl:gap-4 xl:self-start",
            manage && "xl:row-span-2",
            lead && "xl:row-span-2 xl:row-start-1",
          )}
        >
          <div className="order-1 xl:order-none">{status}</div>
          <div className="order-5 xl:order-none">{about}</div>
          {technical && (
            <div className="order-6 xl:order-none">{technical}</div>
          )}
        </div>
        {manage && (
          <div className="order-7 grid content-start gap-8 xl:order-none xl:col-start-1">
            {manage}
          </div>
        )}
      </div>
      {footer}
    </Element>
  );
}
