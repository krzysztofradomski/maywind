import { accessEmail, accessOn } from "./access.ts";
import { METRIC } from "./catalogue.ts";
import { can, contains, type Principal, type Role, type ShareAsk } from "./roles.ts";
import { listSaved } from "./saved.ts";

export { type Action, can, type Principal, type Role, seesGame } from "./roles.ts";

const enc = new TextEncoder();
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const digest = async (value: string): Promise<string> =>
	hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value))));
const validSalt = (salt: string) => /^[0-9a-f]{32}$/i.test(salt);

// The cost new passwords are hashed at, and what a row without a stored count was hashed at.
const PW_ITER = 100_000;

// The count is returned so a row records what it was hashed with: it can change later without locking anyone out.
export async function hashPassword(
	pw: string,
	salt?: string,
	iter: number = PW_ITER,
): Promise<{ hash: string; salt: string; iter: number }> {
	salt ??= hex(crypto.getRandomValues(new Uint8Array(16)));
	if (!validSalt(salt)) throw new Error("Password salt must be 16 bytes encoded as hex");
	const bytes = Uint8Array.from(salt.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
	// NFC, so the same accents typed on another keyboard or device are the same password.
	const key = await crypto.subtle.importKey("raw", enc.encode(pw.normalize("NFC")), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: bytes, iterations: iter },
		key,
		256,
	);
	return { hash: hex(new Uint8Array(bits)), salt, iter };
}

export async function checkPassword(
	pw: string,
	hash: string,
	salt: string,
	iter: number | null = null,
): Promise<boolean> {
	if (!validSalt(salt) || !/^[0-9a-f]{64}$/i.test(hash)) return false;
	const derived = (await hashPassword(pw, salt, iter ?? PW_ITER)).hash;
	const expected = hash.toLowerCase();
	// Compare every character of the fixed-length hashes, without stopping at the first mismatch.
	let diff = 0;
	for (let i = 0; i < derived.length; i++) diff |= derived.charCodeAt(i) ^ expected.charCodeAt(i);
	return diff === 0;
}

// A local dev host (localhost, 127.x, ::1, *.localhost) runs on plain http, where a browser may refuse a Secure
// cookie. Every other host is HTTPS to the browser, even when celld's TLS proxy hands the Worker http.
export const isLocal = (url: URL) => /^(localhost|127(\.\d{1,3}){3}|\[::1\])$|\.localhost$/.test(url.hostname);
// __Host- makes the browser refuse the cookie from a sibling subdomain or over http: nobody can plant a session.
const hostName = (url: URL, name: string) => (isLocal(url) ? name : `__Host-${name}`);
const setCookie = (url: URL, name: string, value: string, maxAge: number) =>
	`${hostName(url, name)}=${value}; Path=/; HttpOnly;${isLocal(url) ? "" : " Secure;"} SameSite=Strict; Max-Age=${maxAge}`;
function readCookie(req: Request, name: string): string | undefined {
	const start = `${hostName(new URL(req.url), name)}=`;
	return (req.headers.get("cookie") ?? "")
		.split(/;\s*/)
		.find((c) => c.startsWith(start))
		?.slice(start.length);
}
export const sessionCookie = (url: URL, value: string, maxAge: number) => setCookie(url, "mw_session", value, maxAge);
const SESSION_SECONDS = 30 * 86400;
// Valid fixed storage makes unknown emails pay the same PBKDF2 cost as a wrong password.
export const DUMMY_SALT = "000102030405060708090a0b0c0d0e0f";
export const DUMMY_HASH = "0000000000000000000000000000000000000000000000000000000000000000";

// Compares fixed-length digests without stopping at the first mismatch.
export async function same(a: string, b: string): Promise<boolean> {
	const [x, y] = (await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))))).map(
		(d) => new Uint8Array(d),
	);
	let diff = 0;
	for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
	return diff === 0;
}

async function signature(token: string, value: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(token), { name: "HMAC", hash: "SHA-256" }, false, [
		"sign",
	]);
	return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(value))));
}

// Preserve the pre-accounts cookie and HMAC domain so existing browsers stay signed in.
export async function sessionValue(token: string, issued: string = String(Date.now())): Promise<string> {
	return `${issued}.${await signature(token, `maywind-session-v2:${issued}`)}`;
}

export async function userSession(
	env: Env,
	userId: string,
	gen: number,
	issued: string = String(Date.now()),
): Promise<string> {
	const value = `u.${userId}.${gen}.${issued}`;
	return `${value}.${await signature(env.ADMIN_TOKEN, `maywind-user-session-v1:${value}`)}`;
}

