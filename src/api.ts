// Admin JSON API handlers and sign-in, used by the admin app.

import { INSTALL_ID, isPlatform, isRuntime, NAME, PLATFORMS, RUNTIMES } from "../sdk/wire.ts";
import { ACCESS_LOGOUT, ACCESS_ONLY, accessEmail, accessOn } from "./access.ts";
import {
	authenticate,
	digest,
	knownBrowser,
	knownBrowserCookie,
	same,
	seesGame,
	sessionCookie,
	sessionResponse,
	sessionValue,
	sharedBy,
	signIn,
} from "./auth.ts";
import { type Dim, METRIC } from "./catalogue.ts";
import {
	ConfigError,
	deleteExperiment,
	gameChanges,
	getConfig,
	listExperiments,
	publishConfig,
	rolloutVariant,
	saveExperiment,
} from "./config.ts";
import {
	databaseBytes,
	eraseInstall,
	eraseProject,
	listProjects,
	projectQuery,
	putSetting,
	RETENTION_DAYS,
	randomHex,
	readArrangement,
	retireKey,
	rotateKey,
	setUpGame,
	updateProject,
	writeArrangement,
} from "./db.ts";
import { DEMO_ID, DEMO_PARTS, seedDemo, simulateLive } from "./demo.ts";
import { changeStatus, type ErrorStatus, errorDetail, isStatus, listErrors, readChange, STATUSES } from "./errors.ts";
import { eventPage, eventQuery, installPage, installQuery, openCursor, sealCursor } from "./export.ts";
import { reportingCurrency } from "./fx.ts";
import { HttpError, SIGN_IN_OFF } from "./http.ts";
import { allowed, clientAddress, SIGN_IN, SIGN_IN_ACCOUNT } from "./limit.ts";
import {
	addDays,
	type Ctx,
	type Filters,
	type Grain,
	health,
	insights,
	judgeExperiments,
	live,
	MetricError,
	meta,
	newInstallsPerDay,
	periodActive,
	runMetric,
	type Summary,
	summary,
	today,
} from "./metrics.ts";
import { mailStatus } from "./notify.ts";
import { onePlayer, recentPlayers } from "./players.ts";
import { can, canAddGames, canEditTemplates, canManageDeployment } from "./roles.ts";
import { dispatch, type PublicCtx, type RouteCtx } from "./routes.ts";
import { deleteSaved, getSaved, listSaved, putSaved, SavedError, type SavedKind } from "./saved.ts";
import {
	checkMatcher,
	checkSegment,
	type FunnelDef,
	isDate,
	MAX_COMPARED,
	MAX_MATCHER_BYTES,
	type SegmentDef,
	SegmentError,
} from "./segments.ts";
import { readMap, saveMap } from "./sourcemaps.ts";
import { edgeCache } from "./status.ts";
import { asText, ID } from "./validate.ts";

export const json = (data: unknown, init?: { status?: number; headers?: Record<string, string> }) =>
	Response.json(data, { ...init, headers: { "cache-control": "no-store", ...init?.headers } });

const BAD_RANGE = "from and to must be YYYY-MM-DD days, from before to.";

function filters(p: URLSearchParams): Filters {
	const to = p.get("to") ?? today();
	// Real calendar days only: 2026-13-01 can't be counted back from, and 2026-02-31 must not quietly become 3 March.
	if (!isDate(to)) throw new HttpError(400, BAD_RANGE);
	const from = p.get("from") ?? addDays(to, -29);
	if (!isDate(from) || from > to) throw new HttpError(400, BAD_RANGE);
	if (Date.parse(to) - Date.parse(from) > 366 * 86400000) throw new HttpError(400, "The range can be at most a year.");
	const platform = p.get("platform") || null;
	if (platform && !isPlatform(platform)) throw new HttpError(400, `platform must be one of ${PLATFORMS.join(", ")}.`);
	const runtime = p.get("runtime") || null;
	if (runtime && !isRuntime(runtime)) throw new HttpError(400, `runtime must be one of ${RUNTIMES.join(", ")}.`);
	return {
		from,
		to,
		platform,
		runtime,
		version: p.get("version") || null,
		country: p.get("country") || null,
		source: p.get("source") || null,
	};
}

export async function body(req: Request): Promise<Record<string, unknown>> {
	try {
		const b = await req.json();
		if (b && typeof b === "object" && !Array.isArray(b)) return b as Record<string, unknown>;
	} catch {
		/* fall through */
	}
	throw new HttpError(400, "Send a JSON object.");
}

const isId = (v: unknown): v is string => typeof v === "string" && NAME.test(v);

