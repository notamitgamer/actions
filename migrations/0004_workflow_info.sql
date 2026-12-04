-- What each workflow file says about triggers; refreshed in the background so the Schedules tab needs no GitHub calls.
CREATE TABLE IF NOT EXISTS workflow_info (
  workflow_id INTEGER PRIMARY KEY,
  dispatch INTEGER NOT NULL DEFAULT 0,
  crons TEXT NOT NULL DEFAULT '[]',
  checked_at INTEGER NOT NULL
);
