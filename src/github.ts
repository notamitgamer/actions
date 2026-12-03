import { appJwt } from "./crypto.ts";
import { Env, HttpError } from "./env.ts";

let API = "https://api.github.com";
/** Call once per request/tick. Lets the local mock server stand in for GitHub. */
export const configure = (env: Env) => { API = env.GITHUB_API_URL || "https://api.github.com"; };
export const apiBase = () => API;

export async function gh(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(API + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "actions-dashboard",
      ...init.headers,
    },
  });
}

export async function ghOk(token: string, path: string, init?: RequestInit): Promise<Response> {
  const res = await gh(token, path, init);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    // Never forward GitHub's 401 as ours: the UI would treat it as a logged-out session.
    throw new HttpError(res.status === 401 ? 502 : res.status, body.message ?? `GitHub error ${res.status}`);
  }
  return res;
}

export async function appRequest(env: Env, path: string, init?: RequestInit) {
  let jwt: string;
  try {
    jwt = await appJwt(env.GITHUB_APP_ID, env.GITHUB_PRIVATE_KEY);
  } catch {
    throw new HttpError(500, "GITHUB_PRIVATE_KEY is not a valid private key. Paste the whole .pem file, including the BEGIN and END lines.");
  }
  return ghOk(jwt, path, init);
}

export async function installationToken(env: Env, id: number): Promise<string> {
  const k = `token:${id}`;
  const hit = await env.DB.prepare("SELECT v FROM kv WHERE k = ? AND expires > ?").bind(k, Date.now()).first<{ v: string }>();
  if (hit) return hit.v;
  const res = await appRequest(env, `/app/installations/${id}/access_tokens`, { method: "POST" });
  const { token } = (await res.json()) as { token: string };
  await env.DB.prepare("INSERT OR REPLACE INTO kv (k, v, expires) VALUES (?, ?, ?)").bind(k, token, Date.now() + 50 * 60_000).run();
  return token;
}

/** Only the owner (and listed orgs) may feed data into this dashboard, even if the app is installable by others. */
export function accountAllowed(env: Env, account: { id: number; login: string }): boolean {
  const orgs = env.ALLOWED_ORGS.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return String(account.id) === env.ALLOWED_USER_ID || orgs.includes(account.login.toLowerCase());
}
