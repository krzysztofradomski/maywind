// The public endpoints games talk to.
//   POST /v1/e          batched events, as text/plain JSON (no CORS preflight, works with navigator.sendBeacon)
//   POST /v1/e?k=<key>  the same, with the key in the URL so it is checked before the body is read
//   GET  /v1/c?k=<key>&i=<install>&p=<platform>&r=<runtime>&v=<version>  the game's remote config and running experiments
//        (i, p, r and v say who is asking; only k is required)
// IP addresses and user agents are never read. Country is Cloudflare's two-letter edge lookup or, off Cloudflare
// (celld), the x-client-country header your TLS proxy sets from its own GeoIP lookup.
import {
	boundErrorText,
	CONTROL,
	cleanDetail,
	cleanMessage,
	isPlatform,
	isRuntime,
	LEGACY_BODY_BYTES,
	MAX_BODY_BYTES,
	MAX_FIELD_TEXT,
	PATHS,
	redact,
} from "../sdk/wire.ts";
import { liveConfig } from "./config.ts";
import { append, projectQuery, recordHealth } from "./db.ts";
import { DEMO_ID } from "./demo.ts";
import { fingerprint } from "./fingerprint.ts";
import { allowed, clientAddress, EVENTS, PER_SOURCE } from "./limit.ts";
import type { ConfigAsk, LiveDoc } from "./resolve.ts";
import { readLive, resolve, segmentsOf, targeted } from "./targeting.ts";
import { ID, VERSION, validate } from "./validate.ts";

// Reads at most `limit` bytes so an oversized or endless body can't exhaust memory.
async function readCapped(req: Request, limit: number): Promise<string | null> {
	if (Number(req.headers.get("content-length") ?? 0) > limit) return null;
	if (!req.body) return "";
	const reader = req.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > limit) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	const all = new Uint8Array(size);
	let off = 0;
	for (const c of chunks) {
		all.set(c, off);
		off += c.byteLength;
	}
	return new TextDecoder().decode(all);
}

const CORS = {
	"access-control-allow-origin": "*", // games run on any origin: itch.io, capacitor://localhost, file://
	"access-control-allow-methods": "GET, POST, OPTIONS",
	"access-control-allow-headers": "content-type",
	"access-control-max-age": "86400",
};

const reply = (status: number, error?: string) =>
	new Response(error ? JSON.stringify({ error }) : null, {
		status,
		headers: error ? { ...CORS, "content-type": "application/json" } : CORS,
	});

// A refused event as the Setup page shows it. It is the client's own text, so it gets the cleaning an accepted event
// gets before it is stored, on every string in it, its keys too: no query strings, credentials or home folders, no
// control characters.
const scrubText = (s: string) =>
	redact(boundErrorText(s, MAX_FIELD_TEXT).replace(CONTROL, " ")).slice(0, MAX_FIELD_TEXT);
function scrub(v: unknown, key = "", type?: unknown, depth = 0): unknown {
	if (typeof v === "string") {
		if (key === "detail") return cleanDetail(v);
		if (key === "name" && type === "error") return cleanMessage(v);
		return scrubText(v);
	}
	if (!v || typeof v !== "object") return v;
	if (depth >= 3) return "…";
	if (Array.isArray(v)) return v.slice(0, 20).map((x) => scrub(x, "", undefined, depth + 1));
	const own = v as Record<string, unknown>;
	return Object.fromEntries(
		Object.entries(own)
			.slice(0, 40)
			.map(([k, x]) => [scrubText(k), scrub(x, k, own.type, depth + 1)]),
	);
}

// Counts an outcome on a game's health. On an instance others can reach, the demo game stays as it was loaded.
async function note(env: Env, projectId: string, reason: string, sample?: unknown) {
	if (projectId === DEMO_ID && env.DEMO_READ_ONLY === "true") return;
	await recordHealth(env.DB, projectId, reason, sample === undefined ? null : JSON.stringify(scrub(sample)));
}

