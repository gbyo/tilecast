/** The documents the host and the plugin's own routes answer. */

import type { TargetScope } from "@tilecast/studio";

export type BarWhen = "always" | "ending";
export type BarMode = "overlay" | "push";
export type PeriodKind = "class" | "lunch" | "break" | "activity";

export interface SchoolDocument {
  id: string;
  name: string;
  enabled: boolean;
  revision: number;
  targetScope?: TargetScope;
  targetIds?: string[];
  timezone: string;
  closedLabel?: string;
  barEnabled?: boolean;
  barWhen?: BarWhen;
  barMinutes?: number;
  barWarnMinutes?: number;
  barNext?: boolean;
  barMode?: BarMode;
  barHeight?: number;
  barEndsText?: string;
  barStartsText?: string;
  barNextText?: string;
  dayTypes?: { name: string; weekdays?: number[] }[];
  periods?: {
    dayType: string;
    name: string;
    kind: PeriodKind;
    start: string;
    end: string;
  }[];
  rotation?: string[];
  rotationStart?: string;
  rotationDays?: number[];
  calendar?: {
    start: string;
    end?: string;
    dayType?: string;
    label?: string;
  }[];
}

export interface DayPeriod {
  name: string;
  kind: PeriodKind;
  start: string;
  end: string;
}

export interface SchoolDay {
  date: string;
  dayType: string;
  label: string;
  closed: boolean;
  source: "change" | "calendar" | "rotation" | "weekday" | "none";
  periods: DayPeriod[];
}

export interface SchoolOverview {
  id: string;
  name: string;
  enabled: boolean;
  timezone: string;
  dayTypes: string[];
  days: SchoolDay[];
}

export interface FeedDataset {
  id: string;
  instanceId?: string | null;
}