// A widget holds what a metric request would send (see Widget in the admin), so each part is checked as the request's
// own parameter is, and a saved widget always runs. Ids are checked for shape only: a deleted segment or funnel is
// the read's to report (see dashboards). Returns the widget as it is stored: its events as checkMatcher gives them back
// (type, name and status only), and without what the read works out.
function checkWidget(w: Record<string, unknown>): Record<string, unknown> {
	const def = typeof w.metric === "string" ? METRIC[w.metric] : undefined;
	if (!def) throw new HttpError(400, "Each widget needs a known metric.");
	if (w.segment !== undefined && !isId(w.segment))
		throw new HttpError(400, "A widget's segment must be a saved segment's id.");
	const { segments } = w;
	if (
		segments !== undefined &&
		!(
			Array.isArray(segments) &&
			segments.length <= MAX_COMPARED &&
			segments.every(isId) &&
			new Set(segments).size === segments.length
		)
	)
		throw new HttpError(
			400,
			`A widget's segments must be a list of up to ${MAX_COMPARED} saved segments' ids, each once.`,
		);
	// Comparing draws one line per segment, so only a one-line chart (a series or curve with no breakdown) can.
	if (segments !== undefined && (w.dim || (def.kind !== "series" && def.kind !== "curve")))
		throw new HttpError(
			400,
			"A widget compares segments (segments) only on a chart of one line: a series or curve with no dim.",
		);
	if (segments !== undefined && w.segment !== undefined)
		throw new HttpError(400, "A widget takes segment or segments, not both: one segment narrows, several compare.");
	// The admin draws a widget's dim, title and event as they are stored, in every game a template reaches.
	if (w.dim !== undefined && w.dim !== null && !def.dims?.some((d) => d === w.dim)) {
		const dims = def.dims ?? [];
		throw new HttpError(
			400,
			dims.length
				? `A ${def.title} widget can be split by ${dims.slice(0, -1).join(", ")}${dims.length > 1 ? " or " : ""}${dims.at(-1)}, or not at all.`
				: `A ${def.title} widget can't be split: leave dim out.`,
		);
	}
	if (w.title !== undefined && typeof w.title !== "string") throw new HttpError(400, "A widget's title must be text.");
	if (w.event !== undefined && w.event !== null && !(typeof w.event === "string" && w.event.length <= 200))
		throw new HttpError(400, "A widget's event must be an event name of up to 200 characters.");
	if (w.grain !== undefined && w.grain !== "day" && w.grain !== "hour")
		throw new HttpError(400, "A widget's grain must be day or hour.");
	if (w.funnel !== undefined && w.funnel !== null && !isId(w.funnel))
		throw new HttpError(400, "A widget's funnel must be a saved funnel's id.");
	if (def.needs === "funnel" && !w.funnel)
		throw new HttpError(400, `A ${def.title} widget needs funnel: a saved funnel's id.`);
	if (w.field !== undefined && w.field !== null && !isId(w.field))
		throw new HttpError(400, "A widget's field must be a field name: up to 64 letters, digits or . _ : / -.");
	if (w.dim === "field" && !w.field)
		throw new HttpError(400, "A widget split by field needs field: the name of the field, like hero.");
	if (def.needs === "field" && !w.field)
		throw new HttpError(400, `A ${def.title} widget needs field: the name of a numeric event field, like score.`);
	if (def.needs === "retention" && !(w.start && w.back))
		throw new HttpError(400, `A ${def.title} widget needs start and back: the events counted from and back to.`);
	// A retention chart's events are checked as a request's start and back are, so a saved one always runs.
	const out = Object.fromEntries(Object.entries(w).filter(([k]) => !WORKED_OUT.has(k)));
	for (const k of ["start", "back"] as const) {
		const m = w[k];
		if (m === undefined) continue;
		if (new TextEncoder().encode(JSON.stringify(m)).length > MAX_MATCHER_BYTES)
			throw new HttpError(
				400,
				`A widget's ${k} is at most 1 KB of JSON: an event type with an optional name and status.`,
			);
		try {
			out[k] = checkMatcher(m);
		} catch (e) {
			throw e instanceof SegmentError ? new HttpError(400, `A widget's ${k}: ${e.message}`) : e;
		}
	}
	return out;
}

// What the read works out about a widget (see dashboards); a layout sent back with it doesn't store it.
const WORKED_OUT = new Set(["segment_deleted", "segments_deleted", "funnel_deleted"]);

function checkLayout(layout: unknown): string {
	if (!Array.isArray(layout) || layout.length > 40) throw new HttpError(400, "A dashboard holds up to 40 widgets.");
	const checked = layout.map((w: unknown) => {
		if (!w || typeof w !== "object" || Array.isArray(w)) throw new HttpError(400, "Each widget needs a known metric.");
		return checkWidget(w as Record<string, unknown>);
	});
	const text = JSON.stringify(checked);
	if (text.length > 32000) throw new HttpError(400, "Dashboard is too large.");
	return text;
}

// The public demo never looks at a token or a database: visitors read canned static files.
export const isDemoHost = (env: Env, url: URL) => !!env.DEMO_HOST && url.hostname === env.DEMO_HOST;

// A segment definition sent inline (seg=) is at most this many bytes of JSON; a bigger one is saved and named instead.
const MAX_INLINE_SEGMENT = 2048;

// The segment a request narrows to: a saved one by id (segment=), or a definition sent along (seg=). Either comes
// from outside, so a saved id is looked up in this game only and an inline definition is checked like a saved one.
async function requestSegment(c: RouteCtx): Promise<SegmentDef | null> {
	const p = c.url.searchParams;
	const id = p.get("segment") || null;
	const inline = p.get("seg") || null;
	if (id && inline)
		throw new HttpError(400, "Send either segment (a saved segment's id) or seg (a definition), not both.");
	if (id) {
		if (!NAME.test(id)) throw new HttpError(400, "segment must be a saved segment's id.");
		const saved = await getSaved(c.env.DB, "segment", c.params.game, id);
		if (!saved)
			throw new HttpError(404, `No segment "${id}" in this game. GET /api/games/${c.params.game}/segments lists them.`);
		return saved.def;
	}
	if (!inline) return null;
	if (new TextEncoder().encode(inline).length > MAX_INLINE_SEGMENT)
		throw new HttpError(400, "seg is at most 2 KB of JSON. Save the segment and send segment=<id> instead.");
	let def: unknown;
	try {
		def = JSON.parse(inline);
	} catch {
		throw new HttpError(400, 'seg must be a segment definition as JSON, like {"match":"all","rules":[...]}.');
	}
	return checkSegment(def);
}

// The funnel a custom_funnel request runs: a saved one, looked up in this game only.
async function requestFunnel(c: RouteCtx): Promise<FunnelDef | null> {
	const id = c.url.searchParams.get("funnel") || null;
	if (!id) return null;
	if (!NAME.test(id)) throw new HttpError(400, "funnel must be a saved funnel's id.");
	const saved = await getSaved(c.env.DB, "funnel", c.params.game, id);
	if (!saved)
		throw new HttpError(404, `No funnel "${id}" in this game. GET /api/games/${c.params.game}/funnels lists them.`);
	return saved.def;
}

