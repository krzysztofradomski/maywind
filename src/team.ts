// Deployment-wide accounts and API tokens. Game data stays behind the game store.
import { ACCESS_ONLY, accessOn } from "./access.ts";
import { body, json } from "./api.ts";
import { audit } from "./audit.ts";
import {
	can,
	checkPassword,
	DUMMY_HASH,
	DUMMY_SALT,
	digest,
	hashPassword,
	parseGames,
	type Role,
	sessionResponse,
	userSession,
} from "./auth.ts";
import { isCommonPassword } from "./common-passwords.ts";
import { listProjects, randomHex } from "./db.ts";
import { HttpError, SIGN_IN_OFF } from "./http.ts";
import { allowed, SIGN_IN } from "./limit.ts";
import { sendMail } from "./notify.ts";
import { contains } from "./roles.ts";
import type { PublicCtx, RouteCtx } from "./routes.ts";

const DAY = 86400000;
const expired = () => new HttpError(410, "This link has expired. Ask for a new one.");

function text(value: unknown, field: string): string {
	if (typeof value !== "string" || !value.trim() || value.length > 200)
		throw new HttpError(400, `Send ${field} as text, up to 200 characters.`);
	return value.trim();
}
async function newPassword(value: unknown): Promise<string> {
	if (typeof value !== "string" || value.length < 12) throw new HttpError(400, "Use at least 12 characters.");
	if (await isCommonPassword(value))
		throw new HttpError(400, "That password is too common, so it would be guessed early. Choose another.");
	return value;
}
function role(value: unknown): Role {
	if (value !== "owner" && value !== "admin" && value !== "editor" && value !== "viewer")
		throw new HttpError(400, "role must be owner, admin, editor or viewer.");
	return value;
}
async function games(c: RouteCtx, value: unknown, role: Role): Promise<"*" | string[]> {
	if (
		value !== "*" &&
		(!Array.isArray(value) || value.length > 200 || !value.every((id): id is string => typeof id === "string"))
	)
		throw new HttpError(400, 'games must be "*" or an array of up to 200 existing game ids.');
	if (!contains(c.p, { role, games: value })) throw new HttpError(403, "You can't give more access than you have.");
	// An owner sees every game whatever the list says, so a list would only misreport their access.
	if (role === "owner" && value !== "*") throw new HttpError(400, "Owners have access to every game.");
	if (value === "*") return value;
	const known = new Set((await listProjects(c.env.DB)).map((g) => g.id));
	if (!value.every((id) => known.has(id))) throw new HttpError(400, "Choose existing game ids.");
	return value;
}
const storedGames = (value: "*" | string[]) => (value === "*" ? "*" : JSON.stringify(value));
type User = { id: string; role: Role; games: string; gen: number; disabled_at: number | null };
type Named = User & { email: string; name: string };
type StoredAccess = { role: Role; games: string };
function contained(c: Pick<RouteCtx, "p">, target: StoredAccess): boolean {
	if (c.p.kind === "admin_token" || c.p.role === "owner") return true;
	const scope = parseGames(target.games);
	return scope !== null && contains(c.p, { role: target.role, games: scope });
}
function visibleAccess<T extends StoredAccess>(c: RouteCtx, rows: T[]): T[] {
	return c.p.kind === "admin_token" || c.p.role === "owner" || c.p.games === "*"
		? rows
		: rows.filter((row) => contained(c, row));
}
function currentAccess(c: RouteCtx, current: User) {
	if (!contained(c, current)) throw new HttpError(403, "You can't change a member with more access than you have.");
}
async function user(c: RouteCtx): Promise<Named> {
	const found = await c.env.DB.prepare("SELECT id, email, name, role, games, gen, disabled_at FROM users WHERE id = ?")
		.bind(c.params.user)
		.first<Named>();
	if (!found) throw new HttpError(404, "No such member.");
	return found;
}
async function link(c: RouteCtx, id: string, purpose: "invite" | "reset") {
	const token = randomHex(24);
	await c.env.DB.batch([
		c.env.DB.prepare("UPDATE invites SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL").bind(
			Date.now(),
			id,
			purpose,
		),
		c.env.DB.prepare(
			"INSERT INTO invites (token_hash, user_id, purpose, expires_at, issued_by) VALUES (?, ?, ?, ?, ?)",
		).bind(await digest(token), id, purpose, Date.now() + (purpose === "invite" ? 7 : 1) * DAY, await creator(c)),
	]);
	return `${c.url.origin}/#/invite/${token}`;
}
// Emails an invite or reset link to the member when Email Service is ready. The link is returned either way, so a send
// that fails (or no mail at all) never fails the invite: the reply's emailed says whether it went.
async function emailLink(c: RouteCtx, to: string, name: string, link: string, purpose: "invite" | "reset") {
	const text =
		purpose === "invite"
			? `Hello ${name},\n\nYou're invited to Maywind. Set your password with this link; it works for 7 days.`
			: `Hello ${name},\n\nSet a new Maywind password with this link; it works for 1 day.`;
	const subject = purpose === "invite" ? "Your Maywind invitation" : "Your Maywind password reset";
	try {
		const msg = { subject, text, url: link, event: `member.${purpose}`, game: null };
		return (await sendMail(c.env, c.env.DB, [to], msg)).ok;
	} catch (error) {
		console.error(JSON.stringify({ message: "link not emailed", error: String(error) }));
		return false;
	}
}
export async function users(c: RouteCtx) {
	const { results } = await c.env.DB.prepare(
		"SELECT id, email, name, role, games, gen, created_at, disabled_at FROM users ORDER BY created_at, id",
	).all<User>();
	return json({ users: visibleAccess(c, results) });
}
export async function createUser(c: RouteCtx) {
	const b = await body(c.req);
	const email = text(b.email, "email").toLowerCase();
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Send a valid email address.");
	const name = text(b.name, "name");
	const next = role(b.role);
	const scope = storedGames(await games(c, b.games, next));
	const id = `u_${randomHex(8)}`;
	const result = await c.env.DB.prepare(
		"INSERT INTO users (id, email, name, role, games, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING",
	)
		.bind(id, email, name, next, scope, Date.now())
		.run();
	if (!result.meta.changes) throw new HttpError(409, "Someone with that email is already a member.");
	// With Cloudflare Access they sign in with that email through Access: there's no password to set.
	if (accessOn(c.env)) return json({ id, link: null, emailed: false }, { status: 201 });
	const invite = await link(c, id, "invite");
	return json({ id, link: invite, emailed: await emailLink(c, email, name, invite, "invite") }, { status: 201 });
}
export async function updateUser(c: RouteCtx) {
	const b = await body(c.req);
	const current = await user(c);
	const next = b.role === undefined ? current.role : role(b.role);
	const changingAccess = b.role !== undefined || b.games !== undefined;
	if (changingAccess && (await creator(c)) === current.id)
		throw new HttpError(403, "You can't change your own access.");
	currentAccess(c, current);
	// Promoting to owner without a list means every game, which is what an owner has.
	const kept = b.role !== undefined && next === "owner" ? "*" : current.games;
	const scope = b.games === undefined ? kept : storedGames(await games(c, b.games, next));
	if (changingAccess && !contained(c, { role: next, games: scope }))
		throw new HttpError(403, "You can't give more access than you have.");
	if (b.disabled !== undefined && typeof b.disabled !== "boolean")
		throw new HttpError(400, "disabled must be true or false.");
	const disabled = b.disabled === undefined ? current.disabled_at : b.disabled ? Date.now() : null;
	// The enabled-owner check is part of the write so concurrent changes cannot remove the last owner.
	const [result] = await c.env.DB.batch([
		c.env.DB.prepare(`UPDATE users SET role = ?, games = ?, disabled_at = ?, gen = gen + 1 WHERE id = ? AND gen = ?
		AND (? OR role <> 'owner' OR disabled_at IS NOT NULL OR (? = 'owner' AND ? IS NULL)
		OR EXISTS (SELECT 1 FROM users AS other WHERE other.role = 'owner' AND other.disabled_at IS NULL AND other.id <> users.id))`).bind(
			next,
			scope,
			disabled,
			current.id,
			current.gen,
			!!c.env.ADMIN_TOKEN,
			next,
			disabled,
		),
		// Only revoke after this generation's UPDATE succeeded, in the same transaction.
		c.env.DB.prepare(`UPDATE invites SET used_at = ? WHERE used_at IS NULL AND (user_id = ? OR issued_by = ?)
			AND EXISTS (SELECT 1 FROM users WHERE id = ? AND gen = ?)`).bind(
			Date.now(),
			current.id,
			current.id,
			current.id,
			current.gen + 1,
		),
	]);
	if (!result.meta.changes) {
		const latest = await user(c);
		if (latest.gen !== current.gen) throw new HttpError(409, "Reload the member and try again.");
		throw new HttpError(409, "Keep at least one enabled owner.");
	}
	return json({ ok: true });
}
export async function resetUser(c: RouteCtx) {
	if (accessOn(c.env)) throw new HttpError(403, ACCESS_ONLY);
	const current = await user(c);
	currentAccess(c, current);
	const reset = await link(c, current.id, "reset");
	return json({ link: reset, emailed: await emailLink(c, current.email, current.name, reset, "reset") });
}
export async function acceptInvite(c: PublicCtx) {
	if (accessOn(c.env)) throw new HttpError(403, ACCESS_ONLY);
	// Without ADMIN_TOKEN the link would be used up and the member left signed out.
	if (!c.env.ADMIN_TOKEN) throw new HttpError(503, SIGN_IN_OFF);
	const b = await body(c.req);
	const password = await newPassword(b.password);
	const name = b.name === undefined ? null : text(b.name, "name");
	const tokenHash = await digest(c.params.token);
	const found = await c.env.DB.prepare(
		`SELECT invites.user_id, invites.issued_by, users.role, users.games, users.gen FROM invites
		JOIN users ON users.id = invites.user_id
		WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? AND purpose IN ('invite', 'reset')`,
	)
		.bind(tokenHash, Date.now())
		.first<StoredAccess & { user_id: string; issued_by: string | null; gen: number }>();
	if (!found) throw expired();
	let issuer: User | null = null;
	if (found.issued_by !== null) {
		issuer = await c.env.DB.prepare("SELECT id, role, games, gen, disabled_at FROM users WHERE id = ?")
			.bind(found.issued_by)
			.first<User>();
		const scope = issuer ? parseGames(issuer.games) : null;
		if (
			!issuer ||
			issuer.disabled_at !== null ||
			(issuer.role !== "owner" && issuer.role !== "admin") ||
			(issuer.role !== "owner" && scope === null) ||
			!contained(
				{ p: { kind: "user", id: issuer.id, name: "", role: issuer.role, games: scope ?? [], write: true } },
				found,
			)
		) {
			await c.env.DB.prepare("UPDATE invites SET used_at = ? WHERE token_hash = ? AND used_at IS NULL")
				.bind(Date.now(), tokenHash)
				.run();
			throw expired();
		}
	}
	const { hash, salt, iter } = await hashPassword(password);
	const now = Date.now();
	// D1 batches are transactions: claim the link and change the password together, including on concurrent use.
	const [changed] = await c.env.DB.batch([
		c.env.DB.prepare(`UPDATE users SET pw_hash = ?, pw_salt = ?, pw_iter = ?, name = coalesce(?, name), gen = gen + 1 WHERE id = ? AND gen = ? AND disabled_at IS NULL
			AND (? IS NULL OR EXISTS (SELECT 1 FROM users AS issuer WHERE issuer.id = ? AND issuer.gen = ? AND issuer.disabled_at IS NULL))
			AND EXISTS (SELECT 1 FROM invites WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?)`).bind(
			hash,
			salt,
			iter,
			name,
			found.user_id,
			found.gen,
			found.issued_by,
			found.issued_by,
			issuer?.gen ?? null,
			tokenHash,
			now,
		),
		c.env.DB.prepare(
			`UPDATE invites SET used_at = ? WHERE user_id = ? AND used_at IS NULL
			AND EXISTS (SELECT 1 FROM users WHERE id = invites.user_id AND disabled_at IS NULL)
			AND EXISTS (SELECT 1 FROM invites AS accepted WHERE accepted.token_hash = ? AND accepted.used_at IS NULL AND accepted.expires_at > ?)`,
		).bind(now, found.user_id, tokenHash, now),
	]);
	if (!changed.meta.changes) throw expired();
	await audit(
		c.env.DB,
		{
			kind: "user",
			id: found.user_id,
			name: name ?? "",
			role: found.role,
			games: parseGames(found.games) ?? [],
			write: true,
		},
		"member.accept",
		null,
		found.user_id,
		b,
	);
	// A later access change must invalidate this session, even if it races with signing the cookie.
	return sessionResponse(c.url, await userSession(c.env, found.user_id, found.gen + 1));
}
/** A signed-in member sets a new password by giving their current one. Every other session of theirs ends, and so do
 *  their unused invite and reset links; this browser gets a new session. */
