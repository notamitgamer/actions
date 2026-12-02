import { b64u, sign, verify } from "./crypto.ts";
import { Env, HttpError } from "./env.ts";
import { gh } from "./github.ts";

const WEEK = 7 * 86_400;
export const cookie = (name: string, value: string, maxAge: number) =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
export const readCookie = (req: Request, name: string) =>
  req.headers.get("Cookie")?.split(/;\s*/).find((c) => c.startsWith(name + "="))?.slice(name.length + 1) ?? "";

export type Session = { id: string; login: string; exp: number };

export async function session(req: Request, env: Env): Promise<Session | null> {
  const s = await verify<Session>(readCookie(req, "__Host-session"), env.SESSION_SECRET);
  return s && s.id === env.ALLOWED_USER_ID ? s : null;
}

export function login(env: Env): Response {
  const state = b64u(crypto.getRandomValues(new Uint8Array(24)));
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  url.searchParams.set("redirect_uri", `${env.APP_URL}/auth/callback`);
  url.searchParams.set("state", state);
  return new Response(null, { status: 302, headers: { Location: url.href, "Set-Cookie": cookie("__Host-state", state, 600) } });
}

export async function callback(req: Request, env: Env): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const state = q.get("state");
  if (!state || state !== readCookie(req, "__Host-state")) throw new HttpError(400, "Login expired, try again");
  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code: q.get("code") }),
  });
  const { access_token } = (await res.json()) as { access_token?: string };
  if (!access_token) throw new HttpError(403, "GitHub login failed");
  const me = await gh(access_token, "/user");
  const user = (await me.json()) as { id: number; login: string };
  if (!me.ok || String(user.id) !== env.ALLOWED_USER_ID) throw new HttpError(403, "This dashboard is private");
  const token = await sign({ id: String(user.id), login: user.login, exp: Date.now() + WEEK * 1000 }, env.SESSION_SECRET);
  const headers = new Headers({ Location: "/" });
  headers.append("Set-Cookie", cookie("__Host-session", token, WEEK));
  headers.append("Set-Cookie", cookie("__Host-state", "", 0));
  return new Response(null, { status: 302, headers });
}
