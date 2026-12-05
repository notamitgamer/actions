import { Env, HttpError } from "./env.ts";
import { apiBase, ghOk, installationToken } from "./github.ts";
import { nextRun } from "./cron.ts";
import { poll, resync, syncRepos } from "./sync.ts";

export const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

const RUN_SELECT = `SELECT runs.*, repos.full_name AS repo, repos.private, workflows.name AS workflow
  FROM runs JOIN repos ON repos.id = runs.repo_id LEFT JOIN workflows ON workflows.id = runs.workflow_id`;

const FAILED = "('failure','timed_out','startup_failure')";

type RunRow = { id: number; attempt: number; repo: string; installation_id: number; archived_path: string | null };

async function findRun(env: Env, id: number): Promise<RunRow> {
  const row = await env.DB.prepare(
    `SELECT runs.id, runs.attempt, runs.archived_path, repos.full_name AS repo, repos.installation_id
     FROM runs JOIN repos ON repos.id = runs.repo_id WHERE runs.id = ?`,
  ).bind(id).first<RunRow>();
  if (!row) throw new HttpError(404, "Run not found");
  return row;
}


export type WfRow = { id: number; path: string; repo: string; default_branch: string; installation_id: number };
async function findWorkflow(env: Env, id: number): Promise<WfRow> {
  const row = await env.DB.prepare(
    `SELECT w.id, w.path, r.full_name AS repo, r.default_branch, r.installation_id
     FROM workflows w JOIN repos r ON r.id = w.repo_id WHERE w.id = ?`,
  ).bind(id).first<WfRow>();
  if (!row) throw new HttpError(404, "Workflow not found");
  return row;
}
/** Reads the workflow file and reports whether it can be started from outside, plus its cron schedules. */
export async function workflowInfo(env: Env, w: WfRow) {
  const crons: string[] = [];
  if (!w.path.startsWith(".github/workflows/"))
    return { dispatch: false, crons, reason: "GitHub runs this one itself, so it has no file to edit or start by hand." };
  const token = await installationToken(env, w.installation_id);
  const res = await ghOk(token, `/repos/${w.repo}/contents/${w.path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(w.default_branch)}`,
    { headers: { Accept: "application/vnd.github.raw+json" } });
  const src = (await res.text()).split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  for (const c of src.matchAll(/cron:\s*['"]([^'"]+)['"]/g)) crons.push(c[1]);
  const dispatch = /^\s*workflow_dispatch\s*:|\bon:\s*workflow_dispatch\b|\[[^\]]*\bworkflow_dispatch\b[^\]]*\]/m.test(src);
  return { dispatch, crons, reason: dispatch ? "" : "This workflow has no workflow_dispatch trigger, so GitHub won't let anything start it by hand. Add one to its file to enable Run now." };
}

const text = (body: BodyInit | null) =>
  new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

