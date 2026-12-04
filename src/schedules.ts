import { nextRun } from "./cron.ts";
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
