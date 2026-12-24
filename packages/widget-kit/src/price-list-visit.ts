/**
 * What a visitor does in a price list: choose a category and open an item.
 *
 * A placement can give `select` an action of its own, for example a details
 * page. Without one, the item opens inside the Widget, so a touch menu works
 * as soon as visitors may use it.
 */
import type { ReactiveControllerHost } from "lit";
import { announceView } from "@tilecast/widget-sdk";

export interface PriceListBrowse {
  /** The chosen category, or null before a visitor chooses one. */
  readonly category: string | null;
  /** The open item, or null. */
  readonly item: string | null;
  /** Whether an item opens here. Otherwise the placement has the action. */
  readonly opens: boolean;
  choose(category: string): void;
  open(id: string | null): void;
}

export class PriceListVisit {
  private category: string | null = null;
  private item: string | null = null;

  constructor(private readonly host: ReactiveControllerHost & HTMLElement) {}

  /** For the Widget's `visitorView()`. */
  view(): Record<string, unknown> {
    return { category: this.category, item: this.item };
  }

  /** For the Widget's `resumeView()`. */
  resume(view: Record<string, unknown>): void {
    const text = (value: unknown) => (typeof value === "string" ? value : null);
    this.category = text(view["category"]);
    this.item = text(view["item"]);
  }

  browse(opens: boolean, reset: () => void): PriceListBrowse {
    const { category, item } = this;
    return {
      category,
      item: opens ? item : null,
      opens,
      choose: (next) => {
        this.category = next;
        reset();
        this.changed();
      },
      open: (id) => {
        // A second activation of the focused item closes what it opened.
        this.item = this.item === null ? id : null;
        this.changed();
      },
    };
  }

  private changed(): void {
    announceView(this.host, this.view());
    this.host.requestUpdate();
  }
}
