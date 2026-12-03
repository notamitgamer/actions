import { Env } from "./env.ts";
import { accountAllowed, appRequest, gh, ghOk, installationToken } from "./github.ts";
import { GhRepo, GhRun, GhWorkflow, removeRepos, upsertRepos, upsertRuns, upsertWorkflows } from "./store.ts";

const PER_PAGE = 30; // small pages keep JSON parsing inside the free plan's CPU limit
const MAX_PAGES = 10;
const MAX_BACKFILL = 2; // history pages are the expensive part; do at most this many repos per tick
const STALE_MS = 6 * 3_600_000;

/** Refresh the list of repositories from every allowed installation. */
export async function syncRepos(env: Env) {
  const installs = (await (await appRequest(env, "/app/installations?per_page=20")).json()) as
    { id: number; account: { id: number; login: string } }[];
  const seen: number[] = [];
  let complete = true;
  for (const inst of installs.filter((i) => accountAllowed(env, i.account))) {
    const token = await installationToken(env, inst.id);
    for (let page = 1; ; page++) {
      if (page > 5) { complete = false; break; }
      const data = (await (await ghOk(token, `/installation/repositories?per_page=100&page=${page}`)).json()) as { repositories: GhRepo[] };
      if (data.repositories.length) await upsertRepos(env, inst.id, data.repositories).run();
      seen.push(...data.repositories.map((r) => r.id));
      if (data.repositories.length < 100) break;
    }
  }
  if (complete) {
    const gone = await env.DB.prepare("SELECT id FROM repos WHERE id NOT IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(seen)).all<{ id: number }>();
    if (gone.results.length) await removeRepos(env, gone.results.map((r) => r.id));
  }
}

type Row = { id: number; full_name: string; installation_id: number; backfill_page: number; synced_at: number; etag: string | null };

/**
 * Checks repos for new runs. Webhooks give instant updates; this is the safety net, so the dashboard
 * can never stay stale. An unchanged repo answers 304 to the saved ETag, which is nearly free.
 * Runs every minute from cron, and on demand from the refresh button.
 */
export async function poll(env: Env, limit = 8): Promise<{ checked: number; changed: number }> {
  const now = Date.now();
  const rows = (await env.DB.prepare(
    `SELECT id, full_name, installation_id, backfill_page, synced_at, etag FROM repos r
     WHERE backfill_page > 0 OR synced_at < ?1 OR EXISTS (SELECT 1 FROM workflows w WHERE w.repo_id = r.id)
     ORDER BY (backfill_page > 0) DESC, synced_at LIMIT ?2`,
  ).bind(now - STALE_MS, limit).all<Row>()).results;

  const tokens = new Map<number, string>();
  const stmts: D1PreparedStatement[] = [];
  const touch = (id: number) => env.DB.prepare("UPDATE repos SET synced_at = ? WHERE id = ?").bind(now, id);
  let checked = 0, changed = 0, backfills = 0;

  for (const repo of rows) {
    if (repo.backfill_page && ++backfills > MAX_BACKFILL) continue;
    try {
      let token = tokens.get(repo.installation_id);
      if (!token) tokens.set(repo.installation_id, (token = await installationToken(env, repo.installation_id)));
      const page = repo.backfill_page || 1;
      const headers: Record<string, string> = {};
      if (page === 1 && !repo.backfill_page && repo.etag) headers["If-None-Match"] = repo.etag;
      const res = await gh(token, `/repos/${repo.full_name}/actions/runs?per_page=${PER_PAGE}&page=${page}`, { headers });
      checked++;
      if (res.status === 304) { stmts.push(touch(repo.id)); continue; }
      if (!res.ok) {
        await res.body?.cancel();
        if ((res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0") { console.log("rate limited"); break; }
        console.log("poll failed", repo.id, res.status);
        stmts.push(touch(repo.id)); // rotate to the next repo instead of retrying this one forever
        continue;
      }
      const data = (await res.json()) as { workflow_runs: GhRun[] };
      changed++;
      if (data.workflow_runs.length) stmts.push(upsertRuns(env, repo.id, data.workflow_runs));
      if (page === 1) {
        // Something changed, so refresh workflow names too (covers brand-new workflows).
        const w = await gh(token, `/repos/${repo.full_name}/actions/workflows?per_page=100`);
        if (w.ok) stmts.push(upsertWorkflows(env, repo.id, ((await w.json()) as { workflows: GhWorkflow[] }).workflows));
        else await w.body?.cancel();
      }
      const next = repo.backfill_page && data.workflow_runs.length === PER_PAGE && page < MAX_PAGES ? page + 1 : 0;
      const etag = page === 1 ? res.headers.get("ETag") : repo.etag;
      stmts.push(env.DB.prepare("UPDATE repos SET backfill_page = ?, synced_at = ?, etag = ? WHERE id = ?").bind(next, now, etag, repo.id));
    } catch (e) {
      console.log("poll error", repo.id, (e as Error).message);
      stmts.push(touch(repo.id));
    }
  }
  stmts.push(env.DB.prepare("INSERT OR REPLACE INTO kv (k, v, expires) VALUES ('poll:last', ?, 0)").bind(String(now)));
  await env.DB.batch(stmts);
  return { checked, changed };
}

/** Re-import history for every repo (picked up gradually by poll). */
export const resync = (env: Env) => env.DB.prepare("UPDATE repos SET backfill_page = 1, etag = NULL, synced_at = 0").run();