// The event field field_value_dist reads, or dim=field splits by, named by field=: checked here (and again by runMetric)
// because it ends up in a json path. Without either, it is ignored.
function requestField(c: RouteCtx): string | null {
	const field = c.url.searchParams.get("field") || null;
	if (field && !NAME.test(field))
		throw new HttpError(400, "field must be a field name: up to 64 letters, digits or . _ : / -.");
	return field;
}

// The events event_retention counts from and back to: two matchers sent as JSON (start= and back=), checked like a
// segment's. They come from outside, so each is capped at 1 KB (a matcher is far smaller) before it is parsed.
function requestRetention(c: RouteCtx): Ctx["retention"] {
	const p = c.url.searchParams;
	const sent = { start: p.get("start") || null, back: p.get("back") || null };
	if (!sent.start && !sent.back) return null;
	if (!sent.start || !sent.back) throw new HttpError(400, "Send both start and back, or neither.");
	const read = (name: "start" | "back", text: string) => {
		if (new TextEncoder().encode(text).length > MAX_MATCHER_BYTES)
			throw new HttpError(400, `${name} is at most 1 KB of JSON: an event type with an optional name and status.`);
		let json: unknown;
		try {
			json = JSON.parse(text);
		} catch {
			throw new HttpError(
				400,
				`${name} must be an event matcher as JSON, like {"type":"design","name":"tutorial_done"}.`,
			);
		}
		try {
			return checkMatcher(json);
		} catch (e) {
			throw e instanceof SegmentError ? new HttpError(400, `${name}: ${e.message}`) : e;
		}
	};
	return { start: read("start", sent.start), back: read("back", sent.back) };
}

async function metricCtx(c: RouteCtx): Promise<Ctx> {
	const { env } = c;
	const id = c.params.game;
	const p = c.url.searchParams;
	const dim = (p.get("dim") || null) as Dim | null;
	const event = p.get("event") || null;
	if (event && event.length > 200) throw new HttpError(400, "event is too long.");
	return { db: env.DB, id, f: filters(p), dim, event, segment: await requestSegment(c) };
}

export async function login(c: PublicCtx): Promise<Response> {
	const { req, env, url } = c;
	if (accessOn(env)) throw new HttpError(403, ACCESS_ONLY);

	// Slows token guessing to 10 tries a minute per address. The address is only the limiter's short-lived counter
	// key: it is never written to D1, KV or logs.
	// ponytail: only the sign-in form is limited; Bearer calls rely on ADMIN_TOKEN being long and random.
	if (!(await allowed(env.LOGIN_LIMITER, clientAddress(req, !!env.LOGIN_LIMITER), SIGN_IN)))
		throw new HttpError(429, "Too many sign-in tries. Wait a minute and try again.");
	const { token, email, password } = await body(req);
	let cookie: string;
	let known: string | undefined;
	if (typeof email === "string" && typeof password === "string") {
		if (!env.ADMIN_TOKEN) throw new HttpError(503, SIGN_IN_OFF);
		// Counted for unknown emails too, so the limit says nothing about who is a member.
		// A browser this member signed in from before has a count of its own, which strangers can't use up.
		const browser = await knownBrowser(req, env, email);
		const account = browser ? `browser:${browser}` : `account:${await digest(email.trim().toLowerCase())}`;
		if (!(await allowed(env.LOGIN_ACCOUNT_LIMITER, account, SIGN_IN_ACCOUNT)))
			throw new HttpError(429, "Too many sign-in tries for this email. Wait a minute and try again.");
		const signed = await signIn(env, email, password);
		if (!signed) throw new HttpError(401, "That email or password doesn't match.");
		cookie = signed.cookie;
		known = await knownBrowserCookie(env, url, email);
	} else {
		if (typeof token !== "string" || !env.ADMIN_TOKEN || !(await same(token, env.ADMIN_TOKEN)))
			throw new HttpError(401, "That token doesn't match this deployment's ADMIN_TOKEN.");
		cookie = await sessionValue(env.ADMIN_TOKEN);
	}
	return sessionResponse(url, cookie, known);
}

/** Ends the session on the server too, so a copied cookie stops working: a member's sign-out bumps users.gen, which
 *  ends their sessions on every device; the admin token's sign-out ends every admin-token session issued before it. */
export async function logout(c: PublicCtx): Promise<Response> {
	const p = await authenticate(c.req, c.env);
	if (p?.kind === "user" && p.id !== null)
		await c.env.DB.prepare("UPDATE users SET gen = gen + 1 WHERE id = ?").bind(p.id).run();
	else if (p?.kind === "admin_token" && !c.req.headers.get("authorization"))
		await putSetting(c.env.DB, "admin:signed-out", String(Date.now()));
	// With Cloudflare Access the browser ends Access's own session too.
	return json(accessOn(c.env) ? { ok: true, logout: ACCESS_LOGOUT } : { ok: true }, {
		headers: { "set-cookie": sessionCookie(c.url, "", 0) },
	});
}

/** How this deployment signs in, before anyone has: with Cloudflare Access, also as whom Access let this browser
 *  through, so the sign-in page can say why that address isn't let in, and, while there are no members at all, where
 *  the admin token adds the first one (an address Access doesn't guard). */
export async function signInCheck(c: PublicCtx): Promise<Response> {
	const email = await accessEmail(c.req, c.env);
	const none = !!email && !(await c.env.DB.prepare("SELECT 1 FROM users LIMIT 1").first());
	return json({
		access: accessOn(c.env),
		email,
		...(none ? { first: `${c.env.INGEST_URL || c.url.origin}/api/users` } : {}),
	});
}

