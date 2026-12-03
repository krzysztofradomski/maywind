// Dashboard Worker: read-only HTML reports, and the MCP server at /mcp.
// Auth: ADMIN_TOKEN as a Bearer token (MCP clients) or as the Basic-auth password (browsers, any username).
import { listProjects } from "./db.ts";
import { handleMcp } from "./mcp.ts";
import { loadReport, type Filter } from "./report.ts";

type Row = Record<string, unknown>;

async function authorized(req: Request, token: string): Promise<boolean> {
  const header = req.headers.get("authorization") ?? "";
  let given: string;
  if (header.startsWith("Bearer ")) given = header.slice(7);
  else if (header.startsWith("Basic ")) {
    try { given = atob(header.slice(6)).split(":").slice(1).join(":"); } catch { return false; }
  } else return false;
  if (!token) return false;
  // Compare fixed-length digests in constant time.
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([given, token].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (v: unknown) => Number(v ?? 0).toLocaleString("en-US");
const pct = (part: unknown, whole: unknown) => (Number(whole) ? `${Math.round((Number(part) / Number(whole)) * 100)}%` : "—");
const mins = (ms: unknown) => {
  const s = Math.round(Number(ms ?? 0) / 1000);
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
};

function bars(rows: readonly Row[], label: string, valueKey: string, fmt = num) {
  const max = Math.max(1, ...rows.map((r) => Number(r[valueKey])));
  if (!rows.length) return `<p class="empty">No data yet.</p>`;
  return `<div class="bars">${rows.map((r) =>
    `<div title="${esc(r[label])}: ${esc(fmt(r[valueKey]))}"><i style="height:${(Number(r[valueKey]) / max) * 100}%"></i><span>${esc(String(r[label]).slice(5))}</span></div>`,
  ).join("")}</div>`;
}

function table(rows: readonly Row[], cols: [string, string, ((v: unknown, r: Row) => string)?][]) {
  if (!rows.length) return `<p class="empty">No data yet.</p>`;
  return `<table><tr>${cols.map(([, h]) => `<th>${h}</th>`).join("")}</tr>${rows.map((r) =>
    `<tr>${cols.map(([k, , f]) => `<td>${f ? f(r[k], r) : esc(r[k])}</td>`).join("")}</tr>`,
  ).join("")}</table>`;
}

function page(title: string, body: string) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Maywind</title><style>
:root{--ink:#102743;--soft:#4a5f78;--paper:#f7f2e8;--yellow:#f4bf3c;--line:rgba(16,39,67,.15)}
body{margin:0 auto;max-width:1100px;padding:28px 20px 60px;font:15px/1.5 ui-sans-serif,-apple-system,"Segoe UI",sans-serif;color:var(--ink);background:var(--paper)}
a{color:inherit}h1{font:700 2.2rem Georgia,serif;letter-spacing:-.04em;margin:.2em 0}h2{font:700 1.3rem Georgia,serif;margin:2.2em 0 .6em}
nav{font:.8rem ui-monospace,monospace;color:var(--soft)}nav a{margin-right:12px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-top:18px}.kpis div{padding:14px 16px;background:#fff;border:1px solid var(--line)}
.kpis b{display:block;font:700 1.8rem Georgia,serif}.kpis small{color:var(--soft)}.kpis b.small{font-size:1.05rem;line-height:1.4;margin:.45rem 0 .3rem}
.bars{display:flex;align-items:flex-end;gap:3px;height:160px;padding:10px;background:#fff;border:1px solid var(--line)}
.bars div{flex:1;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;min-width:0}
.bars i{display:block;width:100%;background:var(--ink);min-height:1px}.bars span{font:9px ui-monospace,monospace;color:var(--soft);margin-top:4px;white-space:nowrap;overflow:hidden}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line)}th,td{padding:7px 10px;text-align:left;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}
th{font:600 .75rem ui-monospace,monospace;text-transform:uppercase;color:var(--soft)}.meter{display:inline-block;height:8px;background:var(--yellow);margin-right:8px;vertical-align:middle}
.empty{color:var(--soft)}
</style></head><body>${body}</body></html>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

async function projectPage(db: D1Database, id: string, filter: Filter) {
  const r = await loadReport(db, id, filter);
  if (!r) return new Response("Project not found", { status: 404 });
  const ret = (v: unknown) => (v === null ? "—" : `${v}%`);
  const top = r.funnel[0]?.reached ?? 1;
  const keep = new URLSearchParams([["platform", filter.platform ?? ""], ["version", filter.version ?? ""]].filter(([, v]) => v));
  const range = (d: number) => `?${new URLSearchParams([...keep, ["days", String(d)]])}`;

  return page(r.game.name, `
<nav><a href="/">All projects</a>${[7, 30, 90].map((d) => `<a href="${range(d)}">${d === filter.days ? `<b>${d}d</b>` : `${d}d`}</a>`).join("")}</nav>
<h1>${esc(r.game.name)}</h1><nav>${esc(id)} · last ${r.range.days} days to ${r.range.to} (UTC)${filter.platform ? ` · platform ${esc(filter.platform)}` : ""}${filter.version ? ` · version ${esc(filter.version)}` : ""}</nav>
<div class="kpis">
  <div><b>${num(r.totals.active_installs)}</b><small>active installs</small></div>
  <div><b>${num(r.totals.active_today)}</b><small>active today</small></div>
  <div><b>${num(r.totals.sessions)}</b><small>sessions</small></div>
  <div><b>${mins(r.totals.avg_session_seconds * 1000)}</b><small>avg session length</small></div>
  <div><b class="small">${r.platforms.map((p) => `${esc(p.platform)} ${pct(p.installs, r.totals.active_installs)}`).join(" · ") || "—"}</b><small>platforms</small></div>
</div>
<h2>Daily active installs</h2>${bars(r.daily, "day", "active_installs")}
<h2>Monthly active installs</h2>${table(r.monthly, [["month", "Month"], ["active_installs", "Installs", num]])}
<h2>Sessions per day</h2>${bars(r.daily, "day", "sessions")}
${table([...r.daily].reverse().slice(0, 14), [["day", "Day"], ["sessions", "Sessions", num], ["avg_session_seconds", "Avg length", (v) => mins(Number(v) * 1000)]])}
<h2>Retention</h2><p class="empty">Share of installs first seen on a day that came back exactly 1 and 7 days later.</p>
${table(r.retention, [["first_seen", "First seen"], ["new_installs", "New installs", num], ["d1", "D1", ret], ["d7", "D7", ret]])}
<h2>Progression funnel</h2>
${table(r.funnel, [["stage", "Stage"], ["reached", "Installs reached", (v) => `<span class="meter" style="width:${(Number(v) / top) * 160}px"></span>${num(v)} <small>${pct(v, top)}</small>`], ["completed", "Completed", (v, row) => `${num(v)} <small>${pct(v, row.reached)}</small>`], ["fails", "Fails", num]])}
<h2>Top custom events</h2>${table(r.top_events, [["name", "Event"], ["count", "Count", num], ["installs", "Installs", num], ["avg_value", "Avg value", (v) => (v == null ? "—" : Number(v).toFixed(2))]])}
<h2>Top errors</h2>${table(r.top_errors, [["message", "Message"], ["count", "Count", num], ["installs", "Installs", num], ["versions", "Versions", (v) => esc((v as string[]).join(", "))]])}`);
}

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url);
    if (!(await authorized(req, env.ADMIN_TOKEN))) {
      return url.pathname === "/mcp"
        ? Response.json({ error: "Send the admin token as Authorization: Bearer <ADMIN_TOKEN>" }, { status: 401, headers: { "www-authenticate": 'Bearer realm="Maywind"' } })
        : new Response("Authentication required", { status: 401, headers: { "www-authenticate": 'Basic realm="Maywind"' } });
    }
    if (url.pathname === "/mcp") return handleMcp(req, env);
    if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
    const m = url.pathname.match(/^\/p\/([A-Za-z0-9_-]{1,64})$/);
    if (m) {
      const days = Math.min(365, Math.max(1, Number(url.searchParams.get("days")) || 30));
      return projectPage(env.DB, m[1], { days, platform: url.searchParams.get("platform") || null, version: url.searchParams.get("version") || null });
    }
    if (url.pathname !== "/") return new Response("Not found", { status: 404 });
    const projects = await listProjects(env.DB);
    return page("Projects", `<h1>Projects</h1>${table(projects, [["name", "Project", (v, r) => `<a href="/p/${esc(r.id)}">${esc(v)}</a>`], ["id", "Id"]])}`);
  },
} satisfies ExportedHandler<DashboardEnv>;
