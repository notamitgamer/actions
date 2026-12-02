import { Env } from "./env.ts";

export type GhRepo = { id: number; full_name: string; private: boolean; default_branch?: string };
export type GhRun = {
  id: number; workflow_id: number; name: string | null; display_title?: string; run_number: number; run_attempt?: number;
  event: string; head_branch: string | null; status: string; conclusion: string | null; created_at: string;
  run_started_at?: string; updated_at: string; html_url: string;
};
export type GhWorkflow = { id: number; name: string; path: string; state: string };

// json_each keeps each batch to a single D1 query (free plan caps queries per invocation).
export function upsertRuns(env: Env, repoId: number, runs: GhRun[]) {
  const rows = runs.map((r) => [r.id, r.workflow_id, r.name, r.display_title ?? r.name, r.run_number, r.run_attempt ?? 1, r.event,
    r.head_branch, r.status, r.conclusion, r.created_at, r.run_started_at ?? r.created_at, r.updated_at, r.html_url]);
  const cols = Array.from({ length: 14 }, (_, i) => `json_extract(value, '$[${i}]')`);
  cols.splice(1, 0, "?1");
  // The WHERE clause drops late or out-of-order webhook deliveries.
  return env.DB.prepare(
    `INSERT INTO runs (id, repo_id, workflow_id, name, title, number, attempt, event, branch, status, conclusion, created_at, started_at, updated_at, url)
     SELECT ${cols.join(", ")} FROM json_each(?2) WHERE true
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, title=excluded.title, attempt=excluded.attempt, status=excluded.status,
       conclusion=excluded.conclusion, started_at=excluded.started_at, updated_at=excluded.updated_at
     WHERE excluded.attempt > runs.attempt OR (excluded.attempt = runs.attempt AND excluded.updated_at >= runs.updated_at
       AND NOT (runs.status = 'completed' AND excluded.status != 'completed'))`,
  ).bind(repoId, JSON.stringify(rows)).run();
}

export function upsertWorkflows(env: Env, repoId: number, list: GhWorkflow[]) {
  return env.DB.prepare(
    `INSERT OR REPLACE INTO workflows (id, repo_id, name, path, state)
     SELECT json_extract(value,'$.id'), ?1, json_extract(value,'$.name'), json_extract(value,'$.path'), json_extract(value,'$.state')
     FROM json_each(?2)`,
  ).bind(repoId, JSON.stringify(list)).run();
}

export function upsertRepos(env: Env, installationId: number, repos: GhRepo[]) {
  return env.DB.prepare(
    `INSERT INTO repos (id, full_name, private, default_branch, installation_id)
     SELECT json_extract(value,'$.id'), json_extract(value,'$.full_name'), json_extract(value,'$.private'),
       COALESCE(json_extract(value,'$.default_branch'), 'main'), ?1 FROM json_each(?2) WHERE true
     ON CONFLICT(id) DO UPDATE SET full_name=excluded.full_name, private=excluded.private,
       installation_id=excluded.installation_id`,
  ).bind(installationId, JSON.stringify(repos)).run();
}

export async function removeRepos(env: Env, ids: number[]) {
  const list = JSON.stringify(ids);
  const inList = "(SELECT value FROM json_each(?1))";
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM schedules WHERE workflow_id IN (SELECT id FROM workflows WHERE repo_id IN ${inList})`).bind(list),
    env.DB.prepare(`DELETE FROM runs WHERE repo_id IN ${inList}`).bind(list),
    env.DB.prepare(`DELETE FROM workflows WHERE repo_id IN ${inList}`).bind(list),
    env.DB.prepare(`DELETE FROM repos WHERE id IN ${inList}`).bind(list),
  ]);
}
