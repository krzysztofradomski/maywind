// Report queries shared by the HTML dashboard and the MCP server. All reads go through projectQuery.
import { projectQuery } from "./db.ts";

export type Filter = { days: number; platform?: string | null; version?: string | null };

export const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

// Every query reads `f`: the project's events narrowed by platform (?2) and version (?3). ?4 is the first day.
const F = "WITH f AS (SELECT * FROM ev WHERE (?2 IS NULL OR platform = ?2) AND (?3 IS NULL OR version = ?3))";

function scoped(db: D1Database, id: string, filter: Filter) {
  return <T = Record<string, unknown>>(sql: string, since: string, ...more: unknown[]) =>
    projectQuery<T>(db, id, `${F} ${sql}`, filter.platform ?? null, filter.version ?? null, since, ...more);
}

const secs = (ms: unknown) => Math.round(Number(ms ?? 0) / 1000);

export async function gameName(db: D1Database, id: string): Promise<string | null> {
  const [row] = await projectQuery<{ name: string }>(db, id, "SELECT name FROM project");
  return row?.name ?? null;
}

export async function loadReport(db: D1Database, id: string, filter: Filter) {
  const name = await gameName(db, id);
  if (name === null) return null;
  const since = daysAgo(filter.days - 1);
  const q = scoped(db, id, filter);
  type R = Record<string, number | string | null>;
  const [[totals], daily, sessions, monthly, retention, funnel, events, errors, platforms] = await Promise.all([
    q<R>("SELECT COUNT(DISTINCT install_id) AS installs, COUNT(DISTINCT session_id) AS sessions FROM f WHERE day >= ?4", since),
    q<R>("SELECT day, COUNT(DISTINCT install_id) AS installs FROM f WHERE day >= ?4 GROUP BY day ORDER BY day", since),
    q<R>(`SELECT day, COUNT(*) AS sessions, AVG(len) AS avg_ms FROM
            (SELECT MIN(day) AS day, MAX(ts) - MIN(ts) AS len FROM f WHERE day >= ?4 GROUP BY session_id)
          GROUP BY day ORDER BY day`, since),
    q<R>("SELECT substr(day, 1, 7) AS month, COUNT(DISTINCT install_id) AS installs FROM f WHERE day >= ?4 GROUP BY month ORDER BY month",
      daysAgo(180).slice(0, 8) + "01"),
    // ponytail: scans the project's full history for first-seen days; keep a first_seen table if that gets slow.
    q<R>(`, firsts AS (SELECT install_id, MIN(day) AS d0 FROM f GROUP BY install_id)
          SELECT d0 AS cohort, COUNT(*) AS installs,
            SUM(EXISTS (SELECT 1 FROM f a WHERE a.day = date(x.d0, '+1 day') AND a.install_id = x.install_id)) AS d1,
            SUM(EXISTS (SELECT 1 FROM f a WHERE a.day = date(x.d0, '+7 day') AND a.install_id = x.install_id)) AS d7
          FROM firsts x WHERE d0 >= ?4 GROUP BY d0 ORDER BY d0 DESC`, since),
    q<R>(`SELECT name AS stage, COUNT(DISTINCT install_id) AS reached,
            COUNT(DISTINCT CASE WHEN status = 'complete' THEN install_id END) AS completed,
            SUM(status = 'fail') AS fails
          FROM f WHERE type = 'progress' AND day >= ?4 GROUP BY name ORDER BY reached DESC, name LIMIT 50`, since),
    q<R>(`SELECT name, COUNT(*) AS count, COUNT(DISTINCT install_id) AS installs, AVG(value) AS avg_value
          FROM f WHERE type = 'design' AND day >= ?4 GROUP BY name ORDER BY count DESC LIMIT 20`, since),
    q<R>(`SELECT name AS message, COUNT(*) AS count, COUNT(DISTINCT install_id) AS installs, GROUP_CONCAT(DISTINCT version) AS versions
          FROM f WHERE type = 'error' AND day >= ?4 GROUP BY name ORDER BY count DESC LIMIT 10`, since),
    q<R>("SELECT platform, COUNT(DISTINCT install_id) AS installs FROM f WHERE day >= ?4 GROUP BY platform ORDER BY installs DESC", since),
  ]);

  const today = daysAgo(0);
  const sessionsByDay = new Map(sessions.map((s) => [s.day, s]));
  const totalSessions = sessions.reduce((n, r) => n + Number(r.sessions), 0);
  const totalMs = sessions.reduce((n, r) => n + Number(r.avg_ms) * Number(r.sessions), 0);
  const rate = (part: unknown, whole: unknown) => (Number(whole) ? Math.round((Number(part) / Number(whole)) * 1000) / 10 : null);

  return {
    game: { id, name },
    range: { from: since, to: today, days: filter.days, timezone: "UTC" },
    filter: { platform: filter.platform ?? null, version: filter.version ?? null },
    totals: {
      active_installs: Number(totals?.installs ?? 0),
      active_today: Number(daily.at(-1)?.day === today ? daily.at(-1)?.installs : 0),
      sessions: Number(totals?.sessions ?? 0),
      avg_session_seconds: totalSessions ? secs(totalMs / totalSessions) : 0,
    },
    platforms: platforms.map((p) => ({ platform: String(p.platform), installs: Number(p.installs) })),
    daily: daily.map((d) => {
      const s = sessionsByDay.get(d.day);
      return { day: String(d.day), active_installs: Number(d.installs), sessions: Number(s?.sessions ?? 0), avg_session_seconds: secs(s?.avg_ms) };
    }),
    monthly: monthly.map((m) => ({ month: String(m.month), active_installs: Number(m.installs) })),
    // d1/d7 are percentages; null until the cohort is old enough to measure.
    retention: retention.map((r) => ({
      first_seen: String(r.cohort), new_installs: Number(r.installs),
      d1: String(r.cohort) > daysAgo(1) ? null : rate(r.d1, r.installs),
      d7: String(r.cohort) > daysAgo(7) ? null : rate(r.d7, r.installs),
    })),
    funnel: funnel.map((s) => ({ stage: String(s.stage), reached: Number(s.reached), completed: Number(s.completed), fails: Number(s.fails), completion_rate: rate(s.completed, s.reached) })),
    top_events: events.map((e) => ({ name: String(e.name), count: Number(e.count), installs: Number(e.installs), avg_value: e.avg_value === null ? null : Math.round(Number(e.avg_value) * 100) / 100 })),
    top_errors: errors.map((e) => ({ message: String(e.message), count: Number(e.count), installs: Number(e.installs), versions: String(e.versions ?? "").split(",") })),
  };
}

