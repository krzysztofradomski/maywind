// Admin JSON API handlers and sign-in, used by the admin app.

import { isPlatform, isRuntime, PLATFORMS, RUNTIMES } from "../sdk/wire.ts";
import { authenticate, COOKIE, SESSION_SECONDS, same, seesGame, sessionValue, signIn } from "./auth.ts";
import { type Dim, METRIC } from "./catalogue.ts";
import { ConfigError, deleteExperiment, getConfig, listExperiments, publishConfig, saveExperiment } from "./config.ts";
import { eraseProject, listProjects, projectQuery, randomHex, renameProject, setUpGame } from "./db.ts";
import { DEMO_ID, DEMO_PARTS, seedDemo, simulateLive } from "./demo.ts";
import { allowed, clientAddress, SIGN_IN } from "./limit.ts";
import {
	addDays,
	type Ctx,
	experimentResults,
	type Filters,
	insights,
	live,
	MetricError,
	meta,
	runMetric,
	summary,
	today,
} from "./metrics.ts";
import { can, canAddGames } from "./roles.ts";
import { dispatch, HttpError, type RouteCtx } from "./routes.ts";
import { asText } from "./validate.ts";

// The local celld migration entry still uses this authentication-only wrapper.
export async function authorized(req: Request, env: Env): Promise<boolean> {
	return (await authenticate(req, env)) !== null;
}

const json = (data: unknown, init?: { status?: number; headers?: Record<string, string> }) =>
	Response.json(data, { ...init, headers: { "cache-control": "no-store", ...init?.headers } });

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function filters(p: URLSearchParams): Filters {
	const to = p.get("to") ?? today();
	const from = p.get("from") ?? addDays(to, -29);
	if (!DAY_RE.test(from) || !DAY_RE.test(to) || from > to)
		throw new HttpError(400, "from and to must be YYYY-MM-DD days, from before to.");
	if (Date.parse(to) - Date.parse(from) > 366 * 86400000) throw new HttpError(400, "The range can be at most a year.");
	const platform = p.get("platform") || null;
	if (platform && !isPlatform(platform)) throw new HttpError(400, `platform must be one of ${PLATFORMS.join(", ")}.`);
	const runtime = p.get("runtime") || null;
	if (runtime && !isRuntime(runtime)) throw new HttpError(400, `runtime must be one of ${RUNTIMES.join(", ")}.`);
	return { from, to, platform, runtime, version: p.get("version") || null, country: p.get("country") || null };
}

async function body(req: Request): Promise<Record<string, unknown>> {
	try {
		const b = await req.json();
		if (b && typeof b === "object" && !Array.isArray(b)) return b as Record<string, unknown>;
	} catch {
		/* fall through */
	}
	throw new HttpError(400, "Send a JSON object.");
}

function checkLayout(layout: unknown): string {
	if (!Array.isArray(layout) || layout.length > 40) throw new HttpError(400, "A dashboard holds up to 40 widgets.");
	for (const w of layout) {
		if (
			!w ||
			typeof w !== "object" ||
			typeof (w as { metric?: unknown }).metric !== "string" ||
			!METRIC[(w as { metric: string }).metric]
		) {
			throw new HttpError(400, "Each widget needs a known metric.");
		}
	}
	const text = JSON.stringify(layout);
	if (text.length > 32000) throw new HttpError(400, "Dashboard is too large.");
	return text;
}

// The public demo never looks at a token or a database: visitors read canned static files.
export const isDemoHost = (env: Env, url: URL) => !!env.DEMO_HOST && url.hostname === env.DEMO_HOST;

function metricCtx(c: RouteCtx): Ctx {
	const { env } = c;
	const id = c.params.game;
	const p = c.url.searchParams;
	const dim = (p.get("dim") || null) as Dim | null;
	const event = p.get("event") || null;
	if (event && event.length > 200) throw new HttpError(400, "event is too long.");
	return { db: env.DB, id, f: filters(p), dim, event };
}

export async function login(c: RouteCtx): Promise<Response> {
	const { req, env, url } = c;

	// Slows token guessing to 10 tries a minute per address. The address is only the limiter's short-lived counter
	// key: it is never written to D1, KV or logs.
	// ponytail: only the sign-in form is limited; Bearer calls rely on ADMIN_TOKEN being long and random.
	if (!(await allowed(env.LOGIN_LIMITER, clientAddress(req, !!env.LOGIN_LIMITER), SIGN_IN)))
		throw new HttpError(429, "Too many sign-in tries. Wait a minute and try again.");
	const { token, email, password } = await body(req);
	let cookie: string;
	if (typeof email === "string" && typeof password === "string") {
		const signed = await signIn(env, email, password);
		if (!signed) throw new HttpError(401, "That email or password doesn't match.");
		cookie = signed.cookie;
	} else {
		if (typeof token !== "string" || !env.ADMIN_TOKEN || !(await same(token, env.ADMIN_TOKEN)))
			throw new HttpError(401, "That token doesn't match this deployment's ADMIN_TOKEN.");
		cookie = await sessionValue(env.ADMIN_TOKEN);
	}
	// Behind celld's TLS proxy the URL is https only when the node runs with CELLD_TRUST_FORWARDED_HEADERS=true.
	const secure = url.protocol === "https:" ? " Secure;" : "";
	return json(
		{ ok: true },
		{
			headers: {
				"set-cookie": `${COOKIE}=${cookie}; Path=/; HttpOnly;${secure} SameSite=Strict; Max-Age=${SESSION_SECONDS}`,
			},
		},
	);
}

