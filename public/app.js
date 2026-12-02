"use strict";
const $ = (s) => document.querySelector(s);
const view = $("#view"), sheet = $("#sheet");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const state = { filter: "all", repo: 0, workflow: 0, tz: 330, timer: 0 };

async function api(path, opts = {}) {
  const res = await fetch("/api" + path, { ...opts, headers: { "Content-Type": "application/json" },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (res.status === 401) { location.href = "/auth/login"; throw new Error("signing in"); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed (" + res.status + ")");
  return data;
}
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 2800); }
async function act(btn, fn, ok) {
  btn.disabled = true;
  try { await fn(); if (ok) toast(ok); } catch (e) { toast(e.message); } finally { btn.disabled = false; }
}

const ago = (iso) => {
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  return Math.floor(s / 86400) + "d ago";
};
const when = (ms) => ms ? new Date(ms + state.tz * 60000).toISOString().slice(0, 16).replace("T", " ") : "never";
const dur = (a, b) => { const s = Math.round((new Date(b) - new Date(a)) / 1000); return s < 0 || isNaN(s) ? "" : s < 60 ? s + "s" : Math.floor(s / 60) + "m " + (s % 60) + "s"; };
const kind = (r) => r.status !== "completed" ? "active" : r.conclusion || "skipped";
const label = (r) => r.status !== "completed" ? r.status.replace("_", " ") : (r.conclusion || "done").replace("_", " ");
const dot = (k) => `<span class="dot ${k}" title="${k}"></span>`;
const empty = (t) => `<div class="empty">${t}</div>`;

function setTab(t, title) {
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("on", a.dataset.t === t));
  $("#title").textContent = title;
}

/* ---------- Runs ---------- */
async function runs(append = 0) {
  setTab("runs", "Runs");
  const q = new URLSearchParams({ offset: append });
  if (state.filter !== "all") q.set("status", state.filter);
  if (state.repo) q.set("repo", state.repo);
  if (state.workflow) q.set("workflow", state.workflow);
  const [list, sum] = await Promise.all([api("/runs?" + q), append ? null : api("/summary")]);
  if (sum) state.tz = sum.tz;
  const items = list.map((r) => `
    <a class="card" href="#run/${r.id}"><div class="row">${dot(kind(r))}
      <div class="grow"><div class="t">${esc(r.title || r.name)}</div>
      <div class="m">${esc(r.repo.split("/")[1])} · ${esc(r.branch || "")} · ${esc(r.event)}</div></div>
      <div class="m" style="text-align:right">${esc(label(r))}<br>${ago(r.created_at)}</div></div></a>`).join("");
  const more = list.length === 30 ? `<button class="btn ghost more" data-more="${append + 30}" style="width:100%">Load more</button>` : "";
  if (append) { view.querySelector(".more")?.remove(); view.insertAdjacentHTML("beforeend", items + more); return; }
  const w = sum.week, none = !sum.repos.length;
  const filters = [["all", "All"], ["failure", "Failed"], ["active", "Running"], ["success", "Passed"]];
  const scope = state.repo || state.workflow ? `<button class="chip on" data-clear>✕ Filtered</button>` : "";
  view.innerHTML = `
    <div class="stats"><div class="stat"><b>${w.total || 0}</b><span>7 days</span></div>
      <div class="stat"><b style="color:var(--ok)">${w.success || 0}</b><span>passed</span></div>
      <div class="stat"><b style="color:var(--bad)">${w.failure || 0}</b><span>failed</span></div>
      <div class="stat"><b style="color:var(--run)">${w.active || 0}</b><span>running</span></div></div>
    <div class="chips">${scope}${filters.map(([k, n]) => `<button class="chip ${state.filter === k ? "on" : ""}" data-f="${k}">${n}</button>`).join("")}</div>
    ${items || empty(none ? "No repositories yet.<br>Install the GitHub App, then open Status → Sync." : "No runs match.")}${more}`;
  clearInterval(state.timer);
  if (w.active) state.timer = setInterval(() => { if (!sheet.hidden || scrollY > 40 || document.hidden || !location.hash.startsWith("#runs")) return; route(); }, 15000);
}

