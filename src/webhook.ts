import { verifyWebhook } from "./crypto.ts";
import { Env, HttpError } from "./env.ts";
import { accountAllowed } from "./github.ts";
import { notify } from "./notify.ts";
import { GhRepo, GhRun, GhWorkflow, removeRepos, upsertRepos, upsertRuns, upsertWorkflows } from "./store.ts";

type Payload = {
  action: string;
  installation?: { id: number; account?: { id: number; login: string } };
  repository?: GhRepo & { owner: { id: number; login: string } };
  workflow_run?: GhRun;
  workflow?: GhWorkflow | null;
  repositories?: GhRepo[];
  repositories_added?: GhRepo[];
  repositories_removed?: GhRepo[];
};

export async function webhook(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const body = await req.arrayBuffer();
  if (!(await verifyWebhook(body, req.headers.get("X-Hub-Signature-256"), env.GITHUB_WEBHOOK_SECRET)))
    throw new HttpError(401, "Bad signature");
  const event = req.headers.get("X-GitHub-Event");
  const p = JSON.parse(new TextDecoder().decode(body)) as Payload;
  const account = p.repository?.owner ?? p.installation?.account;
  if (!account || !accountAllowed(env, account) || !p.installation) return new Response("ignored", { status: 202 });

  // Shown on the Status page so a broken webhook setup is visible instead of silent.
  ctx.waitUntil(env.DB.prepare("INSERT OR REPLACE INTO kv (k, v, expires) VALUES ('webhook:last', ?, 0)").bind(String(Date.now())).run());
  if (event === "workflow_run" && p.workflow_run && p.repository) {
    await upsertRepos(env, p.installation.id, [p.repository]).run();
    if (p.workflow) await upsertWorkflows(env, p.repository.id, [p.workflow]).run();
    await upsertRuns(env, p.repository.id, [p.workflow_run]).run();
    const r = p.workflow_run;
    if (p.action === "completed" && ["failure", "timed_out", "startup_failure"].includes(r.conclusion ?? "")) {
      const name = p.repository.private ? "a private repo" : p.repository.full_name;
      const what = p.repository.private ? "A workflow" : r.name; // no private names in chat alerts
      ctx.waitUntil(notify(env, `❌ ${what} #${r.run_number} ${r.conclusion} in ${name}\n${env.APP_URL}/#run/${r.id}`));
    }
  } else if (event === "installation") {
    if (p.action === "deleted" || p.action === "suspend") {
      const rows = await env.DB.prepare("SELECT id FROM repos WHERE installation_id = ?").bind(p.installation.id).all<{ id: number }>();
      await removeRepos(env, rows.results.map((r) => r.id));
    } else if (p.repositories?.length) await upsertRepos(env, p.installation.id, p.repositories).run();
  } else if (event === "installation_repositories") {
    if (p.repositories_added?.length) await upsertRepos(env, p.installation.id, p.repositories_added).run();
    if (p.repositories_removed?.length) await removeRepos(env, p.repositories_removed.map((r) => r.id));
  }
  return new Response("ok");
}