// A browser a member has signed in from keeps a second cookie: a random id, signed for that member's email. It signs
// nobody in. It only gives the browser its own count of sign-in tries (login in api.ts), so strangers who use up the
// tries at an email can't hold up its owner there.
const knownSignature = (env: Env, id: string, email: string) =>
	signature(env.ADMIN_TOKEN, `maywind-known-browser-v1:${id}:${email.trim().toLowerCase()}`);

export async function knownBrowserCookie(env: Env, url: URL, email: string): Promise<string> {
	const id = hex(crypto.getRandomValues(new Uint8Array(16)));
	return setCookie(url, "mw_known", `${id}.${await knownSignature(env, id, email)}`, 365 * 86400);
}

/** The id of this browser when the member with that email has signed in from it before, else null. */
export async function knownBrowser(req: Request, env: Env, email: string): Promise<string | null> {
	const [id, signed] = (readCookie(req, "mw_known") ?? "").split(".");
	// Only an id of the form made above: the signed text joins it to the email with ":", which an email may hold too, so
	// "<id>:x" with a@b.c would pass for "<id>" with x:a@b.c, and an inviter could get past the limit at any email.
	if (!/^[0-9a-f]{32}$/.test(id) || !signed) return null;
	return (await same(signed, await knownSignature(env, id, email))) ? id : null;
}

function fresh(issued: string): boolean {
	const age = Date.now() - Number(issued);
	return /^\d+$/.test(issued) && age >= 0 && age < SESSION_SECONDS * 1000;
}

type SessionUser = {
	id: string;
	name: string;
	role: Role;
	games: string;
	gen: number;
	disabled_at: number | null;
};
type ApiToken = {
	id: string;
	name: string;
	role: Role;
	games: string;
	write: number;
	user_id: string | null;
	last_used_day: string | null;
	expires_at: number | null;
	revoked_at: number | null;
};

export function parseGames(value: string): Principal["games"] | null {
	if (value === "*") return "*";
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) && parsed.every((id) => typeof id === "string") ? parsed : null;
	} catch {
		return null;
	}
}

export async function signIn(env: Env, email: string, password: string): Promise<{ cookie: string } | null> {
	const user = await env.DB.prepare("SELECT id, gen, disabled_at, pw_hash, pw_salt, pw_iter FROM users WHERE email = ?")
		.bind(email.trim().toLowerCase())
		.first<
			Pick<SessionUser, "id" | "gen" | "disabled_at"> & {
				pw_hash: string | null;
				pw_salt: string | null;
				pw_iter: number | null;
			}
		>();
	const matches = await checkPassword(
		password,
		user?.pw_hash ?? DUMMY_HASH,
		user?.pw_salt ?? DUMMY_SALT,
		user?.pw_iter ?? null,
	);
	if (!user || !matches || !user.pw_hash || !user.pw_salt || user.disabled_at !== null || !env.ADMIN_TOKEN) return null;
	return { cookie: await userSession(env, user.id, user.gen) };
}

