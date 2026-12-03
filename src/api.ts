// Admin JSON API under /api, used by the admin app. Everything here needs the admin token.

import { isPlatform, PLATFORMS } from "../sdk/wire.ts";
import { type Dim, METRIC } from "./catalogue.ts";
import { ConfigError, deleteExperiment, getConfig, listExperiments, publishConfig, saveExperiment } from "./config.ts";
import { eraseProject, getProject, listProjects, projectQuery, randomHex, renameProject, setUpGame } from "./db.ts";
import { DEMO_ID, DEMO_PARTS, seedDemo, simulateLive } from "./demo.ts";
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
import { asText } from "./validate.ts";

const COOKIE = "mw_session";
const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

// Compares fixed-length digests in constant time.
async function same(a: string, b: string): Promise<boolean> {
	const [x, y] = (await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))))).map(
		(d) => new Uint8Array(d),
	);
	let diff = 0;
	for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
	return diff === 0;
}

// The browser session cookie is an HMAC made with the admin token, so it reveals nothing and dies when the token changes.
const SESSION_SECONDS = 30 * 86400;

// The cookie is "<issued ms>.<HMAC of it>", keyed by the admin token: it expires on the server too, not only in the
// browser, and changing ADMIN_TOKEN signs every session out.
// ponytail: no per-session revocation list; add a generation counter in KV if single sessions ever need killing.
async function sessionValue(token: string, issued: string = String(Date.now())): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(token), { name: "HMAC", hash: "SHA-256" }, false, [
		"sign",
	]);
	return `${issued}.${hex(await crypto.subtle.sign("HMAC", key, enc.encode(`maywind-session-v2:${issued}`)))}`;
}

async function validSession(cookie: string, token: string): Promise<boolean> {
	const issued = cookie.split(".")[0];
	const age = Date.now() - Number(issued);
	return age >= 0 && age < SESSION_SECONDS * 1000 && same(cookie, await sessionValue(token, issued));
}

// Admin token as a Bearer token (MCP clients, scripts), a Basic-auth password, or the session cookie (the admin app).
export async function authorized(req: Request, env: Env): Promise<boolean> {
	const token = env.ADMIN_TOKEN;
	if (!token) return false;
	const header = req.headers.get("authorization") ?? "";
	if (header.startsWith("Bearer ")) return same(header.slice(7), token);
	if (header.startsWith("Basic ")) {
		try {
			return same(atob(header.slice(6)).split(":").slice(1).join(":"), token);
		} catch {
			return false;
		}
	}
	const cookie = (req.headers.get("cookie") ?? "")
		.split(/;\s*/)
		.find((c) => c.startsWith(`${COOKIE}=`))
		?.slice(COOKIE.length + 1);
	return cookie ? validSession(cookie, token) : false;
}

class HttpError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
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
	return { from, to, platform, version: p.get("version") || null, country: p.get("country") || null };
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

async function game(env: Env, id: string) {
	const row = await getProject(env.DB, id);
	if (!row) throw new HttpError(404, "No such game.");
	return row;
}

// The public demo. On the hostname in DEMO_HOST anyone may read the demo game's Overview, Live page and dashboards,
// and nothing else. A request there is never checked for a token: the owner gets exactly what a visitor gets, so
// the address cannot be used to reach another game or to change anything.
export const isDemoHost = (env: Env, url: URL) => !!env.DEMO_HOST && url.hostname === env.DEMO_HOST;
const VISITOR_READS = new RegExp(`^/games/${DEMO_ID}(/summary|/live|/dashboards|/metrics/[a-z0-9_]+)?$`);