export async function me(c: RouteCtx): Promise<Response> {
	// A share link learns which game it reads, and nothing about the deployment.
	if (c.p.kind === "share") return json({ ok: true, kind: c.p.kind, name: c.p.name, role: c.p.role, games: c.p.games });
	return json({
		ok: true,
		kind: c.p.kind,
		id: c.p.kind === "user" ? c.p.id : null,
		name: c.p.name,
		role: c.p.role,
		games: c.p.games,
		ingest_url: c.env.INGEST_URL || c.url.origin,
		demo_id: DEMO_ID,
		// Signed in through Cloudflare Access: no passwords, and sign-out goes through Access.
		access: accessOn(c.env),
		// email: mail can go out (the Email Service binding and a From address), so invite links are emailed too.
		// ai: the agent has a model, the Workers AI binding or a provider at AI_BASE_URL (src/agent.ts binding()), so the
		// admin offers it. The generated Env says the binding is always there, but a deployment can drop it from
		// wrangler.jsonc, and celld has none.
		features: {
			email: (await mailStatus(c.env, c.env.DB, c.url.hostname)).ready,
			ai: Reflect.get(c.env, "AI") !== undefined || !!c.env.AI_BASE_URL,
		},
		// The size of the database every game shares, for who can do something about it: full, it takes no more events.
		...(canManageDeployment(c.p) ? { database_bytes: await databaseBytes(c.env.DB) } : {}),
	});
}

// Each of the last 7 days' active installs, oldest first: the sparkline on the games list (and the Portfolio).
async function weekOfPlayers(db: D1Database, id: string): Promise<number[]> {
	const since = addDays(today(), -6);
	const days = await projectQuery<{ day: string; n: number }>(
		db,
		id,
		"SELECT day, COUNT(DISTINCT install_id) AS n FROM ev WHERE day >= :since GROUP BY day",
		{ since },
	);
	const byDay = new Map(days.map((d) => [d.day, d.n]));
	return Array.from({ length: 7 }, (_, i) => byDay.get(addDays(since, i)) ?? 0);
}

export async function games(c: RouteCtx): Promise<Response> {
	const { env } = c;

	const games = await Promise.all(
		(await listProjects(env.DB))
			.filter((p) => seesGame(c.p, p.id))
			.map(async (p) => ({
				id: p.id,
				name: p.name,
				created_at: p.created_at,
				week: await weekOfPlayers(env.DB, p.id),
			})),
	);
	return json({ games });
}

// The headline figures each portfolio row shows, from the game's summary.
const PORTFOLIO_FIGURES = ["dau", "new_installs", "d1", "d7", "sessions", "revenue", "error_free_sessions"] as const;
const figures = (s: Summary["current"]) => Object.fromEntries(PORTFOLIO_FIGURES.map((k) => [k, s[k]]));

// One game's row of the Portfolio: the headline numbers of the last 7 or 30 days and of the period before, from the
// game's own summary (so a row can never disagree with the game's Overview). The admin asks for each row on its own,
// so each is one invocation within D1's query limit however many games there are (R3-24); it adds the Total up itself.
// ponytail: every row is a summary() each time the page opens; past 50 games, serve a daily snapshot (phase 5) instead.
export async function portfolioRow(c: RouteCtx): Promise<Response> {
	const asked = c.url.searchParams.getAll("days");
	if (asked.length > 1 || !["7", "30"].includes(asked[0] ?? "7")) throw new HttpError(400, "days must be 7 or 30.");
	const days = asked[0] === "30" ? 30 : 7;
	const to = today();
	const f: Filters = { from: addDays(to, 1 - days), to, platform: null, runtime: null, version: null, country: null };
	const s = await summary({ db: c.env.DB, id: c.params.game, f, dim: null, event: null, segment: null });
	return json({
		id: c.params.game,
		name: c.game?.name,
		days,
		from: f.from,
		to,
		// With a reporting currency every row's revenue is in it, so the admin's Total is one sum.
		currency: s.currency,
		converted: s.converted,
		current: figures(s.current),
		previous: figures(s.previous),
	});
}

export async function createGame(c: RouteCtx): Promise<Response> {
	if (!canAddGames(c.p)) throw new HttpError(403, "Only members with access to every game can add games.");
	const { req, env } = c;

	const name = asText((await body(req)).name).trim();
	if (!name || name.length > 80) throw new HttpError(400, "Give the game a name (up to 80 characters).");
	const g = await setUpGame(env.DB, env.KEYS, name, `ui:${randomHex(8)}`);
	return json({ id: g.id, name: g.name, key: g.key }, { status: 201 });
}

export async function demo(c: RouteCtx): Promise<Response> {
	if (!can(c.p, "manage_games", DEMO_ID)) throw new HttpError(403, "Your role can't do that.");
	const { req, env } = c;

	const part = Number((await body(req)).part ?? 0);
	if (!Number.isInteger(part) || part < 0 || part >= DEMO_PARTS)
		throw new HttpError(400, `part must be 0-${DEMO_PARTS - 1}.`);
	await seedDemo(env, part);
	return json({ id: DEMO_ID, part, parts: DEMO_PARTS, done: part === DEMO_PARTS - 1 });
}

// Renames a game, sets how long it keeps its events, or both: whichever the body names.
export async function updateGame(c: RouteCtx): Promise<Response> {
	const { req, env, game: g } = c;
	const id = c.params.game;
	const b = await body(req);
	const change: { name?: string; retention?: number | null } = {};
	if (b.name !== undefined) {
		const name = asText(b.name).trim();
		if (!name || name.length > 80) throw new HttpError(400, "Give the game a name (up to 80 characters).");
		change.name = name;
	}
	if (b.retention_days !== undefined) {
		const days = b.retention_days;
		const { min, max } = RETENTION_DAYS;
		if (days !== null && !(Number.isInteger(days) && typeof days === "number" && days >= min && days <= max))
			throw new HttpError(
				400,
				`retention_days must be a whole number of days from ${min} to ${max}, or null to keep events.`,
			);
		change.retention = days;
	}
	if (change.name === undefined && change.retention === undefined)
		throw new HttpError(400, "Send name, retention_days or both.");
	await updateProject(env.DB, id, change);
	return json({
		...g,
		...(change.name === undefined ? {} : { name: change.name }),
		...(change.retention === undefined ? {} : { retention_days: change.retention }),
	});
}