export async function authenticate(req: Request, env: Env): Promise<Principal | null> {
	const header = req.headers.get("authorization") ?? "";
	if (header.startsWith("Bearer mw_")) {
		const value = header.slice(7);
		const hash = await digest(value);
		const row = await env.DB.prepare(
			"SELECT id, name, role, games, write, user_id, last_used_day, expires_at, revoked_at FROM api_tokens WHERE hash = ?",
		)
			.bind(hash)
			.first<ApiToken>();
		if (row) {
			if (
				!value.startsWith(`mw_${row.id}_`) ||
				value.length <= `mw_${row.id}_`.length ||
				row.revoked_at !== null ||
				(row.expires_at !== null && row.expires_at <= Date.now())
			)
				return null;
			let scope = parseGames(row.games);
			if (scope === null) return null;
			let role = row.role;
			if (row.user_id !== null) {
				const user = await env.DB.prepare("SELECT role, games, disabled_at FROM users WHERE id = ?")
					.bind(row.user_id)
					.first<Pick<SessionUser, "role" | "games" | "disabled_at">>();
				if (!user || user.disabled_at !== null) return null;
				const userGames = parseGames(user.games);
				if (userGames === null) return null;
				const creator: Principal = {
					kind: "user",
					id: row.user_id,
					name: "",
					role: user.role,
					games: userGames,
					write: true,
				};
				if (!contains(creator, { role, games: [] })) role = user.role;
				scope = scope === "*" ? userGames : userGames === "*" ? scope : scope.filter((id) => userGames.includes(id));
			}
			const day = new Date().toISOString().slice(0, 10);
			if (row.last_used_day !== day)
				await env.DB.prepare(
					"UPDATE api_tokens SET last_used_day = ? WHERE id = ? AND (last_used_day IS NULL OR last_used_day <> ?)",
				)
					.bind(day, row.id, day)
					.run();
			return {
				kind: "api_token",
				id: row.id,
				name: row.name,
				role,
				games: scope,
				write: row.write === 1,
				...(row.user_id !== null ? { owner_id: row.user_id } : {}),
			};
		}
	}
	// With Cloudflare Access on, a browser is whoever Access let through: the Worker's own sessions aren't read.
	if (accessOn(env) && !header.startsWith("Bearer ") && !header.startsWith("Basic ")) return accessMember(req, env);
	const token = env.ADMIN_TOKEN;
	if (!token) return null;
	const admin: Principal = {
		kind: "admin_token",
		id: null,
		name: "Admin token",
		role: "owner",
		games: "*",
		write: true,
	};
	if (header.startsWith("Bearer ")) return (await same(header.slice(7), token)) ? admin : null;
	if (header.startsWith("Basic ")) {
		try {
			return (await same(atob(header.slice(6)).split(":").slice(1).join(":"), token)) ? admin : null;
		} catch {
			return null;
		}
	}
	const cookie = readCookie(req, "mw_session");
	if (!cookie) return null;
	if (cookie.startsWith("u.")) {
		const parts = cookie.split(".");
		if (parts.length !== 5) return null;
		const [, id, gen, issued] = parts;
		if (!/^\d+$/.test(gen) || !fresh(issued) || !(await same(cookie, await userSession(env, id, Number(gen), issued))))
			return null;
		const user = await env.DB.prepare("SELECT id, name, role, games, gen, disabled_at FROM users WHERE id = ?")
			.bind(id)
			.first<SessionUser>();
		if (!user || user.disabled_at !== null || user.gen !== Number(gen)) return null;
		const scope = parseGames(user.games);
		if (scope === null) return null;
		return { kind: "user", id: user.id, name: user.name, role: user.role, games: scope, write: true };
	}
	const issued = cookie.split(".")[0];
	if (!fresh(issued) || !(await same(cookie, await sessionValue(token, issued)))) return null;
	// Signing out of an admin-token session ends every one issued until then (api.ts logout).
	const out = await env.DB.prepare("SELECT value FROM settings WHERE key = 'admin:signed-out'").first<{
		value: string;
	}>();
	return out && Number(issued) <= Number(out.value) ? null : admin;
}

/** The member whose email Access vouched for. No one becomes a member by getting through Access: the first owner is
 *  added with the admin token (POST /api/users), so a broad Access policy can't hand the deployment to whoever's first. */
async function accessMember(req: Request, env: Env): Promise<Principal | null> {
	const email = await accessEmail(req, env);
	if (!email) return null;
	const user = await env.DB.prepare("SELECT id, name, role, games, disabled_at FROM users WHERE email = ?")
		.bind(email)
		.first<Pick<SessionUser, "id" | "name" | "role" | "games" | "disabled_at">>();
	const scope = user ? parseGames(user.games) : null;
	if (!user || user.disabled_at !== null || scope === null) return null;
	return { kind: "user", id: user.id, name: user.name, role: user.role, games: scope, write: true };
}

// --- share links

/** The header a share link's token travels in. Only the admin API reads it (see dispatch): /mcp and every other
 *  address use authenticate, which never looks at it. */
export const SHARE_HEADER = "x-maywind-share";
/** A share link's token: mws_ and 32 random bytes as hex. It is shown once, in the link, and stored as its hash. */
const SHARE_TOKEN = /^mws_[0-9a-f]{64}$/;

/** Who made a share link, as shares.created_by stores it: the admin token, or a member by id. The two can't be
 *  confused: a member's id is always behind the prefix. */
export const sharedBy = (p: Principal) => (p.kind === "admin_token" ? "admin_token" : `user:${p.id}`);

