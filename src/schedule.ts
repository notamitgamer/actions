import { nextRun } from "./cron.ts";
import { Env } from "./env.ts";
import { ghOk, installationToken } from "./github.ts";

type Target = { workflow_id: number; ref: string; inputs: string };

export async function dispatch(env: Env, t: Target) {
  const wf = await env.DB.prepare(
    "SELECT r.full_name, r.installation_id FROM workflows w JOIN repos r ON r.id = w.repo_id WHERE w.id = ?",
  ).bind(t.workflow_id).first<{ full_name: string; installation_id: number }>();
  if (!wf) throw new Error("Workflow no longer exists");
  const token = await installationToken(env, wf.installation_id);
  await ghOk(token, `/repos/${wf.full_name}/actions/workflows/${t.workflow_id}/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: t.ref, inputs: JSON.parse(t.inputs) }),
  });
}

export async function runDue(env: Env, now = Date.now()) {
  const due = await env.DB.prepare("SELECT * FROM schedules WHERE enabled = 1 AND next_run <= ? ORDER BY next_run LIMIT 5")
    .bind(now).all<Target & { id: number; cron: string; next_run: number }>();
  for (const s of due.results) {
    const next = nextRun(s.cron, now, Number(env.TZ_OFFSET_MINUTES));
    // Claim before dispatching so an overlapping tick cannot fire the same job twice.
    const claim = await env.DB.prepare("UPDATE schedules SET next_run = ?, last_run = ? WHERE id = ? AND next_run = ?")
      .bind(next, now, s.id, s.next_run).run();
    if (!claim.meta.changes) continue;
    let error: string | null = null;
    try {
      await dispatch(env, s);
    } catch (e) {
      error = (e as Error).message.slice(0, 300);
      await notify(env, `Schedule #${s.id} could not start: ${error}`);
    }
    await env.DB.prepare("UPDATE schedules SET last_error = ? WHERE id = ?").bind(error, s.id).run();
  }
}

export async function notify(env: Env, content: string) {
  if (!env.DISCORD_WEBHOOK_URL) return;
  await fetch(env.DISCORD_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: content.slice(0, 1900), allowed_mentions: { parse: [] } }),
  }).catch(() => console.log("notify failed"));
}
