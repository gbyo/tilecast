-- Short-lived replay fence for authenticated deletion. The report snapshot
-- and windows are removed in the same D1 transaction that creates the fence.
CREATE TABLE retired_installations (
  id TEXT PRIMARY KEY,
  day INTEGER NOT NULL
) WITHOUT ROWID;
