import { css } from "lit";

/**
 * Font sizes and line heights that cellCapacity() repeats to work out how
 * many event lines fit in a day cell. Change both together.
 */
export const EVENT_LINE = 1.5;
export const CELL_HEAD = 1.6;

export const calendarStyles = css`
  .cal {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding: var(--pad);
    --pad: clamp(6px, min(4cqh, 2.4cqw), 72px);
    --gap: clamp(4px, min(2cqh, 1.4cqw), 36px);
    --event: clamp(11px, min(2.2cqh, 1.3cqw), 56px);
    --day: clamp(11px, min(2.6cqh, 1.6cqw), 64px);
    --heading: clamp(15px, min(5cqh, 3.4cqw), 128px);
  }
  .head {
    flex: none;
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--gap);
    min-width: 0;
  }
  .heading {
    font-size: var(--heading);
    font-weight: 650;
    line-height: 1.12;
    letter-spacing: calc(-0.02em * var(--tc-tracking-scale));
    min-width: 0;
  }
  .period {
    flex: none;
    font-size: calc(var(--heading) * 0.56);
    font-weight: 500;
    color: var(--tc-color-fg-muted);
  }

  /* Day cells. */
  .grid {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
    grid-template-rows: auto repeat(var(--rows), minmax(0, 1fr));
  }
  .weekday {
    padding: 0 0.5em 0.5em;
    font-size: calc(var(--day) * 0.8);
    font-weight: 600;
    line-height: 1.2;
    letter-spacing: calc(0.06em * var(--tc-tracking-scale));
    text-transform: uppercase;
    color: var(--tc-color-fg-muted);
  }
  .weekday.today {
    color: var(--tc-color-accent);
  }
  .cell {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    padding: calc(var(--event) * 0.3);
    border-top: var(--tc-stroke) solid var(--tc-color-separator);
    border-left: var(--tc-stroke) solid var(--tc-color-separator);
  }
  .cell.first {
    border-left-color: transparent;
  }
  .cell.today {
    background: var(--tc-color-surface);
  }
  .number {
    flex: none;
    align-self: flex-start;
    min-width: 1.7em;
    padding: 0 0.35em;
    border-radius: 999px;
    font-size: var(--day);
    font-weight: 600;
    line-height: 1.6;
    text-align: center;
  }
  .past .number,
  .outside .number {
    color: var(--tc-color-fg-subtle);
  }
  .outside .event,
  .outside .dots {
    opacity: 0.55;
  }
  .today .number {
    background: var(--tc-color-accent);
    color: var(--tc-color-on-accent);
  }
  .events {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: calc(var(--event) * 0.18);
    margin-top: calc(var(--event) * 0.18);
  }
  .event {
    flex: none;
    display: flex;
    align-items: center;
    gap: 0.4em;
    min-width: 0;
    height: 1.32em;
    padding: 0 0.35em;
    border-radius: 0.22em;
    font-size: var(--event);
    font-weight: 500;
    line-height: 1.32;
  }
  .event::before {
    content: "";
    flex: none;
    width: 0.2em;
    height: 0.95em;
    border-radius: 0.1em;
    background: var(--tc-color-accent);
  }
  .event.all-day {
    background: var(--tc-color-accent);
    color: var(--tc-color-on-accent);
    font-weight: 600;
  }
  .event.all-day::before {
    display: none;
  }
  /* A long event is one bar: each day's piece crosses the cell edge. */
  .cell .event.from {
    margin-left: calc(-0.3em - var(--tc-stroke));
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
  }
  .cell .event.to {
    margin-right: -0.3em;
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
  }
  .event.over {
    opacity: 0.5;
  }
  .event.all-day.over {
    opacity: 1;
    background: var(--tc-color-surface-raised);
    color: var(--tc-color-fg-muted);
  }
  .time {
    flex: none;
    color: var(--tc-color-fg-muted);
    font-weight: 450;
  }
  .more {
    padding: 0 0.35em;
    font-size: calc(var(--event) * 0.92);
    font-weight: 600;
    line-height: 1.32;
    color: var(--tc-color-fg-muted);
  }

  /* Marks and a list, for tall and small boxes. */
  .cal[data-layout="dots"] {
    --pad: clamp(8px, 4.4cqw, 72px);
    --gap: clamp(4px, min(2cqh, 3cqw), 40px);
    --event: clamp(11px, min(2.4cqh, 3.4cqw), 56px);
    --day: clamp(11px, min(2.7cqh, 3.5cqw), 64px);
    --heading: clamp(14px, min(5.4cqh, 6cqw), 120px);
  }
  .cal[data-layout="dots"] .grid {
    flex: 0 1 auto;
    grid-template-rows: auto repeat(var(--rows), auto);
  }
  .cal[data-layout="dots"] .weekday {
    padding: 0 0 0.4em;
    text-align: center;
    letter-spacing: 0;
  }
  .cal[data-layout="dots"] .cell {
    align-items: center;
    padding: calc(var(--day) * 0.22) 0;
    border-left: 0;
  }
  .cal[data-layout="dots"] .cell.today {
    background: none;
  }
  .cal[data-layout="dots"] .number {
    align-self: center;
  }
  .dots {
    flex: none;
    display: flex;
    justify-content: center;
    gap: 0.3em;
    height: 0.42em;
    margin-top: 0.22em;
    font-size: var(--day);
  }
  .dot {
    width: 0.38em;
    height: 0.38em;
    border-radius: 50%;
    background: var(--tc-color-accent);
  }
  .next {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-flow: column wrap;
    align-content: flex-start;
    /* An item that does not fit whole wraps to a second, clipped column. */
    overflow: hidden;
    margin-top: calc(var(--gap) * 0.5);
  }
  /* The first item of a column never wraps, so something empty goes before
     it: an item with room for one of its two lines then hides as well. */
  .next::before {
    content: "";
    flex: none;
    width: 100%;
    height: 0;
  }
  .item {
    flex: none;
    width: 100%;
    display: grid;
    grid-template-columns: 6.2em minmax(0, 1fr);
    gap: 0 0.8em;
    align-items: baseline;
    padding: 0.6em 0;
    border-top: var(--tc-stroke) solid var(--tc-color-separator);
    font-size: calc(var(--event) * 1.12);
    line-height: 1.3;
  }
  .when {
    color: var(--tc-color-fg-muted);
  }
  .when.now {
    color: var(--tc-color-accent);
    font-weight: 600;
  }
  .what {
    font-weight: 600;
  }
  .where {
    grid-column: 2;
    font-size: 0.86em;
    color: var(--tc-color-fg-muted);
  }

  /* One line of days, for a strip. */
  .cal[data-layout="row"] {
    --pad: clamp(6px, 6cqh, 40px);
    --event: clamp(11px, min(10cqh, 1.5cqw), 44px);
    --day: clamp(12px, min(12cqh, 1.7cqw), 52px);
  }
  .cal[data-layout="row"] .head {
    display: none;
  }
  .cal[data-layout="row"] .cell {
    border-top: 0;
    padding: 0 calc(var(--event) * 0.5);
  }
  .row-day {
    display: flex;
    align-items: baseline;
    gap: 0.5em;
    padding-bottom: 0.2em;
    font-size: var(--day);
    font-weight: 600;
  }
  .row-day .name {
    font-size: 0.8em;
    letter-spacing: calc(0.06em * var(--tc-tracking-scale));
    text-transform: uppercase;
    color: var(--tc-color-fg-muted);
  }
  .today .row-day .name {
    color: var(--tc-color-accent);
  }

  /* An hour axis. */
  .times {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: auto repeat(var(--cols), minmax(0, 1fr));
    grid-template-rows: auto auto minmax(0, 1fr);
    column-gap: calc(var(--event) * 0.4);
  }
  .cal[data-view="day"] {
    --event: clamp(12px, min(3cqh, 3.2cqw), 64px);
    --day: clamp(12px, min(3cqh, 3cqw), 64px);
  }
  .day-head {
    display: flex;
    align-items: baseline;
    gap: 0.45em;
    min-width: 0;
    padding-bottom: 0.45em;
    font-size: var(--day);
    font-weight: 600;
    line-height: 1.5;
  }
  .day-head .name {
    font-size: 0.8em;
    letter-spacing: calc(0.06em * var(--tc-tracking-scale));
    text-transform: uppercase;
    color: var(--tc-color-fg-muted);
  }
  .day-head .number,
  .row-day .number {
    align-self: baseline;
  }
  .day-head.today .name {
    color: var(--tc-color-accent);
  }
  .banner {
    display: flex;
    flex-direction: column;
    gap: calc(var(--event) * 0.18);
    min-width: 0;
    padding-bottom: calc(var(--event) * 0.4);
  }
  .axis,
  .lane {
    position: relative;
    grid-row: 3;
    min-width: 0;
  }
  .axis {
    grid-column: 1;
    color: var(--tc-color-fg-subtle);
    font-size: calc(var(--event) * 0.86);
    font-weight: 500;
    line-height: 1;
    white-space: nowrap;
  }
  .axis .sizer {
    visibility: hidden;
  }
  .axis .hour {
    position: absolute;
    right: 0.3em;
    top: var(--top);
    transform: translateY(-50%);
  }
  .axis .hour.start {
    transform: none;
  }
  .lines {
    position: relative;
    grid-row: 3;
    grid-column: 2 / -1;
  }
  .line {
    position: absolute;
    left: 0;
    right: 0;
    top: var(--top);
    border-top: var(--tc-stroke) solid var(--tc-color-separator);
  }
  .now-line {
    position: absolute;
    left: 0;
    right: 0;
    top: var(--top);
    height: 0;
    border-top: calc(var(--tc-stroke) * 2) solid var(--tc-color-accent);
  }
  .now-line::before {
    content: "";
    position: absolute;
    left: 0;
    top: calc(var(--tc-stroke) * -1);
    width: 0.6em;
    height: 0.6em;
    border-radius: 50%;
    background: var(--tc-color-accent);
    transform: translate(-50%, -50%);
  }
  .block {
    position: absolute;
    /* Above the time line, so the line never strikes through a title. */
    z-index: 1;
    top: var(--top);
    height: var(--height);
    left: var(--left);
    width: var(--width);
    padding-bottom: 0.12em;
    font-size: var(--event);
    line-height: 1.25;
  }
  .block .card {
    height: 100%;
    margin-right: 0.15em;
    overflow: hidden;
    padding: 0.2em 0.5em;
    border-left: 0.2em solid var(--tc-color-accent);
    border-radius: 0.22em;
    background: var(--tc-color-surface-raised);
  }
  .block.now .card {
    background: var(--tc-color-accent);
    color: var(--tc-color-on-accent);
  }
  .block.over .card {
    border-left-color: var(--tc-color-separator);
    background: var(--tc-color-surface);
    color: var(--tc-color-fg-subtle);
  }
  .block .what {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: var(--clamp);
    overflow-wrap: break-word;
  }
  .block .detail {
    font-size: 0.86em;
    color: var(--tc-color-fg-muted);
  }
  .block.now .detail,
  .block.over .detail {
    color: inherit;
  }
`;