export type Report = NonNullable<Awaited<ReturnType<typeof loadReport>>>;

export async function searchErrors(db: D1Database, id: string, filter: Filter, text: string | null) {
  return scoped(db, id, filter)(
    `SELECT name AS message, COUNT(*) AS count, COUNT(DISTINCT install_id) AS installs,
       GROUP_CONCAT(DISTINCT version) AS versions, GROUP_CONCAT(DISTINCT platform) AS platforms,
       MIN(day) AS first_seen, MAX(day) AS last_seen
     FROM f WHERE type = 'error' AND day >= ?4 AND (?5 IS NULL OR instr(lower(name), lower(?5)) > 0)
     GROUP BY name ORDER BY count DESC LIMIT 25`, daysAgo(filter.days - 1), text);
}

const GROUPS = { day: "day", version: "version", platform: "platform" } as const;
export type GroupBy = keyof typeof GROUPS;

// `name` is exact, or a prefix ending in * ("shop:*").
export async function eventBreakdown(db: D1Database, id: string, filter: Filter, name: string, groupBy: GroupBy) {
  const prefix = name.endsWith("*");
  const match = prefix ? name.slice(0, -1) : name;
  return scoped(db, id, filter)(
    `SELECT name, ${GROUPS[groupBy]} AS bucket, COUNT(*) AS count, COUNT(DISTINCT install_id) AS installs,
       SUM(value) AS total_value, AVG(value) AS avg_value
     FROM f WHERE type = 'design' AND day >= ?4 AND (CASE WHEN ?6 THEN substr(name, 1, length(?5)) = ?5 ELSE name = ?5 END)
     GROUP BY name, bucket ORDER BY name, bucket LIMIT 500`, daysAgo(filter.days - 1), match, prefix ? 1 : 0);
}

export async function eventNames(db: D1Database, id: string, days: number) {
  const rows = await scoped(db, id, { days })<{ name: string }>(
    "SELECT name FROM f WHERE type = 'design' AND day >= ?4 GROUP BY name ORDER BY COUNT(*) DESC LIMIT 30", daysAgo(days - 1));
  return rows.map((r) => r.name);
}