// "rate limited" is written at most once a minute per game per isolate: a flood of limited requests would otherwise
// write to the database on every one. Bounded like src/limit.ts: when full, the oldest game makes room.
const NOTE_EVERY_MS = 60_000;
const NOTED_CAP = 10_000;
const noted = new Map<string, number>(); // game id -> when it was last noted, oldest first

export function shouldNoteLimited(projectId: string, now = Date.now()): boolean {
	const last = noted.get(projectId);
	if (last !== undefined && now - last < NOTE_EVERY_MS) return false;
	noted.delete(projectId); // a renewed note moves to the back
	for (const oldest of noted.keys()) {
		if (noted.size < NOTED_CAP) break;
		noted.delete(oldest);
	}
	noted.set(projectId, now);
	return true;
}

export const limitedNoted = () => noted.size;

// `limited` is told about a game's key that is over its limit, so the event path can count it on the game's health.
async function project(
	req: Request,
	env: Env,
	key: string,
	limited?: (projectId: string) => Promise<void>,
): Promise<string | Response> {
	// KEYS also holds live configs (cfg:) and the status probe: only a game key's own prefix is ever looked up.
	const projectId = key.startsWith("pk_") ? await env.KEYS.get(key, { cacheTtl: 300 }) : null;
	if (!projectId) return reply(403, "unknown key");
	// Counted only once the key is known to be a game's: made-up keys never reach the limiter's counts. The key is
	// public, so one sender is held to its own share first and can't use up the game's limit for every player. That
	// one sender is not noted on the game's health.
	const source = `${key}|${clientAddress(req, !!env.SOURCE_LIMITER, 56)}`;
	if (!(await allowed(env.SOURCE_LIMITER, source, PER_SOURCE))) return reply(429, "rate limited");
	if (!(await allowed(env.LIMITER, key, EVENTS))) {
		await limited?.(projectId);
		return reply(429, "rate limited");
	}
	return projectId;
}

// Country is Cloudflare's lookup or the proxy's header: a real two-letter code, or null.
function countryOf(req: Request): string | null {
	const cc: unknown =
		(req as Request<unknown, IncomingRequestCfProperties>).cf?.country ?? req.headers.get("x-client-country");
	return typeof cc === "string" && /^[A-Z]{2}$/.test(cc) && cc !== "XX" && cc !== "T1" ? cc : null;
}

async function events(req: Request, env: Env, url: URL): Promise<Response> {
	const noteLimited = async (id: string) => {
		if (shouldNoteLimited(id)) await note(env, id, "rate limited");
	};
	// With the key in the URL it is looked up and rate-limited before the body is read, so only a known key gets the
	// big cap. Without it (older builds) the key is in the body, which stays small.
	const urlKey = url.searchParams.get("k");
	let known: string | null = null;
	if (urlKey !== null) {
		if (!urlKey || urlKey.length > 64) return reply(400, "bad key");
		const found = await project(req, env, urlKey, noteLimited);
		if (found instanceof Response) return found;
		known = found;
	}
	const text = await readCapped(req, urlKey === null ? LEGACY_BODY_BYTES : MAX_BODY_BYTES);
	if (text === null) return reply(413, "payload too large");
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return reply(400, "invalid json");
	}
	const batch = validate(body);
	// A refusal is counted against the game once its key is known to be one's: before that, nobody's health. The
	// legacy path looks the key up here, which also rate-limits it; the answer to the game stays the refusal.
	const refused = async (reason: string, sample: unknown, key: string | null) => {
		const id = known ?? (key ? await project(req, env, key) : null);
		if (typeof id === "string") await note(env, id, reason, sample);
	};
	if ("error" in batch) {
		await refused(batch.reason, batch.event, batch.key);
		return reply(400, batch.error);
	}

	if (known && batch.key !== urlKey) {
		await refused("key mismatch", undefined, null); // no sample: the body's key may be another game's
		return reply(400, "key mismatch");
	}
	const projectId = known ?? (await project(req, env, batch.key, noteLimited));
	if (projectId instanceof Response) return projectId;
	// On an instance others can reach, the demo game stays as it was loaded: nobody outside can add to it.
	if (projectId === DEMO_ID && env.DEMO_READ_ONLY === "true") return reply(403, "the demo game is read only");

	const country = countryOf(req);
	// biome-ignore lint/complexity/useMathMinMax: days are "2026-12-03" strings; Math.min would turn them into NaN
	const firstDay = batch.rows.reduce((d, r) => (r.day < d ? r.day : d), batch.rows[0].day);
	await append(
		env.DB,
		projectId,
		await Promise.all(
			batch.rows.map(async (r) => ({
				...r,
				country,
				fp: r.type === "error" ? await fingerprint(r.name!, r.detail) : null,
			})),
		),
		batch.ab.map(([experiment, variant]) => ({
			experiment,
			variant,
			install_id: batch.rows[0].install_id,
			day: firstDay,
		})),
		{ health: [{ reason: "ok" }, ...(batch.sdk ? [{ reason: `sdk:${batch.sdk}` }] : [])] },
	);
	return reply(204);
}

