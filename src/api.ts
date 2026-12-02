import { nextRun } from "./cron.ts";
import { Env, HttpError } from "./env.ts";
import { ghOk, installationToken } from "./github.ts";
import { dispatch } from "./schedule.ts";
import { syncRepos, syncStep } from "./sync.ts";

export const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

const RUN_SELECT = `SELECT runs.*, repos.full_name AS repo, repos.private, workflows.name AS workflow
  FROM runs JOIN repos ON repos.id = runs.repo_id LEFT JOIN workflows ON workflows.id = runs.workflow_id`;

type RunRow = { id: number; attempt: number; repo: string; installation_id: number; archived_path: string | null };

async function findRun(env: Env, id: number): Promise<RunRow> {
  const row = await env.DB.prepare(
    `SELECT runs.id, runs.attempt, runs.archived_path, repos.full_name AS repo, repos.installation_id
     FROM runs JOIN repos ON repos.id = runs.repo_id WHERE runs.id = ?`,
  ).bind(id).first<RunRow>();
  if (!row) throw new HttpError(404, "Run not found");
  return row;
}

const text = (body: BodyInit | null) =>
  new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

function scheduleInput(body: Record<string, unknown>, env: Env) {
  const cron = String(body.cron ?? "").trim();
  const ref = String(body.ref ?? "").trim();
  const inputs = body.inputs ?? {};
  if (!ref) throw new HttpError(400, "Branch is required");
  if (typeof inputs !== "object" || Array.isArray(inputs)) throw new HttpError(400, "Inputs must be a JSON object");
  let next: number | null;
  try {
    next = nextRun(cron, Date.now(), Number(env.TZ_OFFSET_MINUTES));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  if (!next) throw new HttpError(400, "That schedule never runs");
  return { cron, ref, inputs: JSON.stringify(inputs), next };
}

export async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.slice(4);
  const method = req.method;
  const body = async () => (await req.json().catch(() => ({}))) as Record<string, unknown>;
  let m: RegExpExecArray | null;

  if (path === "/runs" && method === "GET") {
    const where: string[] = [];
    const args: (string | number)[] = [];
    const status = url.searchParams.get("status");
    if (status === "failure") where.push("runs.conclusion IN ('failure','timed_out','startup_failure')");
    else if (status === "success") where.push("runs.conclusion = 'success'");
    else if (status === "active") where.push("runs.status != 'completed'");
    for (const [param, column] of [["repo", "runs.repo_id"], ["workflow", "runs.workflow_id"]]) {
      const v = Number(url.searchParams.get(param));
      if (v) { where.push(`${column} = ?`); args.push(v); }
    }
    const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
    const rows = await env.DB.prepare(
      `${RUN_SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY runs.created_at DESC LIMIT 30 OFFSET ${Math.floor(offset)}`,
    ).bind(...args).all();
    return json(rows.results);
  }

  if (path === "/summary" && method === "GET") {
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const [counts, repos] = await env.DB.batch([
      env.DB.prepare(
        `SELECT COUNT(*) AS total, SUM(conclusion = 'success') AS success,
           SUM(conclusion IN ('failure','timed_out','startup_failure')) AS failure,
           SUM(status != 'completed') AS active FROM runs WHERE created_at > ?`,
      ).bind(since),
      env.DB.prepare("SELECT id, full_name, private, backfill_page FROM repos ORDER BY full_name"),
    ]);
    return json({ week: counts.results[0], repos: repos.results, alerts: !!env.DISCORD_WEBHOOK_URL, archive: env.HF_BUCKET,
      tz: Number(env.TZ_OFFSET_MINUTES) });
  }

  if (path === "/workflows" && method === "GET") {
    const rows = await env.DB.prepare(
      `SELECT w.id, w.name, w.path, w.state, r.full_name AS repo, r.default_branch,
         (SELECT conclusion FROM runs WHERE workflow_id = w.id ORDER BY created_at DESC LIMIT 1) AS last_conclusion,
         (SELECT status FROM runs WHERE workflow_id = w.id ORDER BY created_at DESC LIMIT 1) AS last_status,
         (SELECT created_at FROM runs WHERE workflow_id = w.id ORDER BY created_at DESC LIMIT 1) AS last_at
       FROM workflows w JOIN repos r ON r.id = w.repo_id ORDER BY r.full_name, w.name`,
    ).all();
    return json(rows.results);
  }

  if ((m = /^\/workflows\/(\d+)\/run$/.exec(path)) && method === "POST") {
    const b = await body();
    const ref = String(b.ref ?? "").trim();
    if (!ref) throw new HttpError(400, "Branch is required");
    await dispatch(env, { workflow_id: Number(m[1]), ref, inputs: JSON.stringify(b.inputs ?? {}) });
    return json({ ok: true });
  }

  if ((m = /^\/runs\/(\d+)$/.exec(path)) && method === "GET") {
    const run = await env.DB.prepare(`${RUN_SELECT} WHERE runs.id = ?`).bind(Number(m[1])).first();
    if (!run) throw new HttpError(404, "Run not found");
    const ref = await findRun(env, Number(m[1]));
    let jobs: unknown[] = [];
    let jobsError: string | null = null;
    try {
      const token = await installationToken(env, ref.installation_id);
      jobs = ((await (await ghOk(token, `/repos/${ref.repo}/actions/runs/${ref.id}/jobs?per_page=50`)).json()) as { jobs: unknown[] }).jobs;
    } catch (e) {
      jobsError = (e as Error).message;
    }
    return json({ run, jobs, jobsError });
  }

  if ((m = /^\/runs\/(\d+)\/jobs\/(\d+)\/logs$/.exec(path)) && method === "GET") {
    const run = await findRun(env, Number(m[1]));
    const token = await installationToken(env, run.installation_id);
    // GitHub answers with a short-lived signed URL; stream it through without buffering.
    const res = await fetch(`https://api.github.com/repos/${run.repo}/actions/jobs/${m[2]}/logs`, {
      redirect: "manual",
      headers: { Authorization: `Bearer ${token}`, "User-Agent": "actions-dashboard" },
    });
    const location = res.headers.get("Location");
    if (!location) throw new HttpError(404, "Log not available (still running, or expired on GitHub)");
    const log = await fetch(location);
    if (!log.ok) throw new HttpError(404, "Log not available");
    return text(log.body);
  }

  if ((m = /^\/runs\/(\d+)\/archive$/.exec(path)) && method === "GET") {
    const run = await findRun(env, Number(m[1]));
    if (!run.archived_path || !env.HF_BUCKET || !env.HF_TOKEN) throw new HttpError(404, "No archived copy");
    const res = await fetch(`https://huggingface.co/buckets/${env.HF_BUCKET}/resolve/${encodeURIComponent(run.archived_path)}`, {
      headers: { Authorization: `Bearer ${env.HF_TOKEN}` },
    });
    if (!res.ok || !res.body) throw new HttpError(502, `Archive fetch failed (${res.status})`);
    const out = text(res.body);
    out.headers.set("Content-Encoding", "gzip");
    return out;
  }

  if ((m = /^\/runs\/(\d+)\/(rerun|rerun-failed-jobs|cancel)$/.exec(path)) && method === "POST") {
    const run = await findRun(env, Number(m[1]));
    const token = await installationToken(env, run.installation_id);
    await ghOk(token, `/repos/${run.repo}/actions/runs/${run.id}/${m[2]}`, { method: "POST" });
    return json({ ok: true });
  }

  if (path === "/schedules" && method === "GET") {
    const rows = await env.DB.prepare(
      `SELECT s.*, w.name AS workflow, r.full_name AS repo FROM schedules s
       JOIN workflows w ON w.id = s.workflow_id JOIN repos r ON r.id = w.repo_id ORDER BY s.enabled DESC, s.next_run`,
    ).all();
    return json(rows.results);
  }

  if (path === "/schedules" && method === "POST") {
    const b = await body();
    const s = scheduleInput(b, env);
    const wf = await env.DB.prepare("SELECT id FROM workflows WHERE id = ?").bind(Number(b.workflow_id)).first();
    if (!wf) throw new HttpError(404, "Workflow not found");
    await env.DB.prepare("INSERT INTO schedules (workflow_id, cron, ref, inputs, next_run) VALUES (?, ?, ?, ?, ?)")
      .bind(Number(b.workflow_id), s.cron, s.ref, s.inputs, s.next).run();
    return json({ ok: true });
  }

  if ((m = /^\/schedules\/(\d+)$/.exec(path))) {
    const id = Number(m[1]);
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM schedules WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
    if (method === "PATCH") {
      const enabled = !!(await body()).enabled;
      const row = await env.DB.prepare("SELECT cron FROM schedules WHERE id = ?").bind(id).first<{ cron: string }>();
      if (!row) throw new HttpError(404, "Schedule not found");
      // Recompute on resume so a paused job does not fire immediately for a missed slot.
      await env.DB.prepare("UPDATE schedules SET enabled = ?, next_run = ? WHERE id = ?")
        .bind(enabled ? 1 : 0, nextRun(row.cron, Date.now(), Number(env.TZ_OFFSET_MINUTES)), id).run();
      return json({ ok: true });
    }
  }

  if (path === "/sync" && method === "POST") {
    const b = await body();
    const since = Number(b.since) || Date.now();
    if (!b.since) await syncRepos(env);
    return json({ since, ...(await syncStep(env, since)) });
  }

  throw new HttpError(404, "Not found");
}

