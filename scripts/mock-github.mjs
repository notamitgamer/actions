// Tiny stand-in for GitHub's API, for local testing of sync, polling and ETags.
//   node scripts/mock-github.mjs        (listens on :9999; set GITHUB_API_URL=http://localhost:9999 in .dev.vars)
//   curl -X POST localhost:9999/__tick   adds a new git-mirror run, like a scheduled run just finished
//   curl localhost:9999/__stats          counts requests and 304s
import http from "node:http";
import crypto from "node:crypto";

const PORT = 9999, ME = { id: 199483577, login: "notamitgamer" };
const MIN = 60_000, now0 = Date.now();
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
const repos = [
  { id: 1, name: "bsc", private: false }, { id: 2, name: "git-mirror", private: false },
  { id: 3, name: "WhatsApp-Logger-Self-Hosted-", private: true }, { id: 4, name: "actions", private: false },
  { id: 5, name: "portfolio", private: false }, // no workflows at all
].map((r) => ({ ...r, full_name: `${ME.login}/${r.name}`, default_branch: "main", owner: ME }));
const workflows = {
  1: [{ id: 11, name: "CI build", path: ".github/workflows/ci.yml", state: "active" }],
  2: [{ id: 12, name: "Build & Deploy Git Mirror", path: ".github/workflows/mirror.yml", state: "active" },
      { id: 14, name: "pages-build-deployment", path: "dynamic/pages/pages-build-deployment", state: "active" }],
  3: [{ id: 13, name: "Android debug APK", path: ".github/workflows/apk.yml", state: "active" }],
  4: [{ id: 15, name: "Deploy", path: ".github/workflows/deploy.yml", state: "active" },
      { id: 16, name: "Archive logs", path: ".github/workflows/archive-logs.yml", state: "disabled_manually" }],
  5: [],
};
let nextId = 1000, runs = { 1: [], 2: [], 3: [], 4: [], 5: [] };
const mk = (repo, wf, title, event, ageMin, conclusion, durS, status = "completed") => {
  const created = now0 - ageMin * MIN;
  runs[repo].push({ id: nextId++, workflow_id: wf, name: [...workflows[repo]].find((w) => w.id === wf).name, display_title: title,
    run_number: nextId, run_attempt: 1, event, head_branch: "main", status, conclusion: status === "completed" ? conclusion : null,
    created_at: iso(created), run_started_at: iso(created + 3000), updated_at: iso(created + 3000 + durS * 1000),
    html_url: `https://github.com/${ME.login}/${repos[repo - 1].name}/actions/runs/${nextId}` });
};
// git-mirror every 30 minutes for 6 days, with a few failures
for (let i = 0; i < 6 * 48; i++) mk(2, 12, "Build & Deploy Git Mirror", "schedule", 8 + i * 30, i % 37 === 5 ? "failure" : "success", 70 + (i % 9) * 11);
for (let i = 0; i < 6 * 48; i += 2) mk(2, 14, "pages-build-deployment", "dynamic", 9 + i * 30, "success", 38);
[["Add Dijkstra algo", 40, "success"], ["Fix README typos", 400, "failure"], ["Update bsc layout", 1900, "success"], ["Add merge sort", 3000, "success"], ["Fix lint", 5200, "failure"]]
  .forEach(([t, a, c]) => mk(1, 11, t, "push", a, c, 95));
[["Build debug APK", 120, "success"], ["Fix gradle wrapper", 2600, "failure"], ["Bump AGP", 4300, "success"]].forEach(([t, a, c]) => mk(3, 13, t, "workflow_dispatch", a, c, 310));
[["chore: set D1 database id", 200, "failure"], ["Deploy", 190, "failure"], ["Deploy", 170, "success"], ["feat: logo and installable PWA", 900, "success"]]
  .forEach(([t, a, c]) => mk(4, 15, t, t === "Deploy" ? "workflow_dispatch" : "push", a, c, 60));
mk(1, 11, "Refactor graph code", "push", 1, null, 20, "in_progress");
for (const r in runs) runs[r].sort((a, b) => b.created_at.localeCompare(a.created_at));

