import { api, archiveApi, json } from "./api.ts";
import { callback, cookie, login, session } from "./auth.ts";
import { safeEqual } from "./crypto.ts";
import { Env, HttpError } from "./env.ts";
import { configure } from "./github.ts";
import { refreshInfo, runDue } from "./schedules.ts";
import { poll, syncRepos } from "./sync.ts";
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
    configure(env);
    try {
      return await route(req, env, ctx);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.log("unhandled", (e as Error).stack);
      return json({ error: "Something went wrong" }, 500);
    }
  },
  async scheduled(controller, env) {
    configure(env);
    // Every 30 minutes: pick up repos added to or removed from the GitHub App.
    if (new Date(controller.scheduledTime).getUTCMinutes() % 30 === 0) await syncRepos(env).catch((e) => console.log("syncRepos", e.message));
    await runDue(env).catch((e) => console.log("schedules", e.message));
    await refreshInfo(env).catch((e) => console.log("info", e.message));
    // Every minute: look for new runs (cheap thanks to ETags).
    await poll(env, 8).catch((e) => console.log("poll", e.message));
  },
} satisfies ExportedHandler<Env>;
