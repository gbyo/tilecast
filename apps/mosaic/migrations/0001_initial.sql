-- Mosaic collector schema. Rows are kept per installation, never per metric,
-- event, screen or widget. Every table is WITHOUT ROWID with no secondary
-- index, so a write touches exactly one stored row. See docs/mosaic.md.

-- The latest snapshot of each participating installation: the installation
-- and feature usage sections of its most recent report. Deleted 30 days
-- after last contact or on an authenticated request.
CREATE TABLE installations (
  id TEXT PRIMARY KEY,
  public_key TEXT NOT NULL,
  first_seen_day INTEGER NOT NULL,
  last_seen_day INTEGER NOT NULL,
  last_report_id TEXT NOT NULL,
  window_end INTEGER NOT NULL,
  categories INTEGER NOT NULL,
  snapshot TEXT NOT NULL
) WITHOUT ROWID;

-- Reliability windows. A window is accepted once per installation and never
-- overlaps another, so retries cannot double count. Kept 7 days.
CREATE TABLE windows (
  installation_id TEXT NOT NULL,
  start_minute INTEGER NOT NULL,
  end_minute INTEGER NOT NULL,
  day INTEGER NOT NULL,
  report_id TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (installation_id, start_minute)
) WITHOUT ROWID;

-- Project-level aggregates per UTC day. They hold no installation
-- identifiers. kind is snapshot or reliability.
CREATE TABLE daily (
  day INTEGER NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (day, kind)
) WITHOUT ROWID;

-- The published, suppressed statistics document.
CREATE TABLE published (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  day INTEGER NOT NULL,
  generated_at INTEGER NOT NULL,
  data TEXT NOT NULL
);

-- Resumable aggregation state for one UTC day.
CREATE TABLE jobs (
  day INTEGER PRIMARY KEY,
  phase TEXT NOT NULL,
  cursor TEXT NOT NULL,
  partial TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

-- Collector controls a maintainer can change at runtime.
CREATE TABLE config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  ingestion_enabled INTEGER NOT NULL DEFAULT 1 CHECK (ingestion_enabled IN (0, 1)),
  interval_hours INTEGER NOT NULL DEFAULT 24 CHECK (interval_hours BETWEEN 24 AND 720),
  max_daily_reports INTEGER NOT NULL DEFAULT 20000 CHECK (max_daily_reports BETWEEN 0 AND 1000000),
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO config (id) VALUES (1);

-- Daily ingestion counters. Only accepted and duplicate requests are
-- counted here: rejected traffic causes no database writes.
CREATE TABLE usage (
  day INTEGER PRIMARY KEY,
  accepted INTEGER NOT NULL DEFAULT 0,
  registered INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