export async function logout(): Promise<Response> {
	return json({ ok: true }, { headers: { "set-cookie": `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` } });
}

export async function me(c: RouteCtx): Promise<Response> {
	return json({
		ok: true,
		kind: c.p.kind,
		name: c.p.name,
		role: c.p.role,
		games: c.p.games,
		ingest_url: c.env.INGEST_URL || c.url.origin,
		demo_id: DEMO_ID,
		features: {},
	});
}

export async function games(c: RouteCtx): Promise<Response> {
	const { env } = c;

	const since = addDays(today(), -6);
	const games = await Promise.all(
		(await listProjects(env.DB))
			.filter((p) => seesGame(c.p, p.id))
			.map(async (p) => {
				const days = await projectQuery<{ day: string; n: number }>(
					env.DB,
					p.id,
					"SELECT day, COUNT(DISTINCT install_id) AS n FROM ev WHERE day >= :since GROUP BY day",
					{ since },
				);
				const byDay = new Map(days.map((d) => [d.day, d.n]));
				return {
					id: p.id,
					name: p.name,
					created_at: p.created_at,
					week: Array.from({ length: 7 }, (_, i) => byDay.get(addDays(since, i)) ?? 0),
				};
			}),
	);
	return json({ games });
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

export async function renameGame(c: RouteCtx): Promise<Response> {
	const { req, env, game: g } = c;
	const id = c.params.game;

	const name = asText((await body(req)).name).trim();
	if (!name || name.length > 80) throw new HttpError(400, "Give the game a name (up to 80 characters).");
	await renameProject(env.DB, id, name);
	return json({ ...g, name });
}

export async function deleteGame(c: RouteCtx): Promise<Response> {
	const { req, env } = c;
	const g = c.game!;
	const id = c.params.game;

	if ((await body(req)).confirm !== g.name) throw new HttpError(400, "Type the game's name to confirm.");
	await eraseProject(env.DB, env.KEYS, id);
	return json({ ok: true });
}

export async function gameSummary(c: RouteCtx): Promise<Response> {
	const ctx = metricCtx(c);
	const s = await summary(ctx);
	return json({ ...s, insights: await insights(ctx, s) });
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
	return json({ dashboards: results.map((d) => ({ ...d, layout: JSON.parse(d.layout) })) });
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

	await env.DB.prepare("DELETE FROM dashboards WHERE project_id = ? AND id = ?").bind(id, c.params.dashboard).run();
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
		),
	);
}

export async function experiments(c: RouteCtx): Promise<Response> {
	const { env } = c;
	const id = c.params.game;

	const list = await listExperiments(env.DB, id);
	return json({
		experiments: await Promise.all(
			list.map(async (e) => ({ ...e, results: await experimentResults(env.DB, id, e.id, e.goal) })),
		),
	});
}

export async function deleteGameExperiment(c: RouteCtx): Promise<Response> {
	const { env } = c;
	const id = c.params.game;

	await deleteExperiment(env.DB, env.KEYS, id, c.params.experiment);
	return json({ ok: true });
}

export async function readGame(c: RouteCtx): Promise<Response> {
	return json({ ...c.game, ingest_url: c.env.INGEST_URL || c.url.origin, meta: await meta(c.env.DB, c.params.game) });
}

export async function metric(c: RouteCtx): Promise<Response> {
	return json(await runMetric(metricCtx(c), c.params.metric));
}

export async function gameLive(c: RouteCtx): Promise<Response> {
	return json(await live(c.env.DB, c.params.game, Number(c.url.searchParams.get("since")) || 0));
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
			if (req.method === "GET" && path === "/me") return json({ ok: true, viewer: true, demo_id: DEMO_ID });
			throw new HttpError(403, "This is the public demo: its data is made up and served from files, not from here.");
		}
		return await dispatch(req, env, url);
	} catch (e) {
		if (e instanceof HttpError) return json({ error: e.message }, { status: e.status });
		if (e instanceof MetricError || e instanceof ConfigError) return json({ error: e.message }, { status: 400 });
		console.error(JSON.stringify({ message: "api error", path: url.pathname, error: String(e) }));
		return json({ error: "Something went wrong on the server. The Worker log has the details." }, { status: 500 });
	}
}