export async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.slice(4);
  const method = req.method;
  const body = async () => (await req.json().catch(() => ({}))) as Record<string, unknown>;
  let m: RegExpExecArray | null;

  if (path === "/runs" && method === "GET") {
    const where: string[] = [];
    const args: (string | number)[] = [];
    const status = url.searchParams.get("status");
    if (status === "failure") where.push(`runs.conclusion IN ${FAILED}`);
    else if (status === "success") where.push("runs.conclusion = 'success'");
    else if (status === "active") where.push("runs.status != 'completed'");
    for (const [param, column] of [["repo", "runs.repo_id"], ["workflow", "runs.workflow_id"]]) {
      const v = Number(url.searchParams.get(param));
      if (v) { where.push(`${column} = ?`); args.push(v); }
    }
    const offset = Math.max(0, Math.floor(Number(url.searchParams.get("offset")) || 0));
    const rows = await env.DB.prepare(
      `${RUN_SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY runs.created_at DESC LIMIT 30 OFFSET ${offset}`,
    ).bind(...args).all();
    return json(rows.results);
  }

  if (path === "/summary" && method === "GET") {
    const off = Number(env.TZ_OFFSET_MINUTES) || 0;
    // Start of the local day six days ago, so the chart shows seven whole days ending today.
    const local = new Date(Date.now() + off * 60_000);
    local.setUTCHours(0, 0, 0, 0);
    const since = new Date(local.getTime() - 6 * 86_400_000 - off * 60_000).toISOString();
    const shift = `${off >= 0 ? "+" : "-"}${Math.abs(off)} minutes`;
    const [week, days, repos, kv] = await env.DB.batch([
      env.DB.prepare(
        `SELECT COUNT(*) AS total, SUM(conclusion = 'success') AS success, SUM(conclusion IN ${FAILED}) AS failure,
           SUM(status != 'completed') AS active FROM runs WHERE created_at >= ?`,
      ).bind(since),
      env.DB.prepare(
        `SELECT date(created_at, ?) AS d, COUNT(*) AS n, SUM(conclusion = 'success') AS ok,
           SUM(conclusion IN ${FAILED}) AS bad, SUM(status != 'completed') AS live
         FROM runs WHERE created_at >= ? GROUP BY d ORDER BY d`,
      ).bind(shift, since),
      env.DB.prepare(
        `SELECT r.id, r.full_name, r.private, r.backfill_page,
           (SELECT COUNT(*) FROM workflows w WHERE w.repo_id = r.id) AS wf,
           (SELECT MAX(created_at) FROM runs WHERE repo_id = r.id) AS last_run
         FROM repos r ORDER BY r.full_name`,
      ),
      env.DB.prepare("SELECT k, v FROM kv WHERE k IN ('webhook:last', 'poll:last')"),
    ]);
    const stamp = Object.fromEntries((kv.results as { k: string; v: string }[]).map((r) => [r.k, Number(r.v)]));
    return json({
      week: week.results[0], days: days.results, repos: repos.results,
      webhookLast: stamp["webhook:last"] ?? null, pollLast: stamp["poll:last"] ?? null,
      alerts: !!env.DISCORD_WEBHOOK_URL, archive: !!env.HF_BUCKET, tz: off,
    });
  }

  if (path === "/workflows" && method === "GET") {
    const [wfs, hist] = await env.DB.batch([
      env.DB.prepare(
        `SELECT w.id, w.name, w.path, w.state, r.full_name AS repo, r.default_branch, i.dispatch FROM workflows w
         JOIN repos r ON r.id = w.repo_id LEFT JOIN workflow_info i ON i.workflow_id = w.id ORDER BY r.full_name, w.name`,
      ),
      env.DB.prepare(
        `SELECT workflow_id, id, status, conclusion, created_at FROM (
           SELECT workflow_id, id, status, conclusion, created_at,
             ROW_NUMBER() OVER (PARTITION BY workflow_id ORDER BY created_at DESC) AS rn FROM runs
         ) WHERE rn <= 14 ORDER BY workflow_id, created_at DESC`,
      ),
    ]);
    const byWf = new Map<number, unknown[]>();
    for (const h of hist.results as { workflow_id: number }[]) {
      if (!byWf.has(h.workflow_id)) byWf.set(h.workflow_id, []);
      byWf.get(h.workflow_id)!.push(h);
    }
    return json((wfs.results as { id: number }[]).map((w) => ({ ...w, history: byWf.get(w.id) ?? [] })));
  }

  if (path === "/schedules/preview" && method === "GET") {
    const cron = (url.searchParams.get("cron") || "").trim().replace(/\s+/g, " "), tz = Number(env.TZ_OFFSET_MINUTES || 0);
    const next: number[] = [];
    try { let t = Date.now(); for (let i = 0; i < 3; i++) { t = nextRun(cron, t, tz); next.push(t); } } catch (e) { throw new HttpError(400, (e as Error).message); }
    const f = cron.split(" ");
    const note = /^\d+$/.test(f[0]) && f.slice(1).every((x) => x === "*") ? `That means minute ${f[0]} of every hour, not every ${f[0]} minute${f[0] === "1" ? "" : "s"}. For that, use */${f[0]} * * * *.` : "";
    return json({ next, note });
  }

  if (path === "/schedules/overview" && method === "GET") {
    const [managed, files] = await Promise.all([
      env.DB.prepare(`SELECT s.*, w.name AS workflow, r.full_name AS repo, (SELECT status || '|' || COALESCE(conclusion,'') FROM runs WHERE workflow_id = w.id ORDER BY created_at DESC LIMIT 1) AS last_result FROM schedules s JOIN workflows w ON w.id = s.workflow_id JOIN repos r ON r.id = w.repo_id ORDER BY s.enabled DESC, s.next_run`).all(),
      env.DB.prepare(`SELECT w.id, w.name, w.path, r.full_name AS repo, i.dispatch, i.crons,
          (SELECT created_at FROM runs WHERE workflow_id = w.id ORDER BY created_at DESC LIMIT 1) AS last_run,
          (SELECT status || '|' || COALESCE(conclusion,'') FROM runs WHERE workflow_id = w.id ORDER BY created_at DESC LIMIT 1) AS last_result
        FROM workflow_info i JOIN workflows w ON w.id = i.workflow_id JOIN repos r ON r.id = w.repo_id
        WHERE i.crons <> '[]' AND w.state = 'active' ORDER BY r.full_name, w.name`).all(),
    ]);
    return json({ managed: managed.results, files: files.results.map((f) => ({ ...f, crons: JSON.parse(String(f.crons)) })) });
  }

  if (path === "/schedules" && method === "GET") {
    const wf = Number(url.searchParams.get("workflow") || 0);
    const rows = await env.DB.prepare(
      `SELECT s.*, w.name AS workflow, r.full_name AS repo FROM schedules s JOIN workflows w ON w.id = s.workflow_id JOIN repos r ON r.id = w.repo_id
       ${wf ? "WHERE s.workflow_id = ?" : ""} ORDER BY s.next_run`,
    ).bind(...(wf ? [wf] : [])).all();
    return json(rows.results);
  }

  if (path === "/schedules" && method === "POST") {
    const b = (await req.json().catch(() => ({}))) as { workflow_id?: number; cron?: string };
    const cron = String(b.cron || "").trim().replace(/\s+/g, " ");
    const w = await findWorkflow(env, Number(b.workflow_id));
    let next: number;
    try { next = nextRun(cron, Date.now(), Number(env.TZ_OFFSET_MINUTES || 0)); } catch (e) { throw new HttpError(400, (e as Error).message); }
    if (!(await workflowInfo(env, w)).dispatch) throw new HttpError(409, "This workflow has no workflow_dispatch trigger, so it can't be scheduled from here");
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM schedules WHERE workflow_id = ?").bind(w.id).first<{ n: number }>();
    if ((n?.n ?? 0) >= 5) throw new HttpError(400, "Up to 5 schedules per workflow");
    await env.DB.prepare("INSERT INTO schedules (workflow_id, cron, next_run, created_at) VALUES (?, ?, ?, ?)").bind(w.id, cron, next, Date.now()).run();
    return json({ ok: true });
  }

  if ((m = /^\/schedules\/(\d+)$/.exec(path)) && method === "PATCH") {
    const b = (await req.json().catch(() => ({}))) as { enabled?: boolean };
    const row = await env.DB.prepare("SELECT cron FROM schedules WHERE id = ?").bind(Number(m[1])).first<{ cron: string }>();
    if (!row) throw new HttpError(404, "Schedule not found");
    const on = b.enabled ? 1 : 0;
    await env.DB.prepare("UPDATE schedules SET enabled = ?, next_run = ?, last_error = NULL WHERE id = ?")
      .bind(on, nextRun(row.cron, Date.now(), Number(env.TZ_OFFSET_MINUTES || 0)), Number(m[1])).run();
    return json({ ok: true });
  }

  if ((m = /^\/schedules\/(\d+)$/.exec(path)) && method === "DELETE") {
    await env.DB.prepare("DELETE FROM schedules WHERE id = ?").bind(Number(m[1])).run();
    return json({ ok: true });
  }

  if ((m = /^\/workflows\/(\d+)\/info$/.exec(path)) && method === "GET") {
    const w = await findWorkflow(env, Number(m[1]));
    return json({ ...(await workflowInfo(env, w)), ref: w.default_branch });
  }

  if ((m = /^\/workflows\/(\d+)\/dispatch$/.exec(path)) && method === "POST") {
    const w = await findWorkflow(env, Number(m[1]));
    if (!(await workflowInfo(env, w)).dispatch) throw new HttpError(409, "This workflow has no workflow_dispatch trigger");
    const token = await installationToken(env, w.installation_id);
    try {
      await ghOk(token, `/repos/${w.repo}/actions/workflows/${w.id}/dispatches`, { method: "POST", body: JSON.stringify({ ref: w.default_branch }) });
    } catch (e) {
      const err = e as HttpError;
      if (err.status === 403 || err.status === 404) throw new HttpError(502, "GitHub refused. In the GitHub App's settings, set Actions to Read and write, then accept the new permission on the installation.");
      throw e;
    }
    return json({ ok: true, ref: w.default_branch });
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
    const res = await fetch(`${apiBase()}/repos/${run.repo}/actions/jobs/${m[2]}/logs`, {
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
    // The stored bytes are already gzip; the browser decompresses them, so the Worker spends no CPU on it.
    const out = text(res.body);
    out.headers.set("Content-Encoding", "gzip");
    return out;
  }

  // Look for new runs right now. `full` also re-reads which repos the GitHub App can see.
  if (path === "/refresh" && method === "POST") {
    const full = (await body()).full === true;
    if (full) await syncRepos(env);
    return json(await poll(env, full ? 8 : 6));
  }

  if (path === "/resync" && method === "POST") {
    await syncRepos(env);
    await resync(env);
    return json({ ok: true });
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
      const res = await fetch(`${apiBase()}/repos/${r.repo}/actions/runs/${r.id}/logs`, {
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
