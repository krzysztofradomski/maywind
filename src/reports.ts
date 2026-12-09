// Scheduled reports: a game's headline figures with their change, its findings, its running experiments' verdicts and
// its new and regressed errors, or one line of figures for each game in the portfolio, sent on a schedule (each day,
// week or month at an hour UTC) to up to 3 channels. renderReport makes the message, the routes below keep the reports,
// and the job in src/jobs/reports.ts sends the ones due.
//
// A report sends what the member who set it up can see when it is sent: a game report needs them still able to analyse
// the game, a portfolio report still able to manage the whole deployment, and covers the games they see then (an erased
// game is simply gone). When they can't, it isn't sent and says why. Editing a report makes it the editor's.
//
// Every number comes from the metric runners (summary, the series behind it, insights), the error groups and the
// experiments' verdicts: a report never writes a query of its own over events. Its reads go through batchedReads, so
// the reads a section starts together are one D1 query: a game report costs at most REPORT_QUERIES of them (the test
// measures the worst). The email is plain HTML that any mail client shows: inline styles, no scripts, no images, no
// external CSS, sparklines as text, and every link on the admin's own origin. Game text is HTML-escaped there, and stays
// plain in the text, which each channel escapes for its own markup (src/notify.ts).

import { NAME } from "../sdk/wire.ts";
import { body, json } from "./api.ts";
import { type Principal, parseGames } from "./auth.ts";
import { MAX_ALERT_CHANNELS, METRIC, type Unit } from "./catalogue.ts";
import { listExperiments } from "./config.ts";
import { batchedReads, getProject, listProjects, randomHex } from "./db.ts";
import type { ErrorGroup, StatusGroup } from "./error-types.ts";
import { listErrors } from "./errors.ts";
import { HttpError } from "./http.ts";
import {
	addDays,
	type Ctx,
	errorGroups,
	type Filters,
	type Insight,
	insights,
	judgeExperiments,
	newInstallsPerDay,
	runMetric,
	type Summary,
	summary,
} from "./metrics.ts";
import {
	type Channel,
	channelRows,
	channelRowsSql,
	checkChannelIds,
	deliverAll,
	escapeHtml,
	type MailEnv,
	type Message,
} from "./notify.ts";
import { can, canManageDeployment, seesGame } from "./roles.ts";
import type { RouteCtx } from "./routes.ts";
import { getSaved } from "./saved.ts";

export type Schedule = { every: "day" | "week" | "month"; hour: number; weekday?: number; monthday?: number };
export type ReportContent = {
	summary: boolean;
	findings: boolean;
	experiments: boolean;
	errors: boolean;
	/** The dashboard the report's link opens (a built-in one's id or a saved one's); the Overview when left out. */
	dashboard?: string;
	/** A saved segment the figures and findings are narrowed to. */
	segment?: string;
};
/** Who a report is sent as: their name for the footer, and what they may see. */
export type Maker = { name: string; principal: Principal };

/** Reports in a deployment, games' and portfolio ones together. */
export const MAX_REPORTS = 20;
/** Reports one scope may hold (a game, or the portfolio): an editor of one game can't take every place.
 *  ponytail: per scope, not per maker, so a member of two games can still fill all 20; a per-maker cap if that shows up. */
export const MAX_SCOPE_REPORTS = 10;
/** The games a portfolio report shows, in name order; it names how many more there are. Each is a summary (23 reads,
 *  in the same batches as the others'), so ten keep a batch near 250 statements. */
export const PORTFOLIO_GAMES = 10;
/** The most D1 queries renderReport spends (a batch is one): 6 measured for the worst game report (its segment and
 *  dashboard, then the summary's 3 waves of reads, then the findings' 2) and for a portfolio one (the games, 3, 2),
 *  and 2 spare. The test measures both. */
export const REPORT_QUERIES = 8;
/** The built-in dashboards, as the admin has them (admin/src/presets.ts; the test checks they agree). */
export const BUILT_IN_DASHBOARDS: readonly { id: string; name: string }[] = [
	{ id: "engagement", name: "Engagement" },
	{ id: "retention", name: "Retention" },
	{ id: "progression", name: "Progression" },
	{ id: "monetization", name: "Monetization" },
	{ id: "economy", name: "Economy" },
	{ id: "events", name: "Custom events" },
	{ id: "quality", name: "Quality" },
	{ id: "performance", name: "Performance" },
	{ id: "audience", name: "Audience" },
];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_NAME = 80;
/** How far back error groups are read: a new one is first seen in the report's period, a regressed one since resolved. */
const ERROR_DAYS = 28;
/** Items a list shows at most (findings come at most 5 from insights). */
const LIST_MAX = 5;
const QUOTED = 200;
const DASHBOARD_ID = /^[A-Za-z0-9_-]{1,40}$/;

// --- the schedule

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** When the latest slot of the schedule at or before `now` started: today's (or yesterday's) hour for a daily report,
 *  the last `weekday` (0 is Sunday) for a weekly one, the last `monthday` for a monthly one. */
