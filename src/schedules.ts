import { nextRun } from "./cron.ts";
import { WfRow, workflowInfo } from "./api.ts";
import { Env } from "./env.ts";
import { ghOk, installationToken } from "./github.ts";

const LATE_MS = 15 * 60000; // a tick this late means the Worker was down: skip rather than surprise-run

/** Fires every schedule that is due. Called each minute; at most 5 per tick to stay inside free-plan limits. */
export async function runDue(env: Env): Promise<void> {
  const now = Date.now(), tz = Number(env.TZ_OFFSET_MINUTES || 0);
  const due = await env.DB.prepare(
    `SELECT s.id, s.cron, s.next_run, w.id AS wf, r.full_name AS repo, r.default_branch AS ref, r.installation_id AS inst
     FROM schedules s JOIN workflows w ON w.id = s.workflow_id JOIN repos r ON r.id = w.repo_id
     WHERE s.enabled = 1 AND s.next_run <= ? ORDER BY s.next_run LIMIT 5`,
  ).bind(now).all<{ id: number; cron: string; next_run: number; wf: number; repo: string; ref: string; inst: number }>();
  for (const s of due.results) {
    let err: string | null = null;
    if (now - s.next_run > LATE_MS) err = "Skipped: dashboard was offline at the scheduled time";
    else {
      try {
        const token = await installationToken(env, s.inst);
        await ghOk(token, `/repos/${s.repo}/actions/workflows/${s.wf}/dispatches`, { method: "POST", body: JSON.stringify({ ref: s.ref }) });
      } catch (e) { err = (e as Error).message.slice(0, 200); }
    }
    let next: number;
    try { next = nextRun(s.cron, now, tz); } catch { next = now + 86400000; }
    await env.DB.prepare("UPDATE schedules SET last_run = ?, last_error = ?, next_run = ? WHERE id = ?")
      .bind(err?.startsWith("Skipped") ? null : now, err, next, s.id).run();
  }
}

/** Keeps workflow_info fresh: a few stalest workflows per tick, re-read every 6 hours. */
export async function refreshInfo(env: Env, limit = 3): Promise<void> {
  const now = Date.now();
  const rows = await env.DB.prepare(
    `SELECT w.id, w.path, r.full_name AS repo, r.default_branch, r.installation_id
     FROM workflows w JOIN repos r ON r.id = w.repo_id LEFT JOIN workflow_info i ON i.workflow_id = w.id
     WHERE w.state = 'active' AND (i.checked_at IS NULL OR i.checked_at < ?) ORDER BY COALESCE(i.checked_at, 0) LIMIT ?`,
  ).bind(now - 6 * 3600000, limit).all<WfRow>();
  for (const w of rows.results) {
    let dispatch = 0, crons: string[] = [];
    try { const i = await workflowInfo(env, w); dispatch = i.dispatch ? 1 : 0; crons = i.crons; } catch { /* retry in 6 h */ }
    await env.DB.prepare("INSERT OR REPLACE INTO workflow_info (workflow_id, dispatch, crons, checked_at) VALUES (?, ?, ?, ?)")
      .bind(w.id, dispatch, JSON.stringify(crons), now).run();
  }
}
