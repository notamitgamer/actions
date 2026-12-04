-- Schedules the dashboard fires itself, through workflow_dispatch. Times are UTC milliseconds.
CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workflow_id INTEGER NOT NULL,
  cron TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run INTEGER NOT NULL,
  last_run INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS schedules_due ON schedules (enabled, next_run);

-- What each workflow file says about triggers; refreshed in the background so the Schedules tab needs no GitHub calls.
CREATE TABLE IF NOT EXISTS workflow_info (
  workflow_id INTEGER PRIMARY KEY,
  dispatch INTEGER NOT NULL DEFAULT 0,
  crons TEXT NOT NULL DEFAULT '[]',
  checked_at INTEGER NOT NULL
);