// A new key for the game. The old one works beside it until it is turned off, one old key at a time.
export async function rotateGameKey(c: RouteCtx): Promise<Response> {
	const g = c.game!;
	if (g.id === DEMO_ID) throw new HttpError(400, "The demo game keeps its key: the example page uses it.");
	const key = g.previous_key === null ? await rotateKey(c.env.DB, c.env.KEYS, g) : null;
	if (key === null)
		throw new HttpError(409, "This game already has an old key that still works. Turn off the old key first.");
	return json({ public_key: key, previous_key: g.public_key });
}

export async function retireGameKey(c: RouteCtx): Promise<Response> {
	const g = c.game!;
	if (g.previous_key === null) throw new HttpError(409, "This game has no old key to turn off.");
	await retireKey(c.env.DB, c.env.KEYS, g.id, g.previous_key);
	return json({ public_key: g.public_key, previous_key: null });
}

// Erases one install of the game on request (a player asking for their data to go). The id is checked as the event
// endpoint checks it; one the game holds nothing for is 404, so a typo isn't reported as done. The audit keeps the
// id's SHA-256, never the id (src/routes.ts). A very heavy install answers more: true, and the caller asks again.
export async function eraseGameInstall(c: RouteCtx): Promise<Response> {
	const install = c.params.install;
	if (!ID.test(install))
		throw new HttpError(400, "An install id is 8 to 64 letters, digits, _ or -, as the game's SDK shows it.");
	const done = await eraseInstall(c.env.DB, c.params.game, install);
	if (!done.rows) throw new HttpError(404, "No such install in this game: nothing was erased.");
	return json({ events: done.events, more: done.more });
}

export async function deleteGame(c: RouteCtx): Promise<Response> {
	const { req, env } = c;
	const g = c.game!;
	const id = c.params.game;

	if ((await body(req)).confirm !== g.name) throw new HttpError(400, "Type the game's name to confirm.");
	await eraseProject(env.DB, env.KEYS, id);
	return json({ ok: true });
}

// Every chart reads its period's events again, which is most of what D1 bills. So the same question within a few minutes
// gets the same answer, kept in the edge cache: for every member who may ask it (dispatch has checked that by now), at
// one Cloudflare location. The key is the whole question as the engine gets it (dates, filters, a segment's and a
// funnel's own steps, the reporting currency), so changing any of them asks anew.
// ponytail: only the admin's charts. The agent tools and reports still read each time; wrap theirs if they add up.
const ANSWER_SECONDS = 300;
// A game with fewer players than this reads little, and its maker is often watching for the event just sent.
const KEPT_FROM_PLAYERS = 50;

async function answer(c: RouteCtx, asked: Ctx, what: string, make: (ctx: Ctx) => Promise<unknown>): Promise<Response> {
	const cache = edgeCache();
	if (!cache) return json(await make(asked));
	const ctx: Ctx = { ...asked, reporting: await reportingCurrency(asked.db) };
	const { db: _db, memo: _memo, ...question } = ctx;
	const key = `${c.url.origin}/api/answers/${await digest(JSON.stringify([what, question]))}`;
	const kept = await cache.match(key);
	if (kept) return json(await kept.json());
	const data = await make(ctx);
	const [players] = await projectQuery<{ n: number }>(
		asked.db,
		asked.id,
		`SELECT COUNT(*) AS n FROM (SELECT 1 FROM inst LIMIT ${KEPT_FROM_PLAYERS})`,
	);
	if (players.n >= KEPT_FROM_PLAYERS)
		await cache.put(key, json(data, { headers: { "cache-control": `public, max-age=${ANSWER_SECONDS}` } }));
	return json(data);
}

export async function gameSummary(c: RouteCtx): Promise<Response> {
	// memo: the findings read some of what the summary read, so they share it.
	return answer(c, { ...(await metricCtx(c)), memo: new Map() }, "summary", async (ctx) => {
		const s = await summary(ctx);
		return { ...s, insights: await insights(ctx, s) };
	});
}

export async function simulate(c: RouteCtx): Promise<Response> {
	const { env } = c;
	const id = c.params.game;

	if (id !== DEMO_ID)
		throw new HttpError(400, "Simulated players are only for the demo game, so real data stays clean.");
	return json({ events: await simulateLive(env) });
}