/** Endpoints for the archiver job. Authenticated with ARCHIVE_TOKEN, never with a browser session. */
export async function archiveApi(req: Request, env: Env, url: URL): Promise<Response> {
  if (url.pathname === "/archive/pending" && req.method === "GET") {
    const rows = await env.DB.prepare(
      `SELECT runs.id, runs.attempt, runs.repo_id, runs.created_at, repos.full_name AS repo, repos.installation_id
       FROM runs JOIN repos ON repos.id = runs.repo_id
       WHERE runs.status = 'completed' AND runs.conclusion != 'skipped' AND runs.archived_attempt < runs.attempt
         AND runs.created_at > ?
       ORDER BY runs.created_at LIMIT 10`,
    ).bind(new Date(Date.now() - 85 * 86_400_000).toISOString())
      .all<{ id: number; attempt: number; repo_id: number; created_at: string; repo: string; installation_id: number }>();
    const out = [];
    for (const r of rows.results) {
      const token = await installationToken(env, r.installation_id);
      const res = await fetch(`https://api.github.com/repos/${r.repo}/actions/runs/${r.id}/logs`, {
        redirect: "manual",
        headers: { Authorization: `Bearer ${token}`, "User-Agent": "actions-dashboard" },
      });
      await res.body?.cancel();
      // Only a short-lived log URL leaves the Worker; repo names and GitHub tokens do not.
      out.push({ id: r.id, attempt: r.attempt, url: res.headers.get("Location"), gone: res.status === 404 || res.status === 410,
        path: `logs/${r.repo_id}/${r.created_at.slice(0, 7)}/${r.id}-${r.attempt}.log.gz` });
    }
    return json(out);
  }
  if (url.pathname === "/archive/done" && req.method === "POST") {
    const { items } = (await req.json()) as { items: { id: number; attempt: number; path: string | null }[] };
    if (!Array.isArray(items) || items.length > 10) throw new HttpError(400, "Bad request");
    if (items.length) await env.DB.batch(items.map((i) =>
      env.DB.prepare("UPDATE runs SET archived_path = COALESCE(?, archived_path), archived_attempt = ? WHERE id = ?")
        .bind(i.path, i.attempt, i.id)));
    return json({ ok: true });
  }
  throw new HttpError(404, "Not found");
}
