CREATE TABLE repos (
  id INTEGER PRIMARY KEY, full_name TEXT NOT NULL, private INTEGER NOT NULL, default_branch TEXT NOT NULL,
  installation_id INTEGER NOT NULL, synced_at INTEGER NOT NULL DEFAULT 0, backfill_page INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE workflows (
  id INTEGER PRIMARY KEY, repo_id INTEGER NOT NULL, name TEXT NOT NULL, path TEXT NOT NULL, state TEXT NOT NULL
);
CREATE TABLE runs (
  id INTEGER PRIMARY KEY, repo_id INTEGER NOT NULL, workflow_id INTEGER NOT NULL, name TEXT, title TEXT,
  number INTEGER, attempt INTEGER NOT NULL DEFAULT 1, event TEXT, branch TEXT, status TEXT, conclusion TEXT,
  created_at TEXT, started_at TEXT, updated_at TEXT, url TEXT, archived_path TEXT, archived_attempt INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX runs_created ON runs (created_at DESC);
CREATE INDEX runs_repo ON runs (repo_id, created_at DESC);
CREATE INDEX runs_wf ON runs (workflow_id, created_at DESC);
CREATE TABLE schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT, workflow_id INTEGER NOT NULL, cron TEXT NOT NULL, ref TEXT NOT NULL,
  inputs TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1, next_run INTEGER, last_run INTEGER, last_error TEXT
);
CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, expires INTEGER NOT NULL DEFAULT 0);