export async function dashboards(c: RouteCtx): Promise<Response> {
	const { env } = c;
	const id = c.params.game;

	const { results } = await env.DB.prepare(
		"SELECT id, name, layout, position, updated_at FROM dashboards WHERE project_id = ? ORDER BY position, updated_at",
	)
		.bind(id)
		.all<{ id: string; name: string; layout: string; position: number; updated_at: number }>();
	// A widget whose saved segment is gone is told so: the admin then draws it unsegmented under "segment deleted".
	// Only an explicit segment= request answers 404; a dashboard keeps working.
	const saved = new Set((await listSaved(env.DB, "segment", id)).map((s) => s.id));
	// A funnel chart can't run without its funnel, so one that is gone is told so and asks for nothing.
	const funnels = new Set((await listSaved(env.DB, "funnel", id)).map((f) => f.id));
	// A comparison leaves out (and names) the segments that are gone, and keeps drawing the others.
	const widgets = (layout: string) =>
		(JSON.parse(layout) as Record<string, unknown>[]).map((stored) => {
			const w = Object.fromEntries(Object.entries(stored).filter(([k]) => !WORKED_OUT.has(k)));
			const ids: unknown[] = Array.isArray(w.segments) ? w.segments : [];
			const gone = ids.filter((id) => typeof id === "string" && !saved.has(id));
			return {
				...w,
				...(typeof w.segment === "string" && !saved.has(w.segment) ? { segment_deleted: true } : {}),
				...(gone.length ? { segments_deleted: gone } : {}),
				...(typeof w.funnel === "string" && !funnels.has(w.funnel) ? { funnel_deleted: true } : {}),
			};
		});
	// A share link sees its own dashboard only, and not how the game arranges the others.
	const share = c.p.kind === "share";
	const shown = share ? results.filter((d) => d.id === c.p.dashboard) : results;
	return json({
		dashboards: shown.map((d) => ({ ...d, layout: widgets(d.layout) })),
		...(share ? {} : await readArrangement(env.DB, id)),
	});
}

const MAX_ARRANGED = 500;
const dashboardIds = (v: unknown): v is string[] =>
	Array.isArray(v) &&
	v.length <= MAX_ARRANGED &&
	v.every((id) => typeof id === "string" && DASHBOARD_ID.test(id)) &&
	new Set(v).size === v.length;

export async function arrangeDashboards(c: RouteCtx): Promise<Response> {
	const { order, hidden } = await body(c.req);
	if (!dashboardIds(order) || !dashboardIds(hidden))
		throw new HttpError(
			400,
			`Send order and hidden, each a list of up to ${MAX_ARRANGED} different dashboard ids. Two empty lists go back to the usual order.`,
		);
	await writeArrangement(c.env.DB, c.params.game, { order, hidden });
	return json({ order, hidden });
}

// --- share links: a dashboard shown read-only to whoever holds the link, without an account

const DASHBOARD_ID = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_SHARE_DAYS = 365;

// The live links only: a revoked or expired one no longer opens anything.
export async function shares(c: RouteCtx): Promise<Response> {
	const { results } = await c.env.DB.prepare(
		`SELECT id, dashboard, created_by, created_at, expires_at FROM shares
		 WHERE project_id = ?1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?2) ORDER BY created_at DESC`,
	)
		.bind(c.params.game, Date.now())
		.all<{ id: string; dashboard: string; created_by: string; created_at: number; expires_at: number | null }>();
	return json({ shares: results });
}

// With Cloudflare Access in front of the admin's address, links go out on the event address, which Access doesn't
// guard: whoever opens one has no Access account.
const shareOrigin = (c: RouteCtx) => (accessOn(c.env) && c.env.INGEST_URL ? c.env.INGEST_URL : c.url.origin);

export async function createShare(c: RouteCtx): Promise<Response> {
	const { env } = c;
	const game = c.params.game;
	const b = await body(c.req);
	const days = b.expires_days ?? null;
	if (days !== null && !(typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= MAX_SHARE_DAYS))
		throw new HttpError(
			400,
			`expires_days must be a whole number of days from 1 to ${MAX_SHARE_DAYS}, or left out for a link that doesn't expire.`,
		);
	const dashboard = b.dashboard;
	if (typeof dashboard !== "string" || !DASHBOARD_ID.test(dashboard))
		throw new HttpError(400, "dashboard must be the id of a custom dashboard of this game.");
	// The token is shown once, in the link's hash (which browsers never send to a server), and stored as its hash.
	const token = `mws_${randomHex(32)}`;
	const id = `s_${randomHex(8)}`;
	const expires_at = days === null ? null : Date.now() + days * 86400000;
	// Checking the dashboard and writing the link are one statement, so a dashboard deleted in between is not shared.
	const made = await env.DB.prepare(
		`INSERT INTO shares (project_id, id, token_hash, dashboard, created_by, created_at, expires_at)
		 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
		 WHERE EXISTS (SELECT 1 FROM dashboards WHERE project_id = ?1 AND id = ?4)`,
	)
		.bind(game, id, await digest(token), dashboard, sharedBy(c.p), Date.now(), expires_at)
		.run();
	if (!made.meta.changes)
		throw new HttpError(
			404,
			`No custom dashboard "${dashboard}" in this game. A built-in dashboard is shared once it is duplicated.`,
		);
	return json({ id, dashboard, expires_at, link: `${shareOrigin(c)}/#/s/${token}` }, { status: 201 });
}

export async function revokeShare(c: RouteCtx): Promise<Response> {
	const done = await c.env.DB.prepare(
		"UPDATE shares SET revoked_at = ? WHERE project_id = ? AND id = ? AND revoked_at IS NULL",
	)
		.bind(Date.now(), c.params.game, c.params.share)
		.run();
	if (!done.meta.changes) throw new HttpError(404, "No live share link with that id in this game.");
	return json({ ok: true });
}

// --- dashboard templates: layouts saved once for the whole deployment, that any game starts a dashboard from

const TEMPLATE_OWNERS = "Templates belong to every game: only an owner, or an admin with every game, changes them.";

export async function templates(c: RouteCtx): Promise<Response> {
	const { results } = await c.env.DB.prepare(
		"SELECT id, name, layout, updated_at FROM dashboard_templates ORDER BY name, id",
	).all<{ id: string; name: string; layout: string; updated_at: number }>();
	return json({ templates: results.map((t) => ({ ...t, layout: JSON.parse(t.layout) as unknown })) });
}