export function slotStart(s: Schedule, now: number): number {
	const d = new Date(now);
	const [y, m] = [d.getUTCFullYear(), d.getUTCMonth()];
	if (s.every === "month") {
		const t = Date.UTC(y, m, s.monthday ?? 1, s.hour);
		return t <= now ? t : Date.UTC(y, m - 1, s.monthday ?? 1, s.hour);
	}
	const day = Date.UTC(y, m, d.getUTCDate(), s.hour);
	if (s.every === "day") return day <= now ? day : day - DAY;
	const back = (d.getUTCDay() - (s.weekday ?? 1) + 7) % 7;
	const t = day - back * DAY;
	return t <= now ? t : t - 7 * DAY;
}

/** Whether a report is due as of `now`: a slot has started since it was last sent (or set up, when never sent). */
export const isDue = (s: Schedule, lastSent: number | null, createdAt: number, now: number) =>
	(lastSent ?? createdAt) < slotStart(s, now);

/** The days a report sent at `now` covers: the full days to yesterday, 1, 7 or 30 of them. */
function periodOf(s: Schedule, now: number) {
	const days = s.every === "day" ? 1 : s.every === "week" ? 7 : 30;
	const to = addDays(iso(now), -1);
	return { days, from: addDays(to, 1 - days), to };
}

// --- what a report says

/** A line of text bars between the smallest and the largest value; a gap for a day with no value; nothing when fewer
 *  than two days have one. */
export function sparkline(values: (number | null)[]): string {
	const BARS = "▁▂▃▄▅▆▇█";
	const nums = values.filter((v): v is number => v !== null);
	if (nums.length < 2) return "";
	const lo = Math.min(...nums);
	const hi = Math.max(...nums);
	return values
		.map((v) => (v === null ? " " : hi === lo ? BARS[hi === 0 ? 0 : 3] : BARS[Math.round(((v - lo) / (hi - lo)) * 7)]))
		.join("");
}

const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const cut = (text: string) => (text.length > QUOTED ? `${text.slice(0, QUOTED - 1)}…` : text);
const num = (v: number, digits: number) => v.toLocaleString("en-US", { maximumFractionDigits: digits });

function shown(v: number | null, unit: Unit, currency: string): string {
	if (v === null) return "–";
	if (unit === "percent") return `${num(v, 1)}%`;
	if (unit === "money") return `${num(v, 2)} ${currency}`;
	return num(v, 1);
}

/** A figure's change against the period before: in percent, or in points for a percentage. */
function changeOf(a: number | null, b: number | null, unit: Unit): string {
	if (a === null || b === null) return "–";
	const sign = (d: number) => (d > 0 ? "+" : "-");
	if (unit === "percent") {
		const d = Math.round((a - b) * 10) / 10;
		return d === 0 ? "no change" : `${sign(d)}${num(Math.abs(d), 1)} pts`;
	}
	if (b === 0) return a === 0 ? "no change" : "new";
	const pct = Math.round(((a - b) / b) * 100);
	return pct === 0 ? "no change" : `${sign(pct)}${Math.abs(pct)}%`;
}

/** Whether a change is good news, bad news or neither, for its colour. */
function toneOf(change: string, good: "up" | "down" | undefined): "good" | "bad" | "flat" {
	if (!good || !/^[+-]/.test(change)) return "flat";
	return change.startsWith("+") === (good === "up") ? "good" : "bad";
}

// The headline figures, as the Overview and the Portfolio show them, from summary() and the runners behind it.
const FIGURES = ["dau", "new_installs", "sessions", "d1", "d7", "revenue", "error_free_sessions"] as const;
type Figure = { title: string; value: string; change: string; tone: "good" | "bad" | "flat"; spark: string };

/** The game's summary for the period, with each figure's change and its sparkline (the runners' own day values, read
 *  from the summary's memo, so they cost no query). */
async function figuresOf(c: Ctx): Promise<{ s: Summary; figures: Figure[]; c: Ctx }> {
	const memo = new Map<string, Promise<unknown[]>>();
	const s = await summary({ ...c, memo });
	// The context summary ran its runners with: the same queries, so the memo answers them.
	// Converted, revenue is every currency in the reporting one (s.currency), as summary read it.
	const ran: Ctx = {
		...c,
		f: { ...c.f, grain: "day" },
		dim: null,
		event: s.converted ? null : s.currency,
		reporting: s.converted ? s.currency : null,
		memo,
	};
	const series = await Promise.all(FIGURES.map((k) => runMetric(ran, k)));
	const figures = FIGURES.map((k, i) => {
		const def = METRIC[k];
		const r = series[i];
		const change = changeOf(s.current[k], s.previous[k], def.unit);
		return {
			title: def.title,
			value: shown(s.current[k], def.unit, s.currency),
			change,
			tone: toneOf(change, def.good),
			spark: r.kind === "series" ? sparkline(r.series[0]?.values ?? []) : "",
		};
	});
	return { s, figures, c: { ...c, memo } };
}

