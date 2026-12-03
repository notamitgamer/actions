-- Scheduling and triggering moved to GitHub itself; the dashboard is read-only.
DROP TABLE IF EXISTS schedules;
-- Remembers GitHub's ETag per repo so an unchanged repo costs one tiny 304 request.
ALTER TABLE repos ADD COLUMN etag TEXT;
