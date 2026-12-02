import { api, archiveApi, json } from "./api.ts";
import { callback, cookie, login, session } from "./auth.ts";
import { safeEqual } from "./crypto.ts";
import { Env, HttpError } from "./env.ts";
import { runDue } from "./schedule.ts";
import { syncStep } from "./sync.ts";
import { webhook } from "./webhook.ts";

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/webhook" && req.method === "POST") return webhook(req, env, ctx);
  if (url.pathname === "/auth/login") return login(env);
  if (url.pathname === "/auth/callback") return callback(req, env);
  if (url.pathname.startsWith("/archive/")) {
    const given = req.headers.get("Authorization") ?? "";
    if (!env.ARCHIVE_TOKEN || !(await safeEqual(given, `Bearer ${env.ARCHIVE_TOKEN}`))) throw new HttpError(401, "Unauthorized");
    return archiveApi(req, env, url);
  }
  if (url.pathname.startsWith("/api/") || url.pathname === "/auth/logout") {
    const user = await session(req, env);
    if (!user) throw new HttpError(401, "Not signed in");
    if (req.method !== "GET" && req.headers.get("Origin") !== new URL(env.APP_URL).origin) throw new HttpError(403, "Bad origin");
    if (url.pathname === "/auth/logout" && req.method === "POST")
      return new Response(null, { status: 204, headers: { "Set-Cookie": cookie("__Host-session", "", 0) } });
    if (url.pathname === "/api/me") return json({ login: user.login });
    return api(req, env, url);
  }
  return env.ASSETS.fetch(req);
}

export default {
  async fetch(req, env, ctx) {
    try {
      return await route(req, env, ctx);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.log("unhandled", (e as Error).stack);
      return json({ error: "Something went wrong" }, 500);
    }
  },
  async scheduled(controller, env, ctx) {
    await runDue(env);
    // Every 5 minutes, one sync step: continues backfill, or catches webhooks missed on repos idle for 6h.
    if (new Date(controller.scheduledTime).getUTCMinutes() % 5 === 0) await syncStep(env, Date.now() - 6 * 3_600_000);
  },
} satisfies ExportedHandler<Env>;