/* ---------- Run detail ---------- */
async function runSheet(id) {
  const box = openSheet(`<div class="empty">Loading…</div>`);
  try {
    const { run: r, jobs, jobsError } = await api("/runs/" + id);
    const k = kind(r), live = r.status !== "completed";
    box.innerHTML = `<div class="grab"></div>
      <div class="row">${dot(k)}<div class="grow"><h2>${esc(r.title || r.name)}</h2>
      <div class="m">${esc(r.repo)} · ${esc(r.workflow || "")}</div></div></div>
      <div style="margin-top:10px">
      <div class="kv"><span>Result</span><b>${esc(label(r))}</b></div>
      <div class="kv"><span>Trigger</span><span>${esc(r.event)} · ${esc(r.branch || "")}</span></div>
      <div class="kv"><span>Started</span><span>${esc(when(Date.parse(r.started_at || r.created_at)))}</span></div>
      <div class="kv"><span>Duration</span><span>${live ? "running" : esc(dur(r.started_at || r.created_at, r.updated_at))}</span></div>
      <div class="kv"><span>Attempt</span><span>#${r.attempt}${r.archived_path ? '<span class="pill">archived</span>' : ""}</span></div></div>
      <div class="btns">
        ${live ? `<button class="btn bad" data-do="cancel">Cancel</button>` : `<button class="btn" data-do="rerun">Re-run</button>`}
        ${!live && k !== "success" ? `<button class="btn ghost" data-do="rerun-failed-jobs">Re-run failed</button>` : ""}
        <a class="btn ghost" style="text-decoration:none;text-align:center" href="${/^https:\/\//.test(r.url) ? esc(r.url) : "#"}" target="_blank" rel="noopener">GitHub ↗</a></div>
      ${r.archived_path ? `<div class="btns"><button class="btn ghost" data-arch="1">View archived log</button></div>` : ""}
      <div id="logbox"></div>
      <h2 style="margin-top:18px">Jobs</h2>
      ${jobsError ? `<div class="m err wrap">${esc(jobsError)}</div>` : ""}
      ${jobs.map((j) => `<div class="job"><div class="row">${dot(j.status !== "completed" ? "active" : j.conclusion || "skipped")}
        <div class="grow"><div class="t">${esc(j.name)}</div><div class="m">${esc(j.status === "completed" ? j.conclusion : j.status)}${j.completed_at ? " · " + dur(j.started_at, j.completed_at) : ""}</div></div>
        <button class="btn ghost" style="min-height:38px;padding:6px 12px" data-log="${j.id}">Log</button></div></div>`).join("") || (jobsError ? "" : `<div class="m">No job data.</div>`)}`;
    box.dataset.run = id;
  } catch (e) { box.innerHTML = `<div class="empty err">${esc(e.message)}</div>`; }
}
async function showLog(url) {
  const lb = $("#logbox");
  lb.innerHTML = `<pre>Loading…</pre>`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Log not available");
    let t = await res.text();
    const cut = t.length > 200000;
    if (cut) t = "… (earlier output hidden)\n" + t.slice(-200000);
    t = t.replace(/\x1b\[[0-9;]*m/g, "").replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /gm, "");
    lb.innerHTML = "<pre></pre>";
    const pre = lb.firstChild; pre.textContent = t; pre.scrollTop = pre.scrollHeight;
  } catch (e) { lb.innerHTML = `<pre class="err"></pre>`; lb.firstChild.textContent = e.message; }
}

/* ---------- Workflows ---------- */
async function workflows() {
  setTab("workflows", "Workflows");
  const list = await api("/workflows");
  view.innerHTML = list.length ? list.map((w) => {
    const k = w.last_status && w.last_status !== "completed" ? "active" : w.last_conclusion || "skipped";
    return `<button class="card" data-wf="${w.id}"><div class="row">${dot(w.last_at ? k : "skipped")}
      <div class="grow"><div class="t">${esc(w.name)}${w.state !== "active" ? '<span class="pill">off</span>' : ""}</div>
      <div class="m">${esc(w.repo)}</div></div><div class="m">${w.last_at ? ago(w.last_at) : "no runs"}</div></div></button>`;
  }).join("") : empty("No workflows yet.");
  window.WF = list;
}
function wfSheet(id) {
  const w = window.WF.find((x) => x.id === id);
  const box = openSheet(`<div class="grab"></div><h2>${esc(w.name)}</h2><div class="m">${esc(w.repo)} · ${esc(w.path)}</div>
    <label>Branch</label><input id="ref" value="${esc(w.default_branch)}" autocapitalize="off" autocomplete="off">
    <label>Inputs (JSON, optional)</label><textarea id="inputs" rows="3" placeholder='{"env":"prod"}' autocapitalize="off" spellcheck="false"></textarea>
    <div class="btns"><button class="btn" id="go">Run now</button>
    <button class="btn ghost" id="sched">Schedule…</button>
    <button class="btn ghost" id="hist">History</button></div>
    <div class="m wrap" style="margin-top:12px">Manual runs need <code>workflow_dispatch:</code> in the workflow file.</div>`);
  const parse = () => { const t = $("#inputs").value.trim(); if (!t) return {}; try { return JSON.parse(t); } catch { throw new Error("Inputs must be valid JSON"); } };
  $("#go").onclick = (e) => act(e.target, async () => { await api(`/workflows/${id}/run`, { method: "POST", body: { ref: $("#ref").value, inputs: parse() } }); closeSheet(); location.hash = "#runs"; }, "Started. It shows up in a few seconds.");
  $("#hist").onclick = () => { state.workflow = id; state.repo = 0; closeSheet(); location.hash = "#runs"; route(); };
  $("#sched").onclick = () => schedForm(w, $("#ref").value, $("#inputs").value);
}