type Experimented = { name: string; sentence: string };
async function experimentsOf(db: D1Database, id: string, now: number): Promise<Experimented[]> {
	const [list, perDay] = await Promise.all([listExperiments(db, id), newInstallsPerDay(db, id, now)]);
	const running = list.filter((e) => e.status === "running");
	if (!running.length) return [];
	const judged = await judgeExperiments(db, id, running, perDay, now);
	return judged.map((j) => ({ name: j.e.name, sentence: j.verdict.sentence }));
}

async function errorsOf(c: Ctx, from: string, now: number): Promise<{ fresh: ErrorGroup[]; back: StatusGroup[] }> {
	const today = iso(now);
	const f: Filters = { ...c.f, from: addDays(today, 1 - ERROR_DAYS), to: today };
	const window: Ctx = { db: c.db, id: c.id, f, dim: null, event: null, segment: null };
	const [groups, back] = await Promise.all([errorGroups(window), listErrors(window, { regressed: true })]);
	const start = Date.parse(from);
	return { fresh: groups.filter((g) => g.first_ts >= start), back };
}

// A report as blocks, which become its text and its HTML.
type Item = { text: string; detail?: string; link?: string };
type Block =
	| { kind: "figures"; title: string; rows: Figure[] }
	| { kind: "games"; title: string; rows: GameRow[]; more: number; link: string }
	| { kind: "list"; title: string; items: Item[]; empty: string }
	| { kind: "note"; text: string };
type GameRow = { name: string; link: string; figures: Figure[]; finding: string | null };

type Report = { project_id: string | null; name: string; schedule: Schedule; content: ReportContent; by: Maker };

/** The report as `r.by` would see it, sent at `now`, with links on `origin`. Reads through batchedReads. */
export async function renderReport(env: Env, r: Report, now: number, origin: string): Promise<Message> {
	const db = batchedReads(env.DB);
	return r.project_id === null ? portfolio(db, r, now, origin) : game(db, r.project_id, r, now, origin);
}

async function game(db: D1Database, id: string, r: Report, now: number, origin: string): Promise<Message> {
	const { days, from, to } = periodOf(r.schedule, now);
	const at = (page: string) => `${origin}/#/g/${encodeURIComponent(id)}/${page}`;
	const k = r.content;
	const f: Filters = { from, to, platform: null, runtime: null, version: null, country: null };
	const base: Ctx = { db, id, f, dim: null, event: null, segment: null };
	const savedSegment = k.segment ? getSaved(db, "segment", id, k.segment) : Promise.resolve(null);
	const wantsFigures = k.summary || k.findings;
	// Everything starts at once: what doesn't wait on the segment goes in the first batch with it.
	const [project, segment, board, figures, experiments, errors] = await Promise.all([
		getProject(db, id),
		savedSegment,
		dashboardName(db, id, k.dashboard),
		wantsFigures
			? savedSegment.then(async (saved) => {
					const narrowed: Ctx = { ...base, segment: saved?.def ?? null };
					const done = await figuresOf(narrowed);
					return { ...done, found: k.findings ? await insights(done.c, done.s) : [] };
				})
			: Promise.resolve(null),
		k.experiments ? experimentsOf(db, id, now) : Promise.resolve(null),
		k.errors ? errorsOf(base, from, now) : Promise.resolve(null),
	]);
	if (!project) throw new Error(`The game ${id} was erased.`);
	const blocks: Block[] = [];
	if (k.segment)
		blocks.push({
			kind: "note",
			text: segment
				? `Segment “${segment.name}”: the figures and findings count its installs only.`
				: "The segment this report narrows to was deleted: the figures and findings count every install.",
		});
	if (figures && k.summary) blocks.push({ kind: "figures", title: "Headline figures", rows: figures.figures });
	if (figures && k.findings)
		blocks.push({
			kind: "list",
			title: "Findings",
			items: figures.found.map((x: Insight) => ({ text: x.title, detail: x.detail, link: at(`d/${x.dashboard}`) })),
			empty: "Nothing stands out.",
		});
	if (experiments)
		blocks.push({
			kind: "list",
			title: "Experiments",
			items: experiments.slice(0, LIST_MAX).map((e) => ({ text: e.name, detail: e.sentence, link: at("tests") })),
			empty: "No experiment is running.",
		});
	if (errors)
		blocks.push({
			kind: "list",
			title: "Errors",
			items: [
				...errors.fresh.slice(0, LIST_MAX).map((g) => ({
					text: `New: “${cut(g.message)}” (${plural(g.events, "event")}, ${plural(g.installs, "install")})`,
					link: at("errors"),
				})),
				...errors.back.slice(0, LIST_MAX).map((g) => ({
					text: `Came back: “${cut(g.message)}”${g.last_version ? ` in ${g.last_version}` : ""}`,
					link: at("errors"),
				})),
			],
			empty: "No new errors, and no resolved error came back.",
		});
	const open = k.dashboard && board ? at(`d/${encodeURIComponent(k.dashboard)}`) : at("overview");
	return message(r, {
		subject: `${r.name}: ${project.name}, ${from} to ${to}`,
		subtitle: `${project.name} · ${from} to ${to}, against ${days === 1 ? "the day" : `the ${days} days`} before.`,
		blocks,
		open,
		openLabel: board ? `Open the ${board} dashboard` : "Open the Overview",
		change: at("reports"),
		game: id,
		period: { from, to },
	});
}