export async function changePassword(c: RouteCtx) {
	if (accessOn(c.env)) throw new HttpError(403, ACCESS_ONLY);
	if (c.p.kind !== "user") throw new HttpError(403, "Members change their own password while signed in.");
	const b = await body(c.req);
	if (typeof b.current_password !== "string") throw new HttpError(400, "Send your current password.");
	const password = await newPassword(b.password);
	// A session left open must not become a way to guess the password.
	if (!(await allowed(c.env.LOGIN_LIMITER, `password:${c.p.id}`, SIGN_IN)))
		throw new HttpError(429, "Too many tries. Wait a minute and try again.");
	const current = await c.env.DB.prepare("SELECT id, gen, pw_hash, pw_salt, pw_iter FROM users WHERE id = ?")
		.bind(c.p.id)
		.first<{ id: string; gen: number; pw_hash: string | null; pw_salt: string | null; pw_iter: number | null }>();
	if (
		!current ||
		!(await checkPassword(
			b.current_password,
			current.pw_hash ?? DUMMY_HASH,
			current.pw_salt ?? DUMMY_SALT,
			current.pw_iter,
		))
	)
		throw new HttpError(403, "That isn't your current password.");
	const { hash, salt, iter } = await hashPassword(password);
	const [changed] = await c.env.DB.batch([
		c.env.DB.prepare(
			"UPDATE users SET pw_hash = ?, pw_salt = ?, pw_iter = ?, gen = gen + 1 WHERE id = ? AND gen = ? AND disabled_at IS NULL",
		).bind(hash, salt, iter, current.id, current.gen),
		// Only once this password was the one stored, in the same transaction.
		c.env.DB.prepare(
			`UPDATE invites SET used_at = ? WHERE user_id = ? AND used_at IS NULL
			AND EXISTS (SELECT 1 FROM users WHERE id = ? AND gen = ? AND pw_hash = ?)`,
		).bind(Date.now(), current.id, current.id, current.gen + 1, hash),
	]);
	if (!changed.meta.changes) throw new HttpError(409, "Your account changed meanwhile. Reload and try again.");
	return sessionResponse(c.url, await userSession(c.env, current.id, current.gen + 1));
}
// Resolve a member session or API token to the member whose access it uses.
async function creator(c: RouteCtx): Promise<string | null> {
	if (c.p.kind === "user") return c.p.id;
	if (c.p.kind === "api_token")
		return (
			(
				await c.env.DB.prepare("SELECT user_id FROM api_tokens WHERE id = ?")
					.bind(c.p.id)
					.first<{ user_id: string | null }>()
			)?.user_id ?? null
		);
	return null;
}
export async function tokens(c: RouteCtx) {
	const all = can(c.p, "manage_team");
	const sql =
		"SELECT id, name, user_id, role, games, write, created_at, last_used_day, expires_at, revoked_at FROM api_tokens";
	const query = all
		? c.env.DB.prepare(`${sql} ORDER BY created_at, id`)
		: c.env.DB.prepare(`${sql} WHERE user_id = ? ORDER BY created_at, id`).bind(await creator(c));
	return json({ tokens: visibleAccess(c, (await query.all<StoredAccess & { id: string }>()).results) });
}
export async function createToken(c: RouteCtx) {
	if (c.p.kind !== "user" && c.p.kind !== "admin_token") throw new HttpError(403, "Create tokens while signed in.");
	const b = await body(c.req);
	const name = text(b.name, "name");
	const next = role(b.role);
	if (!contains(c.p, { role: next, games: [] }))
		throw new HttpError(403, "A token can't have more than your own role.");
	const scope = await games(c, b.games, next);
	if (typeof b.write !== "boolean") throw new HttpError(400, "write must be true or false.");
	if (c.p.kind !== "admin_token") {
		if (b.write && !c.p.write) throw new HttpError(403, "A read-only token can't create a writable token.");
	}
	if (
		b.expires_days !== undefined &&
		(typeof b.expires_days !== "number" ||
			!Number.isFinite(b.expires_days) ||
			b.expires_days <= 0 ||
			!Number.isSafeInteger(Date.now() + b.expires_days * DAY))
	)
		throw new HttpError(400, "expires_days must be a positive number of days.");
	const id = randomHex(8);
	const token = `mw_${id}_${randomHex(24)}`;
	await c.env.DB.prepare(
		"INSERT INTO api_tokens (id, hash, name, user_id, role, games, write, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
	)
		.bind(
			id,
			await digest(token),
			name,
			await creator(c),
			next,
			storedGames(scope),
			b.write ? 1 : 0,
			Date.now(),
			typeof b.expires_days === "number" ? Date.now() + b.expires_days * DAY : null,
		)
		.run();
	return json({ id, token }, { status: 201 });
}
export async function revokeToken(c: RouteCtx) {
	const found = await c.env.DB.prepare("SELECT user_id FROM api_tokens WHERE id = ?")
		.bind(c.params.token)
		.first<{ user_id: string | null }>();
	if (!found) throw new HttpError(404, "No such token.");
	// Revoking is a write, though the route's need is "read" so a viewer can revoke their own tokens.
	if (!c.p.write) throw new HttpError(403, "A read-only token can't revoke tokens.");
	if (!can(c.p, "manage_team") && (found.user_id === null || found.user_id !== (await creator(c))))
		throw new HttpError(403, "Only the token's owner or a team manager can revoke it.");
	if (found.user_id === null || found.user_id !== (await creator(c))) {
		if (c.p.kind !== "admin_token" && c.p.role !== "owner") {
			if (found.user_id === null) throw new HttpError(403, "You can't change a member with more access than you have.");
			const owner = await c.env.DB.prepare("SELECT id, role, games, gen, disabled_at FROM users WHERE id = ?")
				.bind(found.user_id)
				.first<User>();
			if (!owner) throw new HttpError(403, "You can't change a member with more access than you have.");
			currentAccess(c, owner);
		}
	}
	await c.env.DB.prepare("UPDATE api_tokens SET revoked_at = coalesce(revoked_at, ?) WHERE id = ?")
		.bind(Date.now(), c.params.token)
		.run();
	return json({ ok: true });
}
