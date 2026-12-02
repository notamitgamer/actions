import { Env } from "./env.ts";
import { accountAllowed, appRequest, ghOk, installationToken } from "./github.ts";
import { GhRepo, GhRun, GhWorkflow, removeRepos, upsertRepos, upsertRuns, upsertWorkflows } from "./store.ts";

const PER_PAGE = 30; // small pages keep JSON parsing inside the free plan's CPU limit
const MAX_PAGES = 10;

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
      await upsertRepos(env, inst.id, data.repositories);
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

/** One small unit of work: a page of history for one repo. Repos still backfilling go first. */
export async function syncStep(env: Env, onlyStale = 0): Promise<{ remaining: number; repo?: string }> {
  const repo = await env.DB.prepare(
    `SELECT * FROM repos WHERE backfill_page > 0 OR synced_at < ? ORDER BY (backfill_page = 0), synced_at LIMIT 1`,
  ).bind(onlyStale).first<{ id: number; full_name: string; installation_id: number; backfill_page: number }>();
  if (!repo) return { remaining: 0 };

  const page = repo.backfill_page || 1;
  let next = 0;
  try {
    const token = await installationToken(env, repo.installation_id);
    if (page === 1) {
      const w = (await (await ghOk(token, `/repos/${repo.full_name}/actions/workflows?per_page=100`)).json()) as { workflows: GhWorkflow[] };
      await upsertWorkflows(env, repo.id, w.workflows);
    }
    const data = (await (await ghOk(token, `/repos/${repo.full_name}/actions/runs?per_page=${PER_PAGE}&page=${page}`)).json()) as
      { workflow_runs: GhRun[] };
    if (data.workflow_runs.length) await upsertRuns(env, repo.id, data.workflow_runs);
    if (repo.backfill_page && data.workflow_runs.length === PER_PAGE && page < MAX_PAGES) next = page + 1;
  } catch (e) {
    // One broken repo must not block the queue; it is retried on the next stale pass.
    console.log("sync failed for repo", repo.id, (e as Error).message);
  }
  await env.DB.prepare("UPDATE repos SET backfill_page = ?, synced_at = ? WHERE id = ?").bind(next, Date.now(), repo.id).run();
  const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM repos WHERE backfill_page > 0 OR synced_at < ?")
    .bind(onlyStale).first<{ n: number }>();
  return { remaining: left?.n ?? 0, repo: repo.full_name };
}