// The name of the dashboard a report opens, or null (a deleted one opens the Overview).
async function dashboardName(db: D1Database, id: string, dashboard: string | undefined): Promise<string | null> {
	if (!dashboard) return null;
	const built = BUILT_IN_DASHBOARDS.find((d) => d.id === dashboard);
	if (built) return built.name;
	const row = await db
		.prepare("SELECT name FROM dashboards WHERE project_id = ? AND id = ?")
		.bind(id, dashboard)
		.first<{ name: string }>();
	return row?.name ?? null;
}

async function portfolio(db: D1Database, r: Report, now: number, origin: string): Promise<Message> {
	const { days, from, to } = periodOf(r.schedule, now);
	// The games there are now, as the maker sees them: an erased game isn't among them.
	const seen = (await listProjects(db))
		.filter((p) => seesGame(r.by.principal, p.id))
		.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
	const shownGames = seen.slice(0, PORTFOLIO_GAMES);
	const f: Filters = { from, to, platform: null, runtime: null, version: null, country: null };
	const rows = await Promise.all(
		shownGames.map(async (p): Promise<GameRow> => {
			const { s, figures, c } = await figuresOf({ db, id: p.id, f, dim: null, event: null, segment: null });
			const found = r.content.findings ? await insights(c, s) : [];
			return {
				name: p.name,
				link: `${origin}/#/g/${encodeURIComponent(p.id)}/overview`,
				figures: figures.filter((x) => PORTFOLIO_FIGURES.includes(x.title)),
				finding: found[0]?.title ?? null,
			};
		}),
	);
	return message(r, {
		subject: `${r.name}: every game, ${from} to ${to}`,
		subtitle: `Every game ${r.by.name} can see · ${from} to ${to}, against ${days === 1 ? "the day" : `the ${days} days`} before.`,
		blocks: [{ kind: "games", title: "Games", rows, more: seen.length - shownGames.length, link: `${origin}/#/` }],
		open: `${origin}/#/`,
		openLabel: "Open the Portfolio",
		change: `${origin}/#/reports`,
		game: null,
		period: { from, to },
	});
}
// The figures a portfolio row shows, by title, in this order.
const PORTFOLIO_FIGURES = ["dau", "new_installs", "d1", "revenue", "error_free_sessions"].map((k) => METRIC[k].title);

type Made = {
	subject: string;
	subtitle: string;
	blocks: Block[];
	open: string;
	openLabel: string;
	change: string;
	game: string | null;
	period: { from: string; to: string };
};

function message(r: Report, m: Made): Message {
	const footer = `Set up by ${r.by.name}. To change or stop this report, open Reports in Maywind`;
	return {
		subject: m.subject,
		text: [
			`${r.name}\n${m.subtitle}`,
			...m.blocks.map(textOf),
			`${m.openLabel}: ${m.open}`,
			`${footer}: ${m.change}`,
		].join("\n\n"),
		html: htmlOf(r, m, footer),
		url: m.open,
		event: "report.sent",
		game: m.game,
		data: { name: r.name, ...m.period },
	};
}

function textOf(b: Block): string {
	switch (b.kind) {
		case "note":
			return b.text;
		case "figures":
			return [
				b.title,
				...b.rows.map((x) => `${x.title}: ${x.value} (${x.change})${x.spark ? ` ${x.spark}` : ""}`),
			].join("\n");
		case "list":
			return [
				b.title,
				...(b.items.length ? b.items.map((x) => `- ${x.text}${x.detail ? `: ${x.detail}` : ""}`) : [b.empty]),
			].join("\n");
		case "games":
			return [
				b.title,
				...b.rows.flatMap((g) => {
					const [dau, ...rest] = g.figures;
					const line = `- ${g.name}: ${dau.value} daily active installs (${dau.change})${dau.spark ? ` ${dau.spark}` : ""}, ${rest.map((x) => `${x.title} ${x.value}`).join(", ")}`;
					return g.finding ? [line, `  ${g.finding}`] : [line];
				}),
				...(b.rows.length ? [] : ["No games to show."]),
				...(b.more ? [`And ${plural(b.more, "more game")}: open the Portfolio, ${b.link}`] : []),
			].join("\n");
	}
}

// --- the email: tables and inline styles only, which every mail client shows

// A function, not the import itself: notify.ts and this module import each other (through jobs.ts), and nothing of
// either may be used while they load.
const e = (text: string) => escapeHtml(text);
const INK = "#1f1e1b";
const MUTED = "#6b685f";
const LINE = "#e4e1d8";
const LINK = "#2554c7";
const TONE = { good: "#1e7a3c", bad: "#b3261e", flat: MUTED };
const CELL = `padding:6px 8px;border-top:1px solid ${LINE};text-align:left;vertical-align:top`;
const SPARK = "font-family:Menlo,Consolas,'DejaVu Sans Mono',monospace;letter-spacing:1px;white-space:nowrap";
const H2 = `font-size:16px;margin:24px 0 8px;color:${INK}`;
const a = (href: string, text: string) => `<a href="${e(href)}" style="color:${LINK}">${e(text)}</a>`;