export async function saveTemplate(c: RouteCtx): Promise<Response> {
	if (!canEditTemplates(c.p)) throw new HttpError(403, TEMPLATE_OWNERS);
	const b = await body(c.req);
	const name = asText(b.name).trim().slice(0, 60) || "Untitled";
	// Checked as a dashboard's layout is. Segment and funnel ids stay: a game without them shows them as deleted.
	await c.env.DB.prepare(
		`INSERT INTO dashboard_templates (id, name, layout, updated_at) VALUES (?1, ?2, ?3, ?4)
		 ON CONFLICT (id) DO UPDATE SET name = ?2, layout = ?3, updated_at = ?4`,
	)
		.bind(c.params.template, name, checkLayout(b.layout), Date.now())
		.run();
	return json({ ok: true });
}

export async function deleteTemplate(c: RouteCtx): Promise<Response> {
	if (!canEditTemplates(c.p)) throw new HttpError(403, TEMPLATE_OWNERS);
	const done = await c.env.DB.prepare("DELETE FROM dashboard_templates WHERE id = ?").bind(c.params.template).run();
	// Not found answers 404, which the audit log doesn't record: nothing was deleted.
	if (!done.meta.changes) throw new HttpError(404, "No template with that id.");
	return json({ ok: true });
}

// --- saved segments and funnels

export async function savedList(c: RouteCtx, kind: SavedKind): Promise<Response> {
	return json({ [`${kind}s`]: await listSaved(c.env.DB, kind, c.params.game) });
}

export async function savedPut(c: RouteCtx, kind: SavedKind): Promise<Response> {
	const b = await body(c.req);
	return json({ [kind]: await putSaved(c.env.DB, kind, c.params.game, c.params[kind], b.name, b.def) });
}

export async function savedDelete(c: RouteCtx, kind: SavedKind): Promise<Response> {
	await deleteSaved(c.env.DB, kind, c.params.game, c.params[kind]);
	return json({ ok: true });
}

/** How many installs a segment matches among those that played in the last 30 days (the Segments page's live count). */
export async function segmentCount(c: RouteCtx): Promise<Response> {
	const segment = await requestSegment(c);
	if (!segment) throw new HttpError(400, "Send segment=<a saved segment's id> or seg=<a definition as JSON>.");
	const to = today();
	const from = addDays(to, -29);
	const installs = await periodActive({ db: c.env.DB, id: c.params.game, f: { from, to }, segment });
	return json({ installs, from, to });
}

export async function saveDashboard(c: RouteCtx): Promise<Response> {
	const { req, env } = c;
	const id = c.params.game;

	const b = await body(req);
	const name = asText(b.name).trim().slice(0, 60) || "Untitled";
	await env.DB.prepare(
		`INSERT INTO dashboards (project_id, id, name, layout, position, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (project_id, id) DO UPDATE SET name = ?3, layout = ?4, position = ?5, updated_at = ?6`,
	)
		.bind(id, c.params.dashboard, name, checkLayout(b.layout), Number(b.position) || 0, Date.now())
		.run();
	return json({ ok: true });
}

export async function deleteDashboard(c: RouteCtx): Promise<Response> {
	const { env } = c;
	const id = c.params.game;

	// Its share links go with it, so a dashboard saved later under the same id isn't shared by them.
	await env.DB.batch([
		env.DB.prepare("DELETE FROM dashboards WHERE project_id = ? AND id = ?").bind(id, c.params.dashboard),
		env.DB.prepare("DELETE FROM shares WHERE project_id = ? AND dashboard = ?").bind(id, c.params.dashboard),
	]);
	return json({ ok: true });
}

export async function saveConfig(c: RouteCtx): Promise<Response> {
	const { req, env } = c;
	const id = c.params.game;

	const b = await body(req);
	return json(
		await publishConfig(
			env.DB,
			env.KEYS,
			id,
			b.values,
			typeof b.note === "string" ? b.note : null,
			typeof b.expected_version === "number" ? b.expected_version : undefined,
			b.rules,
		),
	);
}

/** Stopped experiments the list judges, most recently stopped first. */
const JUDGED_STOPPED = 20;

export async function experiments(c: RouteCtx): Promise<Response> {
	const { env } = c;
	const id = c.params.game;

	const list = await listExperiments(env.DB, id);
	if (!list.length) return json({ experiments: [] });
	const perDay = await newInstallsPerDay(env.DB, id);
	// Judging a test reads its results, all in one D1 batch, but each is a statement of D1's limits all the same: running
	// tests and drafts (which need no read) are judged, and of the stopped ones only the most recent. The rest come
	// without results.
	const recent = new Set(
		list
			.filter((e) => e.status === "stopped")
			.sort((a, b) => (b.stopped_at ?? 0) - (a.stopped_at ?? 0))
			.slice(0, JUDGED_STOPPED)
			.map((e) => e.id),
	);
	const judged = new Map(
		(
			await judgeExperiments(
				env.DB,
				id,
				list.filter((e) => e.status !== "stopped" || recent.has(e.id)),
				perDay,
			)
		).map((j) => [j.e.id, j]),
	);
	return json({
		experiments: list.map((e) => {
			const j = judged.get(e.id);
			return j ? { ...e, results: j.results, verdict: j.verdict } : { ...e, results: null, verdict: null };
		}),
	});
}

export async function rolloutGameExperiment(c: RouteCtx): Promise<Response> {
	const b = await body(c.req);
	return json(
		await rolloutVariant(
			c.env.DB,
			c.env.KEYS,
			c.params.game,
			c.params.experiment,
			b.variant,
			b.percent,
			b.expected_version,
		),
	);
}

export async function deleteGameExperiment(c: RouteCtx): Promise<Response> {
	const { env } = c;
	const id = c.params.game;

	await deleteExperiment(env.DB, env.KEYS, id, c.params.experiment);
	return json({ ok: true });
}