export function configAsk(url: URL, req: Request): ConfigAsk {
	const q = url.searchParams;
	const i = q.get("i");
	const p = q.get("p");
	const r = q.get("r");
	const v = q.get("v");
	return {
		install: i !== null && ID.test(i) ? i : null,
		platform: isPlatform(p) ? p : null,
		runtime: isRuntime(r) ? r : null,
		version: v !== null && VERSION.test(v) ? v : null,
		country: countryOf(req),
	};
}

// The saved segments the asking install is in, as of the last daily refresh (src/jobs/members.ts). Read only when an
// answer can depend on them: a live rule or experiment names a segment and the install said who it is. Then it is one
// read of the install's own rows, by the key's leading columns.
async function membership(env: Env, projectId: string, live: LiveDoc, ask: ConfigAsk): Promise<Set<string>> {
	if (ask.install === null || !segmentsOf(live).length) return new Set();
	try {
		const rows = await projectQuery<{ segment: string }>(
			env.DB,
			projectId,
			"SELECT segment FROM mem WHERE install_id = :i",
			{ i: ask.install },
		);
		return new Set(rows.map((r) => r.segment));
	} catch {
		// A game launching gets its config either way: with D1 down it is in no segment, so it gets the base values.
		return new Set();
	}
}

async function config(req: Request, url: URL, env: Env): Promise<Response> {
	const key = url.searchParams.get("k") ?? "";
	if (!key || key.length > 64) return reply(400, "pass your project key as ?k=");
	const projectId = await project(req, env, key);
	if (projectId instanceof Response) return projectId;
	const ask = configAsk(url, req);
	const live = readLive(await liveConfig(env.KEYS, projectId));
	const answer = resolve(live, ask, await membership(env, projectId, live, ask));
	// A shared cache may keep an answer only when it is everyone's: no rules or audiences, or an SDK that doesn't say
	// who it is.
	const perInstall = ask.install !== null && targeted(live);
	return new Response(JSON.stringify(answer), {
		headers: {
			...CORS,
			"content-type": "application/json",
			"cache-control": `${perInstall ? "private" : "public"}, max-age=60`,
		},
	});
}

export async function handleIngest(req: Request, env: Env, url: URL): Promise<Response> {
	if (req.method === "OPTIONS") return reply(204);
	if (url.pathname === PATHS.events)
		return req.method === "POST" ? events(req, env, url) : reply(405, "method not allowed");
	if (url.pathname === PATHS.config)
		return req.method === "GET" ? config(req, url, env) : reply(405, "method not allowed");
	return reply(404, "not found");
}