function htmlOf(r: Report, m: Made, footer: string): string {
	return [
		`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${e(m.subject)}</title></head>`,
		`<body style="margin:0;padding:24px;background:#f5f4f0;color:${INK};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5">`,
		`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;margin:0 auto;background:#ffffff;border:1px solid ${LINE};border-radius:8px"><tr><td style="padding:24px">`,
		`<h1 style="font-size:20px;margin:0 0 4px;color:${INK}">${e(r.name)}</h1>`,
		`<p style="margin:0;color:${MUTED}">${e(m.subtitle)}</p>`,
		...m.blocks.map(blockHtml),
		`<p style="margin:24px 0 0">${a(m.open, m.openLabel)}</p>`,
		`<p style="margin:16px 0 0;font-size:13px;color:${MUTED}">${e(footer)}: ${a(m.change, "Reports")}.</p>`,
		"</td></tr></table></body></html>",
	].join("");
}

function blockHtml(b: Block): string {
	switch (b.kind) {
		case "note":
			return `<p style="margin:16px 0 0;color:${MUTED}">${e(b.text)}</p>`;
		case "figures":
			return `<h2 style="${H2}">${e(b.title)}</h2><table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse">${b.rows
				.map(
					(x) =>
						`<tr><td style="${CELL}">${e(x.title)}</td><td style="${CELL};font-weight:600">${e(x.value)}</td><td style="${CELL};color:${TONE[x.tone]}">${e(x.change)}</td><td style="${CELL};${SPARK};color:${MUTED}">${e(x.spark)}</td></tr>`,
				)
				.join("")}</table>`;
		case "list":
			return `<h2 style="${H2}">${e(b.title)}</h2>${
				b.items.length
					? `<ul style="margin:0;padding-left:20px">${b.items
							.map(
								(x) =>
									`<li style="margin:0 0 6px">${x.link ? a(x.link, x.text) : e(x.text)}${x.detail ? `<br><span style="color:${MUTED}">${e(x.detail)}</span>` : ""}</li>`,
							)
							.join("")}</ul>`
					: `<p style="margin:0;color:${MUTED}">${e(b.empty)}</p>`
			}`;
		case "games": {
			if (!b.rows.length)
				return `<h2 style="${H2}">${e(b.title)}</h2><p style="margin:0;color:${MUTED}">No games to show.</p>`;
			const head = ["Game", ...(b.rows[0]?.figures ?? []).flatMap((x, i) => (i ? [x.title] : [x.title, "Change", ""]))];
			const th = (t: string) => `<th style="${CELL};font-size:13px;color:${MUTED};font-weight:600">${e(t)}</th>`;
			return `<h2 style="${H2}">${e(b.title)}</h2><table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse"><tr>${head.map(th).join("")}</tr>${b.rows
				.map((g) => {
					const [dau, ...rest] = g.figures;
					const cells = [
						`<td style="${CELL}">${a(g.link, g.name)}${g.finding ? `<br><span style="font-size:13px;color:${MUTED}">${e(g.finding)}</span>` : ""}</td>`,
						`<td style="${CELL};font-weight:600">${e(dau.value)}</td>`,
						`<td style="${CELL};color:${TONE[dau.tone]}">${e(dau.change)}</td>`,
						`<td style="${CELL};${SPARK};color:${MUTED}">${e(dau.spark)}</td>`,
						...rest.map((x) => `<td style="${CELL}">${e(x.value)}</td>`),
					];
					return `<tr>${cells.join("")}</tr>`;
				})
				.join(
					"",
				)}</table>${b.more ? `<p style="margin:8px 0 0">And ${e(plural(b.more, "more game"))}: ${a(b.link, "open the Portfolio")}.</p>` : ""}`;
		}
	}
}

// --- sending

/** A report as the job and the routes read it: its row, its maker's account and its channels. */
export type ReportRow = {
	id: string;
	project_id: string | null;
	name: string;
	schedule: string;
	content: string;
	channels: string;
	last_sent: number | null;
	last_error: string | null;
	created_by: string;
	created_at: number;
	origin: string;
	user_name: string | null;
	user_role: Principal["role"] | null;
	user_games: string | null;
	user_disabled: number | null;
	/** The report's channels that still exist, as JSON (channelRowsSql). */
	channel_rows: string;
};
/** What a report's or an alert's row carries of its maker: created_by (admin_token, or user:<id>) and, for a member,
 *  their account as it is now (MAKER_COLUMNS, through makerJoin). */
export type MakerRow = Pick<ReportRow, "created_by" | "user_name" | "user_role" | "user_games" | "user_disabled">;
/** The maker's account, as MakerRow names its columns. */
export const MAKER_COLUMNS =
	"u.name AS user_name, u.role AS user_role, u.games AS user_games, u.disabled_at AS user_disabled";