export async function readGame(c: RouteCtx): Promise<Response> {
	const about = await meta(c.env.DB, c.params.game);
	// A share link's view needs the game's name, its platforms (the one filter it offers) and the currency its money
	// is shown in: never the ingest key or address, or the events, versions and fields an editor works with.
	if (c.p.kind === "share")
		return json({
			id: c.params.game,
			name: c.game?.name,
			meta: { platforms: about.platforms, money: about.money, reporting: about.reporting },
		});
	const changes = await gameChanges(c.env.DB, c.params.game);
	return json({ ...c.game, ingest_url: c.env.INGEST_URL || c.url.origin, meta: about, changes });
}

// grain=hour asks for hourly buckets. Whether the metric and the range allow it is runMetric's to say (and it says why).
function requestGrain(c: RouteCtx): Grain {
	const grain = c.url.searchParams.get("grain") || "day";
	if (grain !== "day" && grain !== "hour") throw new HttpError(400, "grain must be day or hour.");
	return grain;
}

export async function metric(c: RouteCtx): Promise<Response> {
	const ctx = await metricCtx(c);
	const asked: Ctx = {
		...ctx,
		f: { ...ctx.f, grain: requestGrain(c) },
		funnel: await requestFunnel(c),
		retention: requestRetention(c),
		field: requestField(c),
	};
	return answer(c, asked, c.params.metric, (run) => runMetric(run, c.params.metric));
}

// --- raw events out (src/export.ts)

export async function rawEvents(c: RouteCtx): Promise<Response> {
	const q = eventQuery(c.url.searchParams);
	const { game } = c.params;
	const page = await eventPage(c.env.DB, game, { ...q, after: await openCursor(c.env.DB, game, q.after) });
	return json({
		events: page.events.map(({ rid: _, ...e }) => e),
		next: await sealCursor(c.env.DB, game, page.next),
	});
}

export async function rawInstalls(c: RouteCtx): Promise<Response> {
	return json(await installPage(c.env.DB, c.params.game, installQuery(c.url.searchParams)));
}

export async function recentInstalls(c: RouteCtx): Promise<Response> {
	return json({ players: await recentPlayers(c.env.DB, c.params.game) });
}

export async function oneInstall(c: RouteCtx): Promise<Response> {
	const { game, install } = c.params;
	if (!INSTALL_ID.test(install)) throw new HttpError(400, "That is not an install id, as installId() gives it.");
	const found = await onePlayer(c.env.DB, game, install);
	if (!found) throw new HttpError(404, "This game knows no such install.");
	return json(found);
}

export async function mapSave(c: RouteCtx): Promise<Response> {
	await saveMap(c.env.KEYS, c.params.game, c.params.file, c.req);
	return json({ ok: true });
}

export async function mapRead(c: RouteCtx): Promise<Response> {
	const map = await readMap(c.env.KEYS, c.params.game, c.params.file);
	return new Response(map, { headers: { "content-type": "application/json" } });
}

export async function gameLive(c: RouteCtx): Promise<Response> {
	return json(await live(c.env.DB, c.params.game, Number(c.url.searchParams.get("since")) || 0));
}

// --- error groups

export async function errorList(c: RouteCtx): Promise<Response> {
	const p = c.url.searchParams;
	const status = p.get("status") || null;
	if (status && !isStatus(status)) throw new HttpError(400, `status must be one of ${STATUSES.join(", ")}.`);
	const text = p.get("text") || null;
	if (text && text.length > 200) throw new HttpError(400, "text is too long.");
	const flag = p.get("regressed") ?? "";
	if (flag && !["1", "true", "0", "false"].includes(flag))
		throw new HttpError(400, "regressed must be 1, true, 0 or false.");
	const ctx = await metricCtx(c);
	const groups = await listErrors(
		{ ...ctx, event: text },
		{ status: status as ErrorStatus | null, regressed: ["1", "true"].includes(flag) },
	);
	return json({ groups });
}

export async function errorOne(c: RouteCtx): Promise<Response> {
	// Who hit it leads to the Players page, which is for members who analyse.
	const found = await errorDetail(await metricCtx(c), c.params.fp, can(c.p, "analyse", c.params.game));
	if (!found) throw new HttpError(404, "No such error group in this period.");
	const { stacks, ...group } = found;
	return json({ group, stacks });
}

export async function errorChange(c: RouteCtx): Promise<Response> {
	const change = readChange(await body(c.req));
	const ctx = { db: c.env.DB, id: c.params.game, f: filters(new URLSearchParams()) };
	return json({ group: await changeStatus(ctx, c.params.fp, change) });
}

export async function gameHealth(c: RouteCtx): Promise<Response> {
	return json(await health(c.env.DB, c.params.game));
}

export async function readConfig(c: RouteCtx): Promise<Response> {
	return json(await getConfig(c.env.DB, c.params.game));
}

export async function saveGameExperiment(c: RouteCtx): Promise<Response> {
	return json({ experiments: await saveExperiment(c.env.DB, c.env.KEYS, c.params.game, await body(c.req)) });
}

export async function handleApi(req: Request, env: Env, url: URL): Promise<Response> {
	try {
		const path = url.pathname.slice(4).replace(/\/$/, "");
		if (isDemoHost(env, url)) {
			if (req.method === "GET" && path === "/openapi.json") return await dispatch(req, env, url);
			if (req.method === "GET" && path === "/me") return json({ ok: true, viewer: true, demo_id: DEMO_ID });
			throw new HttpError(403, "This is the public demo: its data is made up and served from files, not from here.");
		}
		return await dispatch(req, env, url);
	} catch (e) {
		if (e instanceof HttpError) return json({ error: e.message }, { status: e.status });
		if (e instanceof MetricError || e instanceof ConfigError || e instanceof SegmentError || e instanceof SavedError)
			return json({ error: e.message }, { status: 400 });
		console.error(JSON.stringify({ message: "api error", path: url.pathname, error: String(e) }));
		return json({ error: "Something went wrong on the server. The Worker log has the details." }, { status: 500 });
	}
}