/* ---------- Schedules ---------- */
async function schedules() {
  setTab("schedules", "Schedules");
  const [list, sum] = await Promise.all([api("/schedules"), api("/summary")]);
  state.tz = sum.tz;
  view.innerHTML = (list.length ? list.map((s) => `
    <button class="card" data-sc="${s.id}"><div class="row">${dot(s.last_error ? "failure" : s.enabled ? "success" : "skipped")}
      <div class="grow"><div class="t">${esc(s.workflow)}${s.enabled ? "" : '<span class="pill">paused</span>'}</div>
      <div class="m">${esc(s.repo)} · ${esc(s.ref)}</div>
      <div class="m"><code>${esc(s.cron)}</code> · next ${s.enabled ? esc(when(s.next_run)) : "–"}</div>
      ${s.last_error ? `<div class="m err wrap">${esc(s.last_error)}</div>` : ""}</div></div></button>`).join("")
    : empty("No schedules yet.<br>Open a workflow and tap Schedule.")) +
    `<div class="m" style="text-align:center">Times shown in your timezone (UTC${state.tz >= 0 ? "+" : "-"}${Math.floor(Math.abs(state.tz) / 60)}:${String(Math.abs(state.tz) % 60).padStart(2, "0")})</div>`;
  window.SC = list;
}
function schedSheet(id) {
  const s = window.SC.find((x) => x.id === id);
  openSheet(`<div class="grab"></div><h2>${esc(s.workflow)}</h2><div class="m">${esc(s.repo)} · <code>${esc(s.cron)}</code></div>
    <div class="btns"><button class="btn" id="tg">${s.enabled ? "Pause" : "Resume"}</button>
    <button class="btn ghost" id="now">Run now</button><button class="btn bad" id="rm">Delete</button></div>`);
  $("#tg").onclick = (e) => act(e.target, async () => { await api("/schedules/" + id, { method: "PATCH", body: { enabled: !s.enabled } }); closeSheet(); route(); });
  $("#now").onclick = (e) => act(e.target, () => api(`/workflows/${s.workflow_id}/run`, { method: "POST", body: { ref: s.ref, inputs: JSON.parse(s.inputs) } }), "Started");
  $("#rm").onclick = (e) => { if (confirm("Delete this schedule?")) act(e.target, async () => { await api("/schedules/" + id, { method: "DELETE" }); closeSheet(); route(); }); };
}
const PRESETS = [["Every 15 min", "*/15 * * * *"], ["Hourly", "0 * * * *"], ["Daily 9:00", "0 9 * * *"], ["Weekdays 9:00", "0 9 * * 1-5"], ["Weekly Mon", "0 9 * * 1"]];
function schedForm(w, ref, inputs) {
  openSheet(`<div class="grab"></div><h2>Schedule ${esc(w.name)}</h2><div class="m">${esc(w.repo)}</div>
    <label>Repeat</label><div class="chips" style="flex-wrap:wrap">${PRESETS.map(([n, c]) => `<button class="chip" data-cron="${c}">${n}</button>`).join("")}</div>
    <input id="cron" placeholder="min hour day month weekday" value="0 9 * * *" autocapitalize="off" autocomplete="off" spellcheck="false">
    <div class="m wrap" style="margin-top:6px">e.g. <code>30 18 * * 1-5</code> is 18:30 on weekdays. Your timezone.</div>
    <div class="btns"><button class="btn" id="save">Save schedule</button></div>`);
  $("#save").onclick = (e) => act(e.target, async () => {
    let parsed = {}; try { parsed = inputs.trim() ? JSON.parse(inputs) : {}; } catch { throw new Error("Inputs must be valid JSON"); }
    await api("/schedules", { method: "POST", body: { workflow_id: w.id, cron: $("#cron").value, ref, inputs: parsed } });
    closeSheet(); location.hash = "#schedules"; route();
  }, "Schedule saved");
}