/** Joins the maker's account to the row `alias` names, by the users table's key. */
export const makerJoin = (alias: string) =>
	`LEFT JOIN users AS u ON u.id = CASE WHEN ${alias}.created_by LIKE 'user:%' THEN substr(${alias}.created_by, 6) END`;

// The reports with their makers and channels. Reports are deployment-wide (20 at most), so the job reads them all at
// once across games; each row's project_id then pins the game it renders.
const SELECT_ROWS = `SELECT r.id, r.project_id, r.name, r.schedule, r.content, r.channels, r.last_sent, r.last_error,
	r.created_by, r.created_at, r.origin, ${MAKER_COLUMNS}, ${"{CHANNELS}"}
	FROM reports AS r ${makerJoin("r")}`;
const selectRows = () => SELECT_ROWS.replace("{CHANNELS}", channelRowsSql("r"));

/** Every report, the longest unsent first: what the job looks through. One query. */
export async function allReports(db: D1Database): Promise<ReportRow[]> {
	const { results } = await db
		.prepare(`${selectRows()} ORDER BY r.last_sent IS NOT NULL, r.last_sent, r.created_at, r.id`)
		.all<ReportRow>();
	return results;
}

export const scheduleOf = (row: ReportRow) => JSON.parse(row.schedule) as Schedule;
export const channelsOf = (row: ReportRow): Channel[] => channelRows(row.channel_rows, MAX_ALERT_CHANNELS);

/** Who a report sends as (or an alert checks for), or null when they are gone: the admin token while the deployment
 *  has one, or a member while their account is there and enabled. */
export function makerOf(env: Env, row: MakerRow): Maker | null {
	if (row.created_by === "admin_token")
		return env.ADMIN_TOKEN
			? {
					name: "the admin token",
					principal: { kind: "admin_token", id: null, name: "Admin token", role: "owner", games: "*", write: true },
				}
			: null;
	if (row.user_name === null || row.user_role === null || row.user_disabled !== null) return null;
	const games = parseGames(row.user_games ?? "");
	if (games === null) return null;
	return {
		name: row.user_name,
		principal: {
			kind: "user",
			id: row.created_by.slice(5),
			name: row.user_name,
			role: row.user_role,
			games,
			write: true,
		},
	};
}

/** Why the report can't be sent as its maker now, or null when it can. */
export function refusal(row: ReportRow, maker: Maker | null): string | null {
	const fix = "Edit the report to make it yours, or delete it.";
	if (!maker) return `Not sent: whoever set this report up was removed or disabled. ${fix}`;
	if (row.project_id === null)
		return canManageDeployment(maker.principal)
			? null
			: `Not sent: ${maker.name}, who set this report up, no longer has access to every game. ${fix}`;
	return can(maker.principal, "analyse", row.project_id)
		? null
		: `Not sent: ${maker.name}, who set this report up, can no longer analyse this game. ${fix}`;
}

/** Sends the report as its maker to its channels as `now`. The slot is claimed first (last_sent), so whatever fails
 *  after that, the slot is never sent twice: then the report is rendered (when that fails, last_error says so and the
 *  error is thrown), then delivered, and the deliveries' outcomes recorded. The caller has checked the maker
 *  (refusal). D1: the claim, the rendering (REPORT_QUERIES), the outcomes and the From address. */
export async function sendReport(env: MailEnv, row: ReportRow, maker: Maker, now: number) {
	await env.DB.prepare("UPDATE reports SET last_sent = ?, last_error = NULL WHERE id = ?").bind(now, row.id).run();
	let msg: Awaited<ReturnType<typeof renderReport>>;
	try {
		msg = await renderReport(
			env,
			{
				project_id: row.project_id,
				name: row.name,
				schedule: scheduleOf(row),
				content: JSON.parse(row.content) as ReportContent,
				by: maker,
			},
			now,
			row.origin,
		);
	} catch (error) {
		await recordRefusal(env.DB, row.id, now, "Not sent: making the report failed. The Worker log has the details.");
		throw error;
	}
	return deliverAll(env, env.DB, channelsOf(row), { ...msg, data: { ...msg.data, report: row.id } });
}

/** Records that the report was not sent for the slot `now` falls in, and why. */
export const recordRefusal = (db: D1Database, id: string, now: number, why: string) =>
	db.prepare("UPDATE reports SET last_sent = ?, last_error = ? WHERE id = ?").bind(now, why, id).run();

// --- reading a report from a request

const bad = (message: string) => new HttpError(400, message);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const whole = (v: unknown, min: number, max: number) =>
	typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** The schedule as it is stored: only what its `every` needs. Throws an HttpError (400) saying what to send. */
