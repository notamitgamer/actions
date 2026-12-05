"use strict";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const view = $("#view"), sheet = $("#sheet"), sec = $("section", sheet);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ic = (n, cls = "") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const state = { tz: 330, tab: "", mounted: "", filter: "all", repo: 0, workflow: 0, wfName: "", list: [], done: false, loading: false,
  summary: null, wf: [], fetchedAt: 0, inApp: false, busy: false, seq: 0, sheetRun: 0, wfRepo: "", logs: {}, io: null };

/* ---------- network ---------- */
async function api(path, opts = {}) {
  const res = await fetch("/api" + path, { method: opts.method || "GET", cache: "no-store", headers: { "Content-Type": "application/json" },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (res.status === 401) { location.href = "/auth/login"; throw new Error("signing in"); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed (" + res.status + ")");
  return data;
}
async function fetchText(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (res.status === 401) { location.href = "/auth/login"; throw new Error("signing in"); }
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Not available");
  return res.text();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- time (all in the dashboard's configured offset, so lists and chart agree) ---------- */
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ms = (x) => (typeof x === "number" ? x : Date.parse(x));
const loc = (t) => new Date(ms(t) + state.tz * 60000);
const dayKey = (t) => loc(t).toISOString().slice(0, 10);
const hm = (t) => { const d = loc(t); const h = d.getUTCHours(); return `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h >= 12 ? "pm" : "am"}`; };
const stamp = (t) => { const d = loc(t); return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}, ${hm(t)}`; };
const dayLabel = (key) => {
  if (key === dayKey(Date.now())) return "Today";
  if (key === dayKey(Date.now() - 864e5)) return "Yesterday";
  const d = new Date(key + "T00:00:00Z");
  return `${DOW[d.getUTCDay()]}, ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
};
const ago = (t) => {
  const s = Math.max(0, (Date.now() - ms(t)) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return Math.round(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  return Math.floor(s / 86400) + "d ago";
};
const dur = (a, b) => {
  const s = Math.round((ms(b) - ms(a)) / 1000);
  if (!(s >= 0)) return "";
  if (s < 60) return s + "s";
  if (s < 3600) return Math.floor(s / 60) + "m " + String(s % 60).padStart(2, "0") + "s";
  return Math.floor(s / 3600) + "h " + String(Math.floor((s % 3600) / 60)).padStart(2, "0") + "m";
};

/* ---------- run helpers ---------- */
const FAIL = new Set(["failure", "timed_out", "startup_failure"]);
function kind(r) {
  if (r.status !== "completed") return "active";
  if (r.conclusion === "success") return "success";
  if (FAIL.has(r.conclusion)) return "failure";
  return r.conclusion === "cancelled" ? "cancelled" : "skipped";
}
const label = (r) => (r.status !== "completed" ? r.status : r.conclusion || "done").replace(/_/g, " ");
const EV = { workflow_dispatch: "manual", schedule: "scheduled", push: "push", pull_request: "pull request", dynamic: "dynamic", workflow_run: "chained", repository_dispatch: "api" };
const evLabel = (e) => EV[e] || String(e || "").replace(/_/g, " ");
const GLYPH = { success: '<path d="M5 12.5l4.2 4.2L19 7.5"/>', failure: '<path d="M7 7l10 10M17 7L7 17"/>', active: '<path d="M12 4a8 8 0 0 1 8 8"/>',
  cancelled: '<rect x="8" y="8" width="8" height="8" rx="1.5"/>', skipped: '<path d="M7 12h10"/>', none: '<path d="M8 12h8"/>' };
const sicon = (k, size = "") => `<span class="si ${k} ${size}" title="${k}"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${GLYPH[k] || GLYPH.none}</svg></span>`;
const safeUrl = (u) => (/^https:\/\//.test(u || "") ? esc(u) : "#");
const skeleton = (n) => '<div class="sk"></div>'.repeat(n);
const empty = (icon, title, text, extra = "") => `<div class="empty">${ic(icon)}<b>${esc(title)}</b>${esc(text)}${extra}</div>`;

/* GitHub itself runs workflows now: we only link to its "Run workflow" page. */
const wfFile = (w) => (w.path.startsWith(".github/workflows/") ? w.path.split("/").pop() : "");
const triggerUrl = (w) => `https://github.com/${w.repo}/actions` + (wfFile(w) ? `/workflows/${encodeURIComponent(wfFile(w))}` : "");

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 2600);
}

/* ---------- header ---------- */
function setTab(tab) {
  state.tab = tab;
  $("#title").textContent = { runs: "Runs", workflows: "Workflows", schedules: "Schedules", status: "Status" }[tab];
  $$("nav a").forEach((a) => { const on = a.dataset.t === tab; a.classList.toggle("on", on); on ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"); });
}
function updateSub() {
  const s = state.summary, el = $("#sub");
  if (!state.fetchedAt) { el.innerHTML = "&nbsp;"; return; }
  const stale = s && s.pollLast && Date.now() - s.pollLast > 5 * 60e3;
  el.innerHTML = `${s && s.week && s.week.active ? '<span class="live"></span>' : ""}<span>Updated ${ago(state.fetchedAt)}</span>${stale ? '<span class="warn">· sync delayed</span>' : ""}`;
}

/* ---------- runs ---------- */
function query(offset) {
  const q = new URLSearchParams({ offset });
  if (state.filter !== "all") q.set("status", state.filter);
  if (state.repo) q.set("repo", state.repo);
  if (state.workflow) q.set("workflow", state.workflow);
  return q;
}
function sumHTML(s) {
  const w = s.week || {}, ok = w.success || 0, bad = w.failure || 0, run = w.active || 0, finished = ok + bad;
  const rate = finished ? Math.round((ok / finished) * 100) : null;
  const by = Object.fromEntries((s.days || []).map((d) => [d.d, d]));
  const keys = []; for (let i = 6; i >= 0; i--) keys.push(dayKey(Date.now() - i * 864e5));
  const max = Math.max(1, ...keys.map((k) => (by[k] ? by[k].n : 0)));
  const bars = keys.map((k, i) => {
    const d = by[k], n = d ? d.n : 0, other = n - (d ? (d.ok || 0) + (d.bad || 0) + (d.live || 0) : 0);
    const inner = n ? `<div style="height:${Math.max(6, (n / max) * 100)}%">${[["ok", d.ok], ["bad", d.bad], ["live", d.live], ["", other]]
      .map(([c, v]) => (v ? `<b class="${c}" style="flex:${v};${c ? "" : "background:var(--faint)"}"></b>` : "")).join("")}</div>` : '<div class="zero"></div>';
    return `<div class="bcol ${i === 6 ? "today" : ""}" title="${esc(dayLabel(k))}: ${n} runs"><div class="bar">${inner}</div><span>${DOW[new Date(k + "T00:00:00Z").getUTCDay()][0]}</span></div>`;
  }).join("");
  return `<section class="card sum fade"><div class="sum-top"><div><div class="big">${rate === null ? "–" : rate + "<small>%</small>"}</div>
    <div class="mut">pass rate · ${w.total || 0} runs in 7 days</div></div>
    <div class="nums"><span class="success"><i></i>${ok} passed</span><span class="failure"><i></i>${bad} failed</span><span class="active"><i></i>${run} running</span></div></div>
    <div class="bars">${bars}</div></section>`;
}
/** Repo dropdown with a search box. items: [{id, name, owner}], cur: selected id ("" or 0 = all). */
function repoPicker(items, cur, act, total) {
  const sel = items.find((i) => String(i.id) === String(cur));
  const row = (id, name, owner, on) => `<button class="ddi ${on ? "on" : ""}" data-act="${act}" data-id="${esc(String(id))}" data-q="${esc((owner + "/" + name).toLowerCase())}"><span class="grow">${esc(name)}<small>${esc(owner)}</small></span>${on ? ic("check") : ""}</button>`;
  return `<div class="dd"><button class="ddbtn ${sel ? "on" : ""}" data-act="dd" aria-haspopup="listbox">${ic("repo")}<span class="grow">${sel ? esc(sel.name) : "All repos"}</span>${total ? `<span class="n">${total}</span>` : ""}${ic("chev", "chev")}</button>
    <div class="ddp" hidden><div class="ddsearch">${ic("search")}<input class="ddq" type="search" placeholder="Search repos" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Search repos"></div>
    <div class="ddl">${row("", "All repos", "every repository", !sel)}${items.map((i) => row(i.id, i.name, i.owner, sel && sel.id === i.id)).join("")}<div class="ddnone" hidden>No repo matches</div></div></div></div>`;
}
function resPill(v) {
  if (!v) return "";
  const [st, c] = v.split("|");
  const [cls, txt] = st !== "completed" ? ["", st === "queued" ? "Queued" : "Running"] : c === "success" ? ["ok", "Passed"] : c === "cancelled" || c === "skipped" ? ["warn", c === "skipped" ? "Skipped" : "Cancelled"] : ["bad", "Failed"];
  return `<span class="pill ${cls}">${txt}</span>`;
}
function chipsHTML(s) {
  const w = s.week || {};
  const st = [["all", "All", 0], ["failure", "Failed", w.failure || 0], ["active", "Running", w.active || 0], ["success", "Passed", 0]];
  const repos = (s.repos || []).filter((r) => r.last_run);
  const scoped = state.workflow ? `<button class="chip sm on" data-act="clearwf">${esc(state.wfName || "Workflow")} ${ic("x")}</button>` : "";
  return `<div class="chips">${st.map(([k, n, c]) => `<button class="chip ${state.filter === k ? "on" : ""}" data-act="filter" data-id="${k}">${n}${c ? `<span class="n">${c}</span>` : ""}</button>`).join("")}</div>
    ${repos.length > 1 ? `<div class="chips pick">${repoPicker(repos.map((r) => ({ id: r.id, name: r.full_name.split("/")[1], owner: r.full_name.split("/")[0] })), state.workflow ? 0 : state.repo, "repo")}${scoped}</div>` : scoped ? `<div class="chips">${scoped}</div>` : ""}`;
}
function runItem(r) {
  const k = kind(r), d = k === "active" ? dur(r.started_at || r.created_at, new Date()) : dur(r.started_at || r.created_at, r.updated_at);
  const title = r.title && r.title !== r.workflow && r.title !== r.name ? r.title : "";
  return `<a class="card row" href="#run/${r.id}">${sicon(k)}<div class="grow"><div class="t1">${esc(r.workflow || r.name)}${r.attempt > 1 ? ` <span class="pill">#${r.attempt}</span>` : ""}</div>
    ${title ? `<div class="t2">${esc(title)}</div>` : ""}<div class="t3">${esc(r.repo.split("/")[1])} · ${esc(r.branch || "–")} · ${esc(evLabel(r.event))}</div></div>
    <div class="right"><div class="a">${hm(r.created_at)}</div><div class="b">${k === "active" ? "running " : ""}${esc(d)}</div></div></a>`;
}
function renderList() {
  const el = $("#list"); if (!el) return;
  if (!state.list.length) {
    const none = !(state.summary && state.summary.repos && state.summary.repos.length);
    el.innerHTML = none ? empty("box", "No repositories yet", "Install the GitHub App on your repos, then open Status and tap Sync now.")
      : empty("runs", "No runs match", "Try another filter.", '<div class="btns"><button class="btn" data-act="reset">Clear filters</button></div>');
    return;
  }
  let out = "", last = "";
  for (const r of state.list) {
    const key = dayKey(r.created_at);
    if (key !== last) { out += `<div class="day"><span>${esc(dayLabel(key))}</span></div>`; last = key; }
    out += runItem(r);
  }
  el.innerHTML = out;
}
async function loadMore() {
  if (state.loading || state.done || state.mounted !== "runs") return;
  state.loading = true;
  try {
    const more = await api("/runs?" + query(state.list.length));
    state.list = state.list.concat(more); state.done = more.length < 30; renderList();
    requestAnimationFrame(() => { const s = $("#sentinel"); if (s && !state.done && s.getBoundingClientRect().top < innerHeight + 600) loadMore(); });
  } catch (e) { toast(e.message); } finally { state.loading = false; }
}
async function reloadRuns() {
  const my = ++state.seq;
  $("#list").innerHTML = skeleton(4); $("#chipwrap").innerHTML = chipsHTML(state.summary || {});
  const list = await api("/runs?" + query(0));
  if (my !== state.seq) return;
  state.list = list; state.done = list.length < 30; renderList();
  $("#chipwrap").innerHTML = chipsHTML(state.summary || {});
}
async function showRuns(fresh) {
  const my = ++state.seq;
  if (fresh) {
    view.innerHTML = `<div id="sumwrap"></div><div id="chipwrap"></div><div id="list">${skeleton(6)}</div><div id="sentinel" class="more"></div>`;
    state.mounted = "runs"; scrollTo(0, 0);
    if (state.io) state.io.disconnect();
    state.io = new IntersectionObserver((e) => e[0].isIntersecting && loadMore(), { rootMargin: "600px" });
    state.io.observe($("#sentinel"));
  }
  const [s, list] = await Promise.all([api("/summary"), api("/runs?" + query(0))]);
  if (my !== state.seq) return;
  state.summary = s; state.tz = s.tz; state.list = list; state.done = list.length < 30; state.fetchedAt = Date.now();
  $("#sumwrap").innerHTML = sumHTML(s); if (!ddOpen()) $("#chipwrap").innerHTML = chipsHTML(s); renderList(); updateSub();
}

/* ---------- workflows ---------- */
const strip = (w, cls = "") => `<div class="strip ${cls}">${[...w.history].reverse().map((h) => `<i class="${kind(h)}" title="${esc(label(h))} · ${esc(ago(h.created_at))}"></i>`).join("") || '<i class="none"></i>'.repeat(6)}</div>`;
function wfCard(w) {
  const last = w.history[0], k = last ? kind(last) : "none", file = wfFile(w) || w.path.split("/").pop();
  return `<div class="card row" data-act="wf" data-id="${w.id}" role="button" tabindex="0">${sicon(k)}
    <div class="grow"><div class="t1">${esc(w.name)}${w.state !== "active" ? ' <span class="pill">off</span>' : ""}</div>
    <div class="t3">${esc(file)} · ${last ? esc(ago(last.created_at)) : "no runs yet"}</div>${strip(w)}</div>
    <a class="bolt${w.dispatch === 0 ? " dim" : ""}" href="${esc(triggerUrl(w))}" target="_blank" rel="noopener" aria-label="Open ${esc(w.name)} on GitHub"${w.dispatch === 0 ? ' title="Can\'t be started by hand: no workflow_dispatch"' : ""}>${ic("bolt")}</a></div>`;
}
async function showWorkflows(fresh) {
  const my = ++state.seq;
  if (fresh) { view.innerHTML = skeleton(5); state.mounted = "workflows"; scrollTo(0, 0); }
  const list = await api("/workflows");
  if (my !== state.seq) return;
  state.wf = list; state.fetchedAt = Date.now();
  if (!list.length) { view.innerHTML = empty("flows", "No workflows yet", "Workflows from repos the GitHub App can see will appear here."); updateSub(); return; }
  renderWf();
}
const ddOpen = () => !!document.querySelector(".ddp:not([hidden])");
function renderWf() {
  if (ddOpen()) return; // don't yank the list away while someone is searching
  const list = state.wf, repos = [...new Set(list.map((w) => w.repo))];
  if (state.wfRepo && !repos.includes(state.wfRepo)) state.wfRepo = "";
  const shown = state.wfRepo ? list.filter((w) => w.repo === state.wfRepo) : list;
  const chips = repos.length > 1 ? `<div class="chips pick">${repoPicker(repos.map((r) => ({ id: r, name: r.split("/")[1], owner: r.split("/")[0] })), state.wfRepo, "wfrepo", list.length)}</div>` : "";
  let out = chips, cur = "";
  for (const w of shown) {
    if (w.repo !== cur) { cur = w.repo; const n = shown.filter((x) => x.repo === cur).length; out += `<div class="rg"><span>${esc(cur)}</span><span>${n} workflow${n > 1 ? "s" : ""}</span></div>`; }
    out += wfCard(w);
  }
  view.innerHTML = out; updateSub();
}
async function wfSheet(id) {
  if (!state.wf.length) { try { state.wf = await api("/workflows"); } catch { /* handled below */ } }
  const w = state.wf.find((x) => x.id === id);
  if (!w) { openSheet(`<div class="grab"></div>${empty("alert", "Workflow not found", "It may have been removed.")}`); return; }
  const last = w.history[0], k = last ? kind(last) : "none", file = wfFile(w);
  state.sheetWf = w.id;
  openSheet(`<div class="grab"></div><div class="head">${sicon(k, "lg")}<div class="grow"><h2>${esc(w.name)}</h2><p>${esc(w.repo)}</p></div></div>
    <h3>Last ${w.history.length} runs</h3>${strip(w, "lg")}
    <div class="facts"><div class="fact"><small>Last run</small><b>${last ? esc(ago(last.created_at)) : "never"}</b></div>
      <div class="fact"><small>Result</small><b>${last ? esc(label(last)) : "–"}</b></div>
      <div class="fact"><small>File</small><b>${esc(file || w.path)}</b></div><div class="fact"><small>Branch</small><b>${esc(w.default_branch)}</b></div></div>
    <div id="wfact"><button class="btn pri" disabled>${ic("bolt")} Checking…</button></div>
    <div class="btns"><button class="btn" data-act="wfruns" data-id="${w.id}" data-name="${esc(w.name)}">${ic("runs")} See its runs here</button>
      ${file ? `<a class="btn" href="https://github.com/${esc(w.repo)}/blob/${encodeURIComponent(w.default_branch)}/${esc(w.path)}" target="_blank" rel="noopener">${ic("file")} View workflow file</a>` : ""}</div>`);
  wfAction(w);
}
async function wfAction(w) {
  let i;
  try { i = await api(`/workflows/${w.id}/info`); } catch (e) { i = { dispatch: false, crons: [], reason: e.message }; }
  const box = $("#wfact"); if (!box || state.sheetWf !== w.id) return;
  const cron = i.crons.length ? `<h3>Set in the workflow file <span class="t3">UTC, run by GitHub</span></h3>${i.crons.map((c) => `<div class="srow"><div class="grow">${cronLine(c, 1)}</div></div>`).join("")}` : "";
  box.innerHTML = i.dispatch
    ? `<div class="btns"><button class="btn pri" data-act="dispatch" data-id="${w.id}">${ic("bolt")} Run now on ${esc(i.ref)}</button></div>${cron}<div id="wfsched"></div>`
    : `<div class="btns"><a class="btn pri" href="${esc(triggerUrl(w))}" target="_blank" rel="noopener">${ic("bolt")} Open on GitHub</a></div><div class="hint">${esc(i.reason)}</div>${cron}`;
  if (i.dispatch) loadSched(w.id);
}
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const schedForm = (id) => `<div class="sform">
  <select id="smode" aria-label="How often"><option value="min">Every few minutes</option><option value="hour">Every few hours</option><option value="day">Every day</option><option value="week">Every week</option><option value="adv">Advanced (cron)</option></select>
  <div id="sfields" class="sfields"></div><div id="sprev" class="sprev hint"></div>
  <button class="btn pri" data-act="schedadd" data-id="${id}">${ic("clock")} Add schedule</button></div>`;
function sFields() {
  const m = $("#smode").value, box = $("#sfields");
  box.innerHTML = m === "min" ? `<label>Every <input id="sn" type="number" min="1" max="59" value="30" inputmode="numeric"> minutes</label>`
    : m === "hour" ? `<label>Every <input id="sn" type="number" min="1" max="23" value="6" inputmode="numeric"> hours</label>`
    : m === "day" ? `<label>At <input id="st" type="time" value="09:00"></label>`
    : m === "week" ? `<label><select id="sd">${DAYS.map((d, i) => `<option value="${i}" ${i === 1 ? "selected" : ""}>${d}</option>`).join("")}</select> at <input id="st" type="time" value="09:00"></label>`
    : `<input id="sc" placeholder="minute hour day month weekday" value="*/30 * * * *" autocapitalize="off" spellcheck="false"><div class="hint">Five fields. <code>1 * * * *</code> is minute 1 of every hour; <code>*/1 * * * *</code> is every minute.</div>`;
  sPreview();
}
function sCron() {
  const m = $("#smode").value, n = Math.max(1, Number(($("#sn") || {}).value) || 1), [h, mi] = ((($("#st") || {}).value) || "09:00").split(":").map(Number);
  return m === "min" ? (n === 1 ? "* * * * *" : `*/${n} * * * *`) : m === "hour" ? (n === 1 ? "0 * * * *" : `0 */${n} * * *`)
    : m === "day" ? `${mi} ${h} * * *` : m === "week" ? `${mi} ${h} * * ${$("#sd").value}` : $("#sc").value.trim();
}
let sTimer = 0;
function sPreview() {
  clearTimeout(sTimer);
  sTimer = setTimeout(async () => {
    const p = $("#sprev"); if (!p) return;
    try { const r = await api("/schedules/preview?cron=" + encodeURIComponent(sCron())); if ($("#sprev") !== p) return;
      p.className = "sprev hint"; p.innerHTML = `Runs next at <b>${r.next.map((t) => esc(stamp(t))).join("</b>, <b>")}</b>${r.note ? `<div class="warn">${esc(r.note)}</div>` : ""}`;
    } catch (e) { p.className = "sprev hint bad"; p.textContent = e.message; }
  }, 250);
}
async function loadSched(id) {
  const box = $("#wfsched"); if (!box) return;
  let rows = [];
  try { rows = await api(`/schedules?workflow=${id}`); } catch (e) { box.innerHTML = `<div class="hint">${esc(e.message)}</div>`; return; }
  if (state.sheetWf !== id) return;
  box.innerHTML = `<h3>Dashboard schedules</h3>` + (rows.length ? rows.map((s) => `<div class="srow ${s.enabled ? "" : "off"}">
      <div class="grow">${cronLine(s.cron)}<div class="t3">${s.enabled ? "next " + stamp(s.next_run) : "paused"}${s.last_run ? " · last " + stamp(s.last_run) : ""}</div>${s.last_error ? `<div class="t3 bad">${esc(s.last_error)}</div>` : ""}</div>
      <button class="mini" data-act="schedtoggle" data-id="${s.id}" data-on="${s.enabled ? 0 : 1}" data-wf="${id}">${s.enabled ? "Pause" : "Resume"}</button>
      <button class="mini" data-act="scheddel" data-id="${s.id}" data-wf="${id}" aria-label="Delete schedule">${ic("x")}</button></div>`).join("") : `<div class="hint">No schedules yet. Times are in your timezone.</div>`)
    + schedForm(id);
  sFields();
}
document.addEventListener("change", (e) => { if (e.target.id === "smode") sFields(); else if (e.target.closest("#sfields")) sPreview(); });
document.addEventListener("input", (e) => { if (e.target.closest("#sfields")) sPreview(); });
async function schedCall(fn, id) { try { await fn(); loadSched(id); } catch (e) { toast(e.message); } }
async function dispatchWf(id, btn) {
  if (btn.disabled) return; btn.disabled = true; const t = btn.innerHTML; btn.innerHTML = `${ic("bolt")} Starting…`;
  try {
    await api(`/workflows/${id}/dispatch`, { method: "POST", body: {} });
    toast("Started. It will show up in Runs in a few seconds");
    setTimeout(() => refreshNow({ quiet: true }), 5000);
  } catch (e) { toast(e.message); }
  btn.disabled = false; btn.innerHTML = t;
}

/* ---------- run detail ---------- */
const jobKind = (j) => (j.status !== "completed" ? "active" : j.conclusion === "success" ? "success" : FAIL.has(j.conclusion) ? "failure" : j.conclusion === "cancelled" ? "cancelled" : "skipped");
function jobHTML(j) {
  const k = jobKind(j), step = k === "failure" ? ((j.steps || []).find((s) => FAIL.has(s.conclusion)) || {}).name : "";
  const d = j.started_at && j.completed_at ? dur(j.started_at, j.completed_at) : "";
  return `<div class="job" id="job-${j.id}"><button data-act="job" data-id="${j.id}">${sicon(k, "sm")}<div class="grow"><div class="t1">${esc(j.name)}</div>
    ${step ? `<div class="why">failed at: ${esc(step)}</div>` : `<div class="t3">${esc(k === "active" ? j.status : j.conclusion || "")}${d ? " · " + d : ""}</div>`}</div>${ic("chev", "chev")}</button>
    <div class="logwrap" id="log-${j.id}"></div></div>`;
}
async function runSheet(id) {
  state.sheetRun = id;
  openSheet(`<div class="grab"></div>${skeleton(3)}`);
  try {
    const { run: r, jobs, jobsError } = await api("/runs/" + id);
    if (state.sheetRun !== id) return;
    const k = kind(r), live = k === "active", started = r.started_at || r.created_at, title = r.title && r.title !== r.workflow && r.title !== r.name ? r.title : "";
    sec.innerHTML = `<div class="grab"></div><div class="head">${sicon(k, "lg")}<div class="grow"><h2>${esc(r.workflow || r.name)}</h2>${title ? `<p>${esc(title)}</p>` : ""}</div></div>
      <div class="pills"><span class="pill">${ic(r.private ? "lock" : "repo")}${esc(r.repo)}</span><span class="pill">${ic("branch")}${esc(r.branch || "–")}</span>
        <span class="pill">${esc(evLabel(r.event))}</span>${r.attempt > 1 ? `<span class="pill">attempt ${r.attempt}</span>` : ""}</div>
      <div class="facts"><div class="fact"><small>Result</small><b class="${k}" style="color:var(--c)">${esc(label(r))}</b></div>
        <div class="fact"><small>Duration</small><b>${live ? esc(dur(started, new Date())) + " so far" : esc(dur(started, r.updated_at)) || "–"}</b></div>
        <div class="fact"><small>Started</small><b>${esc(stamp(started))}</b></div><div class="fact"><small>${live ? "Updated" : "Finished"}</small><b>${esc(stamp(r.updated_at))}</b></div></div>
      <div class="btns"><a class="btn pri" href="${safeUrl(r.url)}" target="_blank" rel="noopener">${ic("ext")} Open on GitHub</a>
        ${r.archived_path ? `<button class="btn" data-act="arch" data-id="${id}">${ic("box")} Archived full log</button>` : ""}
        <button class="btn" data-act="wfruns" data-id="${r.workflow_id}" data-name="${esc(r.workflow || r.name)}">${ic("runs")} All runs of this workflow</button></div>
      <div class="hint">Re-run or cancel from GitHub.</div><div id="archbox"></div>
      <h3>Jobs</h3>${jobsError ? `<div class="err" style="margin:0 2px 8px">${esc(jobsError)}</div>` : ""}${jobs.map(jobHTML).join("") || (jobsError ? "" : '<div class="t3">No job details.</div>')}`;
  } catch (e) { if (state.sheetRun === id) sec.innerHTML = `<div class="grab"></div>${empty("alert", "Couldn't load this run", e.message)}`; }
}
const TS = /^\d{4}-\d\d-\d\dT[\d:.]+Z ?/;
function renderLog(box, raw, key) {
  state.logs[key] = raw.replace(/\x1b\[[0-9;]*m/g, "").replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/gm, "");
  let lines = raw.replace(/\x1b\[[0-9;]*m/g, "").split("\n");
  const hidden = Math.max(0, lines.length - 4000); if (hidden) lines = lines.slice(-4000);
  const frag = document.createDocumentFragment();
  const add = (cls, text) => { const s = document.createElement("span"); s.className = "ln " + cls; s.textContent = text || " "; frag.append(s); };
  if (hidden) add("n", `… ${hidden} earlier lines hidden (Copy has the full text)`);
  for (let l of lines) {
    l = l.replace(TS, "");
    if (l.startsWith("##[endgroup]")) continue;
    if (l.startsWith("##[error]")) add("e", l.slice(9));
    else if (l.startsWith("##[warning]")) add("w", l.slice(11));
    else if (l.startsWith("##[group]")) add("g", l.slice(9));
    else if (l.startsWith("=====")) add("g", l);
    else add("", l.replace(/^##\[command\]/, "$ "));
  }
  box.innerHTML = `<div class="tools"><button class="tool" data-act="jumperr">${ic("alert")} Errors</button><button class="tool" data-act="copylog" data-id="${key}">${ic("copy")} Copy</button>
    <button class="tool" data-act="logtop">${ic("up")} Top</button><button class="tool" data-act="logend">${ic("down")} End</button></div><div class="log"></div>`;
  const log = $(".log", box); log.append(frag);
  const first = $(".ln.e", log); log.scrollTop = first ? Math.max(0, first.offsetTop - 60) : log.scrollHeight;
}
async function toggleJob(id) {
  const el = $("#job-" + id), box = $("#log-" + id);
  el.classList.toggle("open");
  if (!el.classList.contains("open") || box.dataset.loaded) return;
  box.dataset.loaded = "1"; box.innerHTML = '<div class="t3">Loading log…</div>';
  try { renderLog(box, await fetchText(`/api/runs/${state.sheetRun}/jobs/${id}/logs`), "j" + id); }
  catch (e) { box.dataset.loaded = ""; box.innerHTML = `<div class="err">${esc(e.message)}</div><div class="t3" style="margin-top:4px">GitHub keeps logs for a limited time, and running jobs have none yet.</div>`; }
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); } catch {
    const a = document.createElement("textarea"); a.value = t; a.style.cssText = "position:fixed;opacity:0"; document.body.append(a); a.select(); document.execCommand("copy"); a.remove();
  }
  toast("Copied");
}

/* ---------- status ---------- */
/** Plain-English reading of common cron shapes; "" when it isn't one we can say simply. */
function cronWords(expr) {
  const f = expr.trim().split(/\s+/); if (f.length !== 5) return "";
  const [mi, h, dom, mon, dow] = f, n = (x) => /^\d+$/.test(x);
  const t = (H, M) => `${H % 12 || 12}:${String(M).padStart(2, "0")} ${H >= 12 ? "pm" : "am"}`;
  const step = /^\*\/(\d+)$/;
  if (dom !== "*" || mon !== "*") return "";
  if (h === "*" && dow === "*") {
    if (mi === "*") return "Every minute";
    if (step.test(mi)) return `Every ${mi.match(step)[1]} minutes`;
    if (n(mi)) return `Every hour at :${mi.padStart(2, "0")}`;
  }
  if (dow === "*" && n(mi)) {
    if (step.test(h)) { const k = Number(h.match(step)[1]); return k === 1 ? `Every hour at :${mi.padStart(2, "0")}` : `Every ${k} hours at :${mi.padStart(2, "0")}`; }
    if (n(h)) return `Every day at ${t(Number(h), Number(mi))}`;
  }
  if (n(dow) && n(mi) && n(h)) return `Every ${DAYS[Number(dow) % 7]} at ${t(Number(h), Number(mi))}`;
  return "";
}
const cronLine = (c, utc) => { const w = cronWords(c) + (utc && /[ap]m$/.test(cronWords(c)) ? " UTC" : ""); return `<code>${esc(c)}</code>${w ? `<div class="words">${esc(w)}</div>` : ""}`; };
async function showSchedules(fresh) {
  const my = ++state.seq;
  if (fresh) { view.innerHTML = skeleton(3); state.mounted = "schedules"; scrollTo(0, 0); }
  const [o, s] = await Promise.all([api("/schedules/overview"), state.summary ? Promise.resolve(state.summary) : api("/summary")]);
  if (my !== state.seq) return;
  state.summary = s; state.tz = s.tz; state.fetchedAt = Date.now();
  const man = o.managed.map((x) => `<div class="srow ${x.enabled ? "" : "off"}">
      <div class="grow" data-act="wf" data-id="${x.workflow_id}"><b class="nm">${esc(x.workflow)}</b><div class="t3">${esc(x.repo)}</div>${cronLine(x.cron)}
        <div class="t3">${x.enabled ? "next " + stamp(x.next_run) : "paused"}${x.last_run ? " · last " + stamp(x.last_run) : ""}</div>${x.last_result ? `<div style="margin-top:5px">${resPill(x.last_result)} <span class="t3">latest run</span></div>` : ""}${x.last_error ? `<div class="t3 bad">${esc(x.last_error)}</div>` : ""}</div>
      <button class="mini" data-act="stoggle" data-id="${x.id}" data-on="${x.enabled ? 0 : 1}">${x.enabled ? "Pause" : "Resume"}</button>
      <button class="mini" data-act="sdel" data-id="${x.id}" aria-label="Delete schedule">${ic("x")}</button></div>`).join("");
  const fil = o.files.map((x) => `<div class="srow" data-act="wf" data-id="${x.id}"><div class="grow"><b class="nm">${esc(x.name)}</b><div class="t3">${esc(x.repo)}</div>
      <div>${x.crons.map((c) => cronLine(c, 1)).join("")}</div><div class="t3">${x.last_run ? "last run " + esc(ago(x.last_run)) : "no runs yet"} ${resPill(x.last_result)}</div></div>${ic("chev")}</div>`).join("");
  view.innerHTML = `<h3 class="first">Run by this dashboard</h3>${man || `<div class="hint">Nothing yet. Open a workflow that supports Run now and add a schedule.</div>`}
    <h3>Set in workflow files <span class="t3">UTC, run by GitHub</span></h3>${fil || `<div class="hint">No cron schedules found in your workflow files yet. They are checked in the background, a few per minute.</div>`}`;
  updateSub();
}
const repoLine = (r) => `<div class="kv"><span class="grow t1">${esc(r.full_name.split("/")[1])}</span>
  <span class="v" style="font-weight:500;color:var(--faint)">${r.backfill_page ? "importing · " : ""}${r.wf} wf · ${r.last_run ? esc(ago(r.last_run)) : "no runs"}${r.private ? " · " + ic("lock") : ""}</span></div>`;
function repoGroups(repos) {
  if (!repos.length) return '<div class="t3">None yet. Install the GitHub App, then tap Sync now.</div>';
  const act = repos.filter((r) => r.last_run), idle = repos.filter((r) => !r.last_run);
  const open = state.grpOpen || (state.grpOpen = {});
  const grp = (k, label, list) => list.length ? `<details class="grp" data-k="${k}" ${open[k] ? "open" : ""}><summary>${label} · ${list.length}</summary>${list.map(repoLine).join("")}</details>` : "";
  return grp("act", "With runs", act) + grp("idle", "No runs yet", idle);
}
async function showStatus(fresh) {
  const my = ++state.seq;
  if (fresh) { view.innerHTML = skeleton(4); state.mounted = "status"; scrollTo(0, 0); }
  const s = await api("/summary");
  if (my !== state.seq) return;
  state.summary = s; state.tz = s.tz; state.fetchedAt = Date.now();
  const row = (name, color, text) => `<div class="kv"><span>${name}</span><span class="v ${color}"><i class="dot"></i>${text}</span></div>`;
  const wh = s.webhookLast, pl = s.pollLast, plOk = pl && Date.now() - pl < 3 * 60e3;
  view.innerHTML = `<section class="card"><h2>Live updates</h2>
      ${row("Webhooks", wh ? "success" : "failure", wh ? "last " + esc(ago(wh)) : "never received")}
      ${row("Polling", plOk ? "success" : "active", pl ? "checked " + esc(ago(pl)) : "not yet")}
      ${wh ? "" : `<div class="help"><b>No webhook has arrived.</b> The dashboard still updates by polling, but webhooks make it instant. In your GitHub App open
        <b>Advanced → Recent deliveries</b>: a red 401 means the webhook secret differs from the Worker's, and an empty list means the webhook URL is wrong or the
        <b>Workflow run</b> event isn't ticked.</div>`}</section>
    <section class="card"><h2>Repositories · ${s.repos.length}</h2>${repoGroups(s.repos)}</section>
    <section class="card"><h2>Setup</h2>${row("Failure alerts", s.alerts ? "success" : "none", s.alerts ? "on" : "off")}${row("Log archive", s.archive ? "success" : "none", s.archive ? "on" : "off")}</section>
    <div class="btns"><button class="btn pri" data-act="sync">${ic("refresh")} Sync now</button><button class="btn" data-act="resync">${ic("clock")} Re-import history</button>
      <button class="btn bad" data-act="signout">${ic("out")} Sign out</button></div>
    <div class="hint" style="margin-top:18px">Font: Noto Sans (SIL OFL)</div>`;
  updateSub();
}

/* ---------- sheet ---------- */
const sheetOpen = () => sheet.classList.contains("open");
const scrim = $(".scrim", sheet);
function openSheet(html) {
  sec.innerHTML = html; sec.scrollTop = 0;
  if (sheetOpen()) return;
  sec.style.transform = sec.style.transition = scrim.style.opacity = "";
  sec.getBoundingClientRect(); // commit the off-screen start position before animating
  document.body.classList.add("sheet-open");
  sheet.classList.add("open");
}
function hideSheet() {
  if (!sheetOpen()) return;
  sheet.classList.remove("open"); document.body.classList.remove("sheet-open"); state.sheetRun = 0;
  sec.style.transform = sec.style.transition = scrim.style.opacity = "";
}
function closeSheet() {
  if (/^#(run|wf)\//.test(location.hash)) {
    if (state.inApp) history.back(); else { history.replaceState(null, "", "#" + (state.tab || "runs")); hideSheet(); }
  } else hideSheet();
}
/* Drag to dismiss: follows the finger via rAF (transform + scrim only), flick or >30% closes. */
let g = null, raf = 0;
const paint = () => { raf = 0; if (!g) return; sec.style.transform = `translate3d(0,${g.dy}px,0)`; scrim.style.opacity = String(Math.max(0, 1 - g.dy / (sec.offsetHeight * 1.1))); };
sec.addEventListener("touchstart", (e) => { g = { y: e.touches[0].clientY, t: performance.now(), dy: 0, on: false, v: 0, ly: e.touches[0].clientY, lt: performance.now() }; }, { passive: true });
sec.addEventListener("touchmove", (e) => {
  if (!g) return;
  const y = e.touches[0].clientY, now = performance.now(), d = y - g.y;
  if (!g.on) { if (d > 6 && sec.scrollTop <= 0) { g.on = true; g.y = y; sec.style.transition = "none"; scrim.style.transition = "none"; } else return; }
  if (e.cancelable) e.preventDefault();
  g.dy = Math.max(0, y - g.y) ; g.v = (y - g.ly) / Math.max(1, now - g.lt); g.ly = y; g.lt = now;
  if (!raf) raf = requestAnimationFrame(paint);
}, { passive: false });
const endDrag = () => {
  if (!g) return; const s = g; g = null; if (!s.on) return;
  cancelAnimationFrame(raf); raf = 0;
  sec.style.transition = scrim.style.transition = "";
  if (s.dy > sec.offsetHeight * 0.3 || s.v > 0.6) { sec.style.transform = "translate3d(0,100%,0)"; scrim.style.opacity = "0"; closeSheet(); }
  else { sec.style.transform = ""; scrim.style.opacity = ""; }
};
sec.addEventListener("touchend", endDrag); sec.addEventListener("touchcancel", endDrag);

/* ---------- routing, refresh ---------- */
async function show(tab) {
  const fresh = state.mounted !== tab;
  setTab(tab);
  if (tab === "runs") await showRuns(fresh); else if (tab === "workflows") await showWorkflows(fresh); else if (tab === "schedules") await showSchedules(fresh); else await showStatus(fresh);
}
async function route() {
  const [name, arg] = (location.hash.slice(1) || "runs").split("/");
  try {
    if (name === "run" || name === "wf") { if (!state.mounted) await show("runs"); return name === "run" ? runSheet(Number(arg)) : wfSheet(Number(arg)); }
    hideSheet();
    await show(["runs", "workflows", "schedules", "status"].includes(name) ? name : "runs");
  } catch (e) {
    if (e.message !== "signing in") view.innerHTML = empty("alert", "Couldn't load", e.message, '<div class="btns"><button class="btn" data-act="retry">Try again</button></div>');
  }
}
/** Ask GitHub for new runs right now, then reload what's on screen. */
async function refreshNow(opts = {}) {
  if (state.busy) return; state.busy = true;
  const b = $("#refresh"); b.classList.add("spin");
  try {
    const [r] = await Promise.all([api("/refresh", { method: "POST", body: { full: !!opts.full } }), sleep(650)]);
    await route();
    if (!opts.quiet) toast(r.changed ? `${r.changed} repo${r.changed > 1 ? "s" : ""} had new activity` : "Already up to date");
  } catch (e) { if (e.message !== "signing in" && !opts.quiet) toast(e.message); }
  finally { state.busy = false; b.classList.remove("spin"); }
}

function toggleDd(dd, force) {
  const p = $(".ddp", dd), open = force ?? p.hidden;
  document.querySelectorAll(".ddp").forEach((x) => { if (x !== p) x.hidden = true; });
  p.hidden = !open; dd.classList.toggle("open", open);
  if (open) { const q = $(".ddq", p); q.value = ""; filterDd(p, ""); setTimeout(() => q.focus({ preventScroll: true }), 30); const on = $(".ddi.on", p); if (on) on.scrollIntoView({ block: "nearest" }); }
}
function filterDd(p, v) {
  v = v.trim().toLowerCase(); let n = 0;
  p.querySelectorAll(".ddi").forEach((b) => { const hit = !v || b.dataset.q.includes(v); b.hidden = !hit; if (hit) n++; });
  $(".ddnone", p).hidden = n > 0;
}
document.addEventListener("input", (e) => { if (e.target.classList.contains("ddq")) filterDd(e.target.closest(".ddp"), e.target.value); });
document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".dd")) document.querySelectorAll(".ddp:not([hidden])").forEach((p) => toggleDd(p.closest(".dd"), false)); });
document.addEventListener("toggle", (e) => { const d = e.target; if (d.classList && d.classList.contains("grp")) (state.grpOpen || (state.grpOpen = {}))[d.dataset.k] = d.open; }, true);
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[href]");
  if (a && !a.dataset.act) return; // real links (tabs, run rows, GitHub) just navigate
  const t = e.target.closest("[data-act]"); if (!t) return;
  const { act, id } = t.dataset;
  if (act === "dd") { toggleDd(t.closest(".dd")); return; }
  if (act === "close") closeSheet();
  else if (act === "filter") { state.filter = id; reloadRuns(); }
  else if (act === "repo") { state.repo = Number(id); state.workflow = 0; reloadRuns(); }
  else if (act === "clearwf") { state.workflow = 0; reloadRuns(); }
  else if (act === "reset") { state.filter = "all"; state.repo = 0; state.workflow = 0; reloadRuns(); }
  else if (act === "wfrepo") { state.wfRepo = id; toggleDd(t.closest(".dd"), false); renderWf(); scrollTo(0, 0); }
  else if (act === "wf") location.hash = "#wf/" + id;
  else if (act === "wfruns") { state.workflow = Number(id); state.wfName = t.dataset.name || ""; state.repo = 0; state.filter = "all"; state.mounted = ""; hideSheet(); location.hash = "#runs"; }
  else if (act === "dispatch") dispatchWf(id, t);
  else if (act === "stoggle") { api(`/schedules/${id}`, { method: "PATCH", body: { enabled: t.dataset.on === "1" } }).then(() => showSchedules(false)).catch((e) => toast(e.message)); }
  else if (act === "sdel") { api(`/schedules/${id}`, { method: "DELETE" }).then(() => showSchedules(false)).catch((e) => toast(e.message)); }
  else if (act === "schedadd") { const v = sCron(); schedCall(() => api("/schedules", { method: "POST", body: { workflow_id: Number(id), cron: v } }), Number(id)); }
  else if (act === "schedtoggle") schedCall(() => api(`/schedules/${id}`, { method: "PATCH", body: { enabled: t.dataset.on === "1" } }), Number(t.dataset.wf));
  else if (act === "scheddel") schedCall(() => api(`/schedules/${id}`, { method: "DELETE" }), Number(t.dataset.wf));
  else if (act === "job") toggleJob(id);
  else if (act === "arch") {
    const box = $("#archbox"); box.innerHTML = '<div class="t3" style="margin-top:12px">Loading archived log…</div>';
    fetchText(`/api/runs/${id}/archive`).then((txt) => { box.innerHTML = '<h3>Archived log</h3><div id="archlog"></div>'; renderLog($("#archlog"), txt, "a" + id); })
      .catch((x) => { box.innerHTML = `<div class="err" style="margin-top:12px">${esc(x.message)}</div>`; });
  } else if (act === "jumperr") {
    const log = $(".log", t.closest(".logwrap")), errs = $$(".ln.e", log);
    if (!errs.length) return toast("No errors in this log");
    const i = ((Number(log.dataset.ei) || 0) + (log.dataset.ei === undefined ? 0 : 1)) % errs.length; log.dataset.ei = i;
    log.scrollTop = Math.max(0, errs[i].offsetTop - 60); errs[i].classList.add("flash"); setTimeout(() => errs[i].classList.remove("flash"), 900);
  } else if (act === "logtop") $(".log", t.closest(".logwrap")).scrollTop = 0;
  else if (act === "logend") { const l = $(".log", t.closest(".logwrap")); l.scrollTop = l.scrollHeight; }
  else if (act === "copylog") copyText(state.logs[id] || "");
  else if (act === "sync") refreshNow({ full: true });
  else if (act === "resync") { if (confirm("Re-import run history for every repo? It happens in the background over a few minutes.")) api("/resync", { method: "POST" }).then(() => { toast("Re-importing history…"); route(); }).catch((x) => toast(x.message)); }
  else if (act === "signout") fetch("/auth/logout", { method: "POST" }).then(() => { location.href = "/auth/login"; });
  else if (act === "retry") route();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { const o = document.querySelector(".ddp:not([hidden])"); if (o) toggleDd(o.closest(".dd"), false); else if (sheetOpen()) closeSheet(); }
  if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches("[role=button]")) { e.preventDefault(); e.target.click(); }
});
$("#refresh").addEventListener("click", () => refreshNow());
window.addEventListener("hashchange", () => { state.inApp = true; route(); });

// Keep things fresh: quiet reload every 45s while you're looking at the top of the page,
// and a real "check GitHub" whenever the app comes back to the foreground after a while.
setInterval(() => { if (!document.hidden && !sheetOpen() && scrollY < 60 && !state.busy) route(); }, 45000);
setInterval(updateSub, 15000);
document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - state.fetchedAt > 60000) refreshNow({ quiet: true }); });

route().then(() => refreshNow({ quiet: true }));
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
$("#tabs").addEventListener("click", (e) => {
  const a = e.target.closest("a[data-t]"); if (!a) return;
  a.classList.remove("pop"); void a.offsetWidth; a.classList.add("pop");
});