/* ---------- Status ---------- */
async function status() {
  setTab("status", "Status");
  const s = await api("/summary");
  view.innerHTML = `<div class="card"><h2>Repositories <span class="pill">${s.repos.length}</span></h2>
      ${s.repos.map((r) => `<div class="kv"><span class="t" style="max-width:70%">${esc(r.full_name)}</span><span class="m">${r.private ? "private" : "public"}${r.backfill_page ? " · syncing" : ""}</span></div>`).join("") || `<div class="m">None yet. Install the GitHub App on your repos, then Sync.</div>`}
      <div class="btns"><button class="btn" id="sync">Sync now</button></div><div class="m" id="syncmsg" style="margin-top:8px"></div></div>
    <div class="card"><h2>Setup</h2>
      <div class="kv"><span>Failure alerts</span><span>${s.alerts ? "on" : "off"}</span></div>
      <div class="kv"><span>Log archive</span><span>${s.archive ? "on" : "off"}</span></div></div>
    <button class="btn ghost" id="out" style="width:100%">Sign out</button>`;
  $("#sync").onclick = (e) => act(e.target, async () => {
    const msg = $("#syncmsg"); let since = 0, n = 0;
    for (;;) {
      const r = await api("/sync", { method: "POST", body: { since } });
      since = r.since; n++;
      msg.textContent = r.remaining ? `Syncing… ${r.repo || ""} (${r.remaining} left)` : "Done";
      if (!r.remaining || n > 60) break;
    }
    route();
  });
  $("#out").onclick = async () => { await fetch("/auth/logout", { method: "POST" }); location.href = "/auth/login"; };
}

/* ---------- Sheet + routing ---------- */
function openSheet(html) { const s = sheet.querySelector("section"); s.innerHTML = html; sheet.hidden = false; document.body.style.overflow = "hidden"; return s; }
function closeSheet() { sheet.hidden = true; document.body.style.overflow = ""; if (location.hash.startsWith("#run/")) history.replaceState(null, "", "#runs"); }

async function route() {
  const h = location.hash.slice(1) || "runs";
  $("#refresh").classList.add("spin");
  try {
    if (h.startsWith("run/")) { if (!view.innerHTML) await runs(); return runSheet(Number(h.slice(4))); }
    sheet.hidden = true; document.body.style.overflow = "";
    await ({ runs, workflows, schedules, status }[h] || runs)();
  } catch (e) { if (e.message !== "signing in") view.innerHTML = `<div class="empty err">${esc(e.message)}</div>`; }
  finally { $("#refresh").classList.remove("spin"); }
}

document.addEventListener("click", (e) => {
  const t = e.target.closest("button,a,.scrim"); if (!t) return;
  const d = t.dataset;
  if (t.classList.contains("scrim")) return closeSheet();
  if (d.f) { state.filter = d.f; route(); }
  else if ("clear" in d) { state.repo = state.workflow = 0; route(); }
  else if (d.more) { t.disabled = true; runs(Number(d.more)).catch((x) => toast(x.message)); }
  else if (d.wf) wfSheet(Number(d.wf));
  else if (d.sc) schedSheet(Number(d.sc));
  else if (d.cron) { $("#cron").value = d.cron; document.querySelectorAll("[data-cron]").forEach((c) => c.classList.toggle("on", c === t)); }
  else if (d.log) { const run = sheet.querySelector("section").dataset.run; showLog(`/api/runs/${run}/jobs/${d.log}/logs`); }
  else if (d.arch) showLog(`/api/runs/${sheet.querySelector("section").dataset.run}/archive`);
  else if (d.do) act(t, async () => { await api(`/runs/${sheet.querySelector("section").dataset.run}/${d.do}`, { method: "POST" }); closeSheet(); }, d.do === "cancel" ? "Cancel requested" : "Started. Refresh in a few seconds.");
});
$("#refresh").onclick = route;
window.addEventListener("hashchange", route);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !sheet.hidden) closeSheet(); });
route();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