function checkSchedule(v: unknown): Schedule {
	if (!isObject(v)) throw bad('Send schedule as an object, like { "every": "week", "hour": 8, "weekday": 1 }.');
	const every = v.every;
	if (every !== "day" && every !== "week" && every !== "month") throw bad("schedule.every must be day, week or month.");
	if (!whole(v.hour, 0, 23)) throw bad("schedule.hour must be a whole number from 0 to 23 (UTC).");
	const hour = Number(v.hour);
	if (every === "week") {
		if (!whole(v.weekday, 0, 6)) throw bad("schedule.weekday must be a whole number from 0 (Sunday) to 6.");
		return { every, hour, weekday: Number(v.weekday) };
	}
	if (every === "month") {
		if (!whole(v.monthday, 1, 28)) throw bad("schedule.monthday must be a whole number from 1 to 28.");
		return { every, hour, monthday: Number(v.monthday) };
	}
	return { every, hour };
}

const SECTIONS = ["summary", "findings", "experiments", "errors"] as const;

// The content as stored, its segment and dashboard checked against the game.
async function checkContent(db: D1Database, v: unknown, game: string | null): Promise<ReportContent> {
	if (!isObject(v)) throw bad('Send content as an object, like { "summary": true, "findings": true }.');
	const flags = { summary: false, findings: false, experiments: false, errors: false };
	for (const k of SECTIONS) {
		if (v[k] === undefined) continue;
		if (typeof v[k] !== "boolean") throw bad(`content.${k} must be true or false.`);
		flags[k] = v[k];
	}
	if (!SECTIONS.some((k) => flags[k])) throw bad("Choose at least one of summary, findings, experiments and errors.");
	const segment = v.segment === undefined || v.segment === null || v.segment === "" ? undefined : v.segment;
	const dashboard = v.dashboard === undefined || v.dashboard === null || v.dashboard === "" ? undefined : v.dashboard;
	if (game === null) {
		if (segment !== undefined || dashboard !== undefined)
			throw bad("A portfolio report covers every game: leave segment and dashboard out.");
		if (flags.experiments || flags.errors)
			throw bad("A portfolio report holds each game's figures and top finding: leave experiments and errors out.");
		return flags;
	}
	const quoted = (x: unknown) => JSON.stringify(String(x).slice(0, 64));
	if (segment !== undefined) {
		if (typeof segment !== "string" || !NAME.test(segment) || !(await getSaved(db, "segment", game, segment)))
			throw bad(`No saved segment ${quoted(segment)} in this game: GET /games/${game}/segments lists them.`);
	}
	if (dashboard !== undefined) {
		const known =
			typeof dashboard === "string" &&
			DASHBOARD_ID.test(dashboard) &&
			(await dashboardName(db, game, dashboard)) !== null;
		if (!known)
			throw bad(
				`No dashboard ${quoted(dashboard)} in this game: send a built-in one (engagement, retention, …) or one GET /games/${game}/dashboards lists.`,
			);
	}
	return {
		...flags,
		...(typeof dashboard === "string" ? { dashboard } : {}),
		...(typeof segment === "string" ? { segment } : {}),
	};
}

// --- the routes: a game's reports (/games/:game/reports, for those who analyse it) and the portfolio's (/reports, for
// those who manage the whole deployment). Every read and write names the scope: project_id = the game, or NULL.

type Stored = Omit<ReportRow, "user_name" | "user_role" | "user_games" | "user_disabled" | "channel_rows">;
const COLUMNS = "id, project_id, name, schedule, content, channels, last_sent, last_error, created_by, created_at";

const listed = ({ origin: _origin, ...r }: Stored) => ({
	...r,
	schedule: JSON.parse(r.schedule) as Schedule,
	content: JSON.parse(r.content) as ReportContent,
	channels: JSON.parse(r.channels) as string[],
});

// The game the route is about, or null for the portfolio; a portfolio route also needs the whole deployment.
function scopeOf(c: RouteCtx): string | null {
	const game = c.params.game ?? null;
	if (game === null && !canManageDeployment(c.p))
		throw new HttpError(403, "Only members with access to every game can keep portfolio reports.");
	return game;
}
const listPath = (game: string | null) => (game === null ? "/reports" : `/games/${game}/reports`);

async function storedRow(c: RouteCtx, game: string | null): Promise<Stored> {
	const row = await c.env.DB.prepare(`SELECT ${COLUMNS}, origin FROM reports WHERE id = ? AND project_id IS ?`)
		.bind(c.params.report, game)
		.first<Stored>();
	if (!row) throw new HttpError(404, "No such report.");
	return row;
}

async function fullRow(c: RouteCtx, game: string | null): Promise<ReportRow> {
	const row = await c.env.DB.prepare(`${selectRows()} WHERE r.id = ? AND r.project_id IS ?`)
		.bind(c.params.report, game)
		.first<ReportRow>();
	if (!row) throw new HttpError(404, "No such report.");
	return row;
}

/** The reports in scope, and the channels one can send to: their id, name and kind, never their address. */
export async function list(c: RouteCtx) {
	const game = scopeOf(c);
	const { results } = await c.env.DB.prepare(
		`SELECT ${COLUMNS}, origin FROM reports WHERE project_id IS ? ORDER BY created_at, id`,
	)
		.bind(game)
		.all<Stored>();
	const channels = await c.env.DB.prepare("SELECT id, name, kind FROM channels ORDER BY created_at, rowid").all<{
		id: string;
		name: string;
		kind: string;
	}>();
	return json({ reports: results.map(listed), channels: channels.results });
}