async function route(req: Request, env: Env, url: URL): Promise<Response> {
	const path = url.pathname.slice(4).replace(/\/$/, "");
	const method = req.method;
	const origin = env.INGEST_URL || url.origin;
	const visitor = isDemoHost(env, url);

	if (visitor) {
		if (method !== "GET" || !(path === "/me" || path === "/games" || VISITOR_READS.test(path)))
			throw new HttpError(403, "This is the public demo: it shows the demo game, and nothing can be changed.");
		// Every page here runs queries for anyone who asks, so one address only gets so many a minute. As with
		// sign-in, the address is the limiter's short-lived counter key and is never written anywhere.
		if (!(await env.VISITOR_LIMITER.limit({ key: req.headers.get("cf-connecting-ip") ?? "local" })).success)
			throw new HttpError(429, "Too many requests from this address. Wait a minute and try again.");
		if (path === "/me") return json({ ok: true, viewer: true, demo_id: DEMO_ID });
	} else if (path === "/login" && method === "POST") {
		// Slows token guessing to 10 tries a minute per address. The address is only the limiter's short-lived counter
		// key: it is never written to D1, KV or logs.
		// ponytail: only the sign-in form is limited; Bearer calls rely on ADMIN_TOKEN being long and random.
		if (!(await env.LOGIN_LIMITER.limit({ key: req.headers.get("cf-connecting-ip") ?? "local" })).success)
			throw new HttpError(429, "Too many sign-in tries. Wait a minute and try again.");
		const { token } = await body(req);
		if (typeof token !== "string" || !env.ADMIN_TOKEN || !(await same(token, env.ADMIN_TOKEN)))
			throw new HttpError(401, "That token doesn't match this deployment's ADMIN_TOKEN.");
		const secure = url.protocol === "https:" ? " Secure;" : "";
		return json(
			{ ok: true },
			{
				headers: {
					"set-cookie": `${COOKIE}=${await sessionValue(env.ADMIN_TOKEN)}; Path=/; HttpOnly;${secure} SameSite=Strict; Max-Age=${SESSION_SECONDS}`,
				},
			},
		);
	} else if (path === "/logout" && method === "POST") {
		return json(
			{ ok: true },
			{ headers: { "set-cookie": `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` } },
		);
	} else {
		if (!(await authorized(req, env))) throw new HttpError(401, "Sign in with the admin token.");
		// Cookie-authenticated writes must come from this origin.
		const from = req.headers.get("origin");
		if (method !== "GET" && from && URL.parse(from)?.host !== url.host)
			throw new HttpError(403, "Cross-origin request refused.");
	}

	if (path === "/me") return json({ ok: true, ingest_url: origin, demo_id: DEMO_ID });

	if (path === "/games" && method === "GET") {
		const since = addDays(today(), -6);
		const games = await Promise.all(
			(await listProjects(env.DB))
				.filter((p) => !visitor || p.id === DEMO_ID)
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
	if (path === "/games" && method === "POST") {
		const name = asText((await body(req)).name).trim();
		if (!name || name.length > 80) throw new HttpError(400, "Give the game a name (up to 80 characters).");
		const g = await setUpGame(env.DB, env.KEYS, name, `ui:${randomHex(8)}`);
		return json({ id: g.id, name: g.name, key: g.key }, { status: 201 });
	}
	if (path === "/demo" && method === "POST") {
		const part = Number((await body(req)).part ?? 0);
		if (!Number.isInteger(part) || part < 0 || part >= DEMO_PARTS)
			throw new HttpError(400, `part must be 0-${DEMO_PARTS - 1}.`);
		await seedDemo(env, part);
		return json({ id: DEMO_ID, part, parts: DEMO_PARTS, done: part === DEMO_PARTS - 1 });
	}

	const m = path.match(/^\/games\/([A-Za-z0-9_-]{1,64})(\/.*)?$/);
	if (!m) throw new HttpError(404, "Not found.");
	const id = m[1],
		rest = m[2] ?? "";
	const g = await game(env, id);
	const p = url.searchParams;

	if (rest === "" && method === "GET") return json({ ...g, ingest_url: origin, meta: await meta(env.DB, id) });
	if (rest === "" && method === "PATCH") {
		const name = asText((await body(req)).name).trim();
		if (!name || name.length > 80) throw new HttpError(400, "Give the game a name (up to 80 characters).");
		await renameProject(env.DB, id, name);
		return json({ ...g, name });
	}
	if (rest === "" && method === "DELETE") {
		if ((await body(req)).confirm !== g.name) throw new HttpError(400, "Type the game's name to confirm.");
		await eraseProject(env.DB, env.KEYS, id);
		return json({ ok: true });
	}

	const ctx = (): Ctx => {
		const dim = (p.get("dim") || null) as Dim | null;
		const event = p.get("event") || null;
		if (event && event.length > 200) throw new HttpError(400, "event is too long.");
		return { db: env.DB, id, f: filters(p), dim, event };
	};

	if (rest.startsWith("/metrics/") && method === "GET") return json(await runMetric(ctx(), rest.slice(9)));
	if (rest === "/summary" && method === "GET") {
		const c = ctx();
		const s = await summary(c);
		return json({ ...s, insights: await insights(c, s) });
	}
	if (rest === "/live" && method === "GET") return json(await live(env.DB, id, Number(p.get("since")) || 0));
	if (rest === "/simulate" && method === "POST") {
		if (id !== DEMO_ID)
			throw new HttpError(400, "Simulated players are only for the demo game, so real data stays clean.");
		return json({ events: await simulateLive(env) });
	}

	if (rest === "/dashboards" && method === "GET") {
		const { results } = await env.DB.prepare(
			"SELECT id, name, layout, position, updated_at FROM dashboards WHERE project_id = ? ORDER BY position, updated_at",
		)
			.bind(id)
			.all<{ id: string; name: string; layout: string; position: number; updated_at: number }>();
		return json({ dashboards: results.map((d) => ({ ...d, layout: JSON.parse(d.layout) })) });
	}
	const dm = rest.match(/^\/dashboards\/([A-Za-z0-9_-]{1,40})$/);
	if (dm && method === "PUT") {
		const b = await body(req);
		const name = asText(b.name).trim().slice(0, 60) || "Untitled";
		await env.DB.prepare(
			`INSERT INTO dashboards (project_id, id, name, layout, position, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (project_id, id) DO UPDATE SET name = ?3, layout = ?4, position = ?5, updated_at = ?6`,
		)
			.bind(id, dm[1], name, checkLayout(b.layout), Number(b.position) || 0, Date.now())
			.run();
		return json({ ok: true });
	}
	if (dm && method === "DELETE") {
		await env.DB.prepare("DELETE FROM dashboards WHERE project_id = ? AND id = ?").bind(id, dm[1]).run();
		return json({ ok: true });
	}

	if (rest === "/config" && method === "GET") return json(await getConfig(env.DB, id));
	if (rest === "/config" && method === "PUT") {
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

	if (rest === "/experiments" && method === "GET") {
		const list = await listExperiments(env.DB, id);
		return json({
			experiments: await Promise.all(
				list.map(async (e) => ({ ...e, results: await experimentResults(env.DB, id, e.id, e.goal) })),
			),
		});
	}
	if (rest === "/experiments" && method === "PUT")
		return json({ experiments: await saveExperiment(env.DB, env.KEYS, id, await body(req)) });
	const em = rest.match(/^\/experiments\/([A-Za-z0-9_.:/-]{1,64})$/);
	if (em && method === "DELETE") {
		await deleteExperiment(env.DB, env.KEYS, id, em[1]);
		return json({ ok: true });
	}

	throw new HttpError(404, "Not found.");
}

export async function handleApi(req: Request, env: Env, url: URL): Promise<Response> {
	try {
		return await route(req, env, url);
	} catch (e) {
		if (e instanceof HttpError) return json({ error: e.message }, { status: e.status });
		if (e instanceof MetricError || e instanceof ConfigError) return json({ error: e.message }, { status: 400 });
		console.error(JSON.stringify({ message: "api error", path: url.pathname, error: String(e) }));
		return json({ error: "Something went wrong on the server. The Worker log has the details." }, { status: 500 });
	}
}