// Whether a link's maker could still make it (R3-22): the admin token while the deployment has one; a member while
// they are enabled and can analyse the link's game. Anything else stored there is no maker at all.
async function makerMayShare(env: Env, by: string, game: string): Promise<boolean> {
	if (by === "admin_token") return !!env.ADMIN_TOKEN;
	if (!by.startsWith("user:")) return false;
	const id = by.slice(5);
	const user = await env.DB.prepare("SELECT role, games, disabled_at FROM users WHERE id = ?")
		.bind(id)
		.first<Pick<SessionUser, "role" | "games" | "disabled_at">>();
	const games = user && user.disabled_at === null ? parseGames(user.games) : null;
	return (
		!!user &&
		games !== null &&
		can({ kind: "user", id, name: "", role: user.role, games, write: true }, "analyse", game)
	);
}

/** The principal a share link's token stands for, or null when no live link has it: unknown, revoked, expired, its
 *  dashboard deleted, or its maker no longer able to make it. It reads one game as a viewer, without writes, and only
 *  what its dashboard shows. */
export async function authenticateShare(env: Env, token: string): Promise<Principal | null> {
	if (!SHARE_TOKEN.test(token)) return null;
	// Looked up by hash across games, as API tokens are; the dashboard is joined in its own game only.
	const row = await env.DB.prepare(
		`SELECT s.id, s.project_id, s.dashboard, s.created_by, s.expires_at, s.revoked_at, d.layout FROM shares s
		 JOIN dashboards d ON d.project_id = s.project_id AND d.id = s.dashboard WHERE s.token_hash = ?`,
	)
		.bind(await digest(token))
		.first<{
			id: string;
			project_id: string;
			dashboard: string;
			created_by: string;
			expires_at: number | null;
			revoked_at: number | null;
			layout: string;
		}>();
	if (!row || row.revoked_at !== null || (row.expires_at !== null && row.expires_at <= Date.now())) return null;
	if (!(await makerMayShare(env, row.created_by, row.project_id))) return null;
	const asks = await shareAsks(env.DB, row.project_id, JSON.parse(row.layout) as Record<string, unknown>[]);
	return {
		kind: "share",
		id: row.id,
		name: "Share link",
		role: "viewer",
		games: [row.project_id],
		write: false,
		metrics: [...new Set(asks.map((a) => a.metric))],
		dashboard: row.dashboard,
		asks,
	};
}

// What each chart of a stored layout sends to the metric route, worked out as the admin's Widget does when the
// dashboard is read (see dashboards in api.ts): a deleted segment shows all installs, a comparison asks once per
// segment still saved, a chart whose funnel is gone asks for nothing, and an hourly chart falls back to days when the
// period is too long for hours.
async function shareAsks(db: D1Database, project: string, layout: Record<string, unknown>[]): Promise<ShareAsk[]> {
	const segments = new Set((await listSaved(db, "segment", project)).map((s) => s.id));
	const funnels = new Set((await listSaved(db, "funnel", project)).map((f) => f.id));
	const text = (v: unknown) => (typeof v === "string" && v ? v : null);
	return layout.flatMap((w) => {
		const metric = text(w.metric);
		// Own keys only: "constructor" is not a metric.
		const def = metric && Object.hasOwn(METRIC, metric) ? METRIC[metric] : undefined;
		const funnel = text(w.funnel);
		if (!metric || !def || (funnel && !funnels.has(funnel))) return [];
		const dim = text(w.dim);
		const both = w.start && w.back;
		const base = {
			metric,
			dim,
			field: dim === "field" || def.needs === "field" ? text(w.field) : null,
			funnel,
			start: both ? JSON.stringify(w.start) : null,
			back: both ? JSON.stringify(w.back) : null,
			event: text(w.event),
		};
		const own = text(w.segment);
		const compared = Array.isArray(w.segments)
			? w.segments.filter((id): id is string => typeof id === "string" && segments.has(id))
			: [];
		const asked: (string | null)[] = own ? [segments.has(own) ? own : null] : compared.length ? compared : [null];
		const grains: (string | null)[] = w.grain === "hour" ? ["hour", null] : [null];
		return asked.flatMap((segment) => grains.map((grain) => ({ ...base, segment, grain })));
	});
}

// Login, invitation acceptance and a password change must issue identical session cookies.
export function sessionResponse(url: URL, cookie: string, known?: string): Response {
	const headers = new Headers({
		"cache-control": "no-store",
		"set-cookie": sessionCookie(url, cookie, SESSION_SECONDS),
	});
	if (known) headers.append("set-cookie", known);
	return Response.json({ ok: true }, { headers });
}