// Who a report (or an alert) saved by this request belongs to. Only a signed-in member or the admin token: it sends
// what its maker can see, so one set up by an API token or a share link would outlive what they were allowed.
export function makerId(
	c: RouteCtx,
	refused = "Set up reports while signed in: a report sends what the member who set it up can see.",
): string {
	if (c.p.kind === "admin_token") return "admin_token";
	if (c.p.kind === "user" && c.p.id) return `user:${c.p.id}`;
	throw new HttpError(403, refused);
}

async function readReport(c: RouteCtx, game: string | null) {
	const b = await body(c.req);
	const name = typeof b.name === "string" ? b.name.trim() : "";
	if (!name || name.length > MAX_NAME) throw bad(`Send name as text, up to ${MAX_NAME} characters.`);
	const schedule = checkSchedule(b.schedule);
	const content = await checkContent(c.env.DB, b.content, game);
	const channels = await checkChannelIds(c.env.DB, b.channels, "A report", listPath(game), MAX_ALERT_CHANNELS);
	return { name, schedule, content, channels };
}

/** Adds a report; at most MAX_SCOPE_REPORTS in its game (or the portfolio) and MAX_REPORTS in the deployment. */
export async function create(c: RouteCtx) {
	const game = scopeOf(c);
	const by = makerId(c);
	const { name, schedule, content, channels } = await readReport(c, game);
	const id = `rp_${randomHex(8)}`;
	// The limit is checked in the insert itself, so two at once can't both take the last place.
	const { meta } = await c.env.DB.prepare(
		`INSERT INTO reports (id, project_id, name, schedule, content, channels, created_by, origin, created_at)
		SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
		WHERE (SELECT COUNT(*) FROM reports) < ?10 AND (SELECT COUNT(*) FROM reports WHERE project_id IS ?2) < ?11`,
	)
		.bind(
			id,
			game,
			name,
			JSON.stringify(schedule),
			JSON.stringify(content),
			JSON.stringify(channels),
			by,
			c.url.origin,
			Date.now(),
			MAX_REPORTS,
			MAX_SCOPE_REPORTS,
		)
		.run();
	if (!meta.changes) {
		const all = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM reports").first<{ n: number }>();
		throw new HttpError(
			409,
			(all?.n ?? 0) >= MAX_REPORTS
				? `A deployment has at most ${MAX_REPORTS} reports. Delete one to add another.`
				: `A game, and the portfolio, each have at most ${MAX_SCOPE_REPORTS} reports. Delete one of this one's to add another.`,
		);
	}
	c.params.report = id;
	return json({ id, report: listed(await storedRow(c, game)) }, { status: 201 });
}

/** Changes a report. It becomes the editor's: from now on it sends what they can see. */
export async function update(c: RouteCtx) {
	const game = scopeOf(c);
	const by = makerId(c);
	const { name, schedule, content, channels } = await readReport(c, game);
	const { meta } = await c.env.DB.prepare(
		`UPDATE reports SET name = ?, schedule = ?, content = ?, channels = ?, created_by = ?, origin = ?, last_error = NULL
		WHERE id = ? AND project_id IS ?`,
	)
		.bind(
			name,
			JSON.stringify(schedule),
			JSON.stringify(content),
			JSON.stringify(channels),
			by,
			c.url.origin,
			c.params.report,
			game,
		)
		.run();
	if (!meta.changes) throw new HttpError(404, "No such report.");
	return json({ report: listed(await storedRow(c, game)) });
}

export async function remove(c: RouteCtx) {
	const game = scopeOf(c);
	const { meta } = await c.env.DB.prepare("DELETE FROM reports WHERE id = ? AND project_id IS ?")
		.bind(c.params.report, game)
		.run();
	if (!meta.changes) throw new HttpError(404, "No such report.");
	return json({ ok: true });
}

// The report with its maker, refused with 409 when it can't be sent as them now.
async function sendable(c: RouteCtx) {
	const row = await fullRow(c, scopeOf(c));
	const maker = makerOf(c.env, row);
	const why = refusal(row, maker);
	if (why || !maker) throw new HttpError(409, why ?? "Not sent.");
	return { row, maker };
}

/** Sends the report now to its channels, as its schedule would. Sending counts for the slot it falls in. */
export async function sendNow(c: RouteCtx) {
	const { row, maker } = await sendable(c);
	const deliveries = await sendReport(c.env, row, maker, Date.now());
	return json({ ok: deliveries.every((d) => d.ok), deliveries });
}

/** The report as it would be sent now: its subject, HTML and text. Sends nothing. */
export async function preview(c: RouteCtx) {
	const { row, maker } = await sendable(c);
	const msg = await renderReport(
		c.env,
		{
			project_id: row.project_id,
			name: row.name,
			schedule: scheduleOf(row),
			content: JSON.parse(row.content) as ReportContent,
			by: maker,
		},
		Date.now(),
		c.url.origin,
	);
	return json({ subject: msg.subject, html: msg.html ?? "", text: msg.text });
}