const stats = { requests: 0, notModified: 0, byPath: {} };
const send = (res, code, body, headers = {}) => { res.writeHead(code, { "Content-Type": "application/json", ...headers }); res.end(typeof body === "string" ? body : JSON.stringify(body)); };
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x"); const p = u.pathname; let m;
  if (!p.startsWith("/__")) { stats.requests++; stats.byPath[p.replace(/\d+/g, "N")] = (stats.byPath[p.replace(/\d+/g, "N")] || 0) + 1; }
  if (p === "/__stats") return send(res, 200, stats);
  if (p === "/__tick") { mk(2, 12, "Build & Deploy Git Mirror", "schedule", 0, "success", 80); runs[2].sort((a, b) => b.created_at.localeCompare(a.created_at)); return send(res, 200, { ok: true }); }
  if (p === "/__logs") return send(res, 200, "x");
  if ((m = /^\/__logs\/(\d+)$/.exec(p))) {
    const t = (s) => new Date(now0 + s * 1000).toISOString().replace("Z", "0000Z");
    const body = [`${t(0)} ##[group]Run actions/checkout@v4`, `${t(1)} Syncing repository`, `${t(2)} ##[endgroup]`, `${t(3)} ##[group]Run npm run lint`,
      `${t(3)} > lint`, `${t(4)} src/app.ts`, `${t(4)}   14:7  error  'unused' is assigned a value but never used`, `${t(5)} \x1b[31m✖ 1 problem (1 error, 0 warnings)\x1b[0m`,
      `${t(5)} ##[error]Process completed with exit code 1.`].join("\n");
    return send(res, 200, body, { "Content-Type": "text/plain" });
  }
  if (!(req.headers.authorization || "").startsWith("Bearer ")) return send(res, 401, { message: "Bad credentials" });
  if (p === "/app/installations") return send(res, 200, [{ id: 9, account: ME }]);
  if (p === "/app/installations/9/access_tokens" && req.method === "POST") return send(res, 201, { token: "ghs_mock" });
  if (p === "/installation/repositories") return send(res, 200, { repositories: repos.map(({ owner, ...r }) => r) });
  if ((m = /^\/repos\/[^/]+\/([^/]+)\/contents\/(.+)$/.exec(p))) { const f = decodeURIComponent(m[2]); const body = f.includes("archive") ? "name: x\non:\n  schedule:\n    - cron: '41 */6 * * *'\n" : "name: x\non:\n  # workflow_dispatch:\n  push:\n  workflow_dispatch:\n  schedule:\n    - cron: '7 * * * *'\n"; return send(res, 200, f.includes("deploy.yml") ? "name: d\non: [push]\n" : body); }
  if ((m = /^\/repos\/[^/]+\/([^/]+)\/actions\/workflows\/(\d+)\/dispatches$/.exec(p)) && req.method === "POST") { stats.dispatched = (stats.dispatched || 0) + 1; res.writeHead(204); return res.end(); }
  if ((m = /^\/repos\/[^/]+\/([^/]+)\/actions\/workflows$/.exec(p))) { const r = repos.find((x) => x.name === m[1]); return send(res, 200, { workflows: workflows[r.id] }); }
  if ((m = /^\/repos\/[^/]+\/([^/]+)\/actions\/runs$/.exec(p))) {
    const r = repos.find((x) => x.name === m[1]); const per = Number(u.searchParams.get("per_page")) || 30, page = Number(u.searchParams.get("page")) || 1;
    const body = JSON.stringify({ total_count: runs[r.id].length, workflow_runs: runs[r.id].slice((page - 1) * per, page * per) });
    const etag = `W/"${crypto.createHash("md5").update(body + per + page).digest("hex")}"`;
    if (req.headers["if-none-match"] === etag) { stats.notModified++; res.writeHead(304, { ETag: etag }); return res.end(); }
    return send(res, 200, body, { ETag: etag });
  }
  if ((m = /^\/repos\/[^/]+\/([^/]+)\/actions\/runs\/(\d+)\/jobs$/.exec(p))) {
    const run = Object.values(runs).flat().find((r) => r.id === Number(m[2])), live = run && run.status !== "completed";
    const ok = !run || live || run.conclusion === "success", t0 = now0 - 600000;
    return send(res, 200, { jobs: [
      { id: 5001, name: "build (ubuntu-latest)", status: "completed", conclusion: "success", started_at: iso(t0), completed_at: iso(t0 + 131000), steps: [] },
      { id: 5002, name: "lint", status: live ? "in_progress" : "completed", conclusion: live ? null : ok ? "success" : "failure", started_at: iso(t0), completed_at: live ? null : iso(t0 + 48000), steps: [{ name: "Run npm run lint", conclusion: ok ? "success" : "failure" }] },
      { id: 5003, name: "deploy", status: "completed", conclusion: "skipped", started_at: null, completed_at: null, steps: [] }] });
  }
  if ((m = /^\/repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)\/logs$/.exec(p))) { res.writeHead(302, { Location: `http://localhost:${PORT}/__logs/${m[1]}` }); return res.end(); }
  send(res, 404, { message: "Not Found" });
}).listen(PORT, () => console.log("mock github on", PORT));
