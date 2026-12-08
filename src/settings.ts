// The Settings routes: the From address for email, a test send, and the channels notifications go to. Deployment-wide,
// so each needs manage_team on every game (canManageDeployment). Delivery itself is src/notify.ts.
import { body, json } from "./api.ts";
import { randomHex } from "./db.ts";
import { HttpError } from "./http.ts";
import { getSetting, putSetting } from "./jobs.ts";
import {
	BINDING_FIX,
	CHANNEL_KINDS,
	type Channel,
	checkTarget,
	deliver,
	isAddress,
	MAIL_FROM,
	MAX_CHANNELS,
	type MailEnv,
	type Message,
	mailStatus,
	NO_BINDING,
	sendMail,
	shownTarget,
} from "./notify.ts";
import { canManageDeployment } from "./roles.ts";
import type { RouteCtx } from "./routes.ts";
import { forgetStatus, notesQuery, STATUS_SETTING } from "./status.ts";
import type { StatusNote } from "./status-shape.ts";

type Row = Channel & {
	created_at: number;
	last_ok: number | null;
	last_error: string | null;
	last_fix: string | null;
};

function mayManage(c: RouteCtx) {
	if (!canManageDeployment(c.p))
		throw new HttpError(403, "Only members with access to every game can change settings and channels.");
}

// What the API shows of a channel: never its secret, and of a web address only its origin.
const listed = ({ secret: _secret, ...row }: Row) => ({ ...row, target: shownTarget(row.kind, row.target) });

const testMessage = (c: RouteCtx): Message => ({
	subject: "Maywind test message",
	text: "This is a test message from Maywind. If you can read it, notifications reach you here.",
	url: `${c.url.origin}/#/settings`,
	event: "test",
	game: null,
});

export async function read(c: RouteCtx) {
	mayManage(c);
	const [email, visible, notes] = await Promise.all([
		mailStatus(c.env, c.env.DB, c.url.hostname),
		getSetting(c.env.DB, STATUS_SETTING),
		notesQuery(c.env.DB, Date.now()).all<StatusNote>(),
	]);
	// The status page: whether the setting makes it public, the hostname that always serves it (if any), and its notes.
	return json({
		email,
		status_page: { public: visible === "public", host: c.env.STATUS_HOST || null, notes: notes.results },
	});
}

export async function putStatusPage(c: RouteCtx) {
	mayManage(c);
	const { public: shown } = await body(c.req);
	if (typeof shown !== "boolean") throw new HttpError(400, "Send public as true or false.");
	await putSetting(c.env.DB, STATUS_SETTING, shown ? "public" : null);
	await forgetStatus(c.url.origin);
	return json({ public: shown });
}

/** The most notes kept: the page shows 50, and delete clears the rest. */
const MAX_NOTES = 100;

export async function createNote(c: RouteCtx) {
	mayManage(c);
	const b = await body(c.req);
	const title = typeof b.title === "string" ? b.title.trim() : "";
	const text = typeof b.body === "string" ? b.body.trim() : "";
	if (!title || title.length > 120) throw new HttpError(400, "Send title as text, up to 120 characters.");
	if (!text || text.length > 2000) throw new HttpError(400, "Send body as text, up to 2000 characters.");
	// The limit is checked in the insert itself, so two at once can't both take the last place.
	const { meta } = await c.env.DB.prepare(
		"INSERT INTO status_notes (ts, title, body) SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM status_notes) < ?",
	)
		.bind(Date.now(), title, text, MAX_NOTES)
		.run();
	if (!meta.changes)
		throw new HttpError(409, `A deployment keeps at most ${MAX_NOTES} status notes. Delete one to add another.`);
	return json({ id: meta.last_row_id }, { status: 201 });
}

// The note's id from the address: whole numbers only, anything else is no note.
function noteId(c: RouteCtx): number {
	if (!/^\d{1,15}$/.test(c.params.note)) throw new HttpError(404, "No such note.");
	return Number(c.params.note);
}

export async function resolveNote(c: RouteCtx) {
	mayManage(c);
	// Resolving twice keeps the first time.
	const { meta } = await c.env.DB.prepare("UPDATE status_notes SET resolved_at = COALESCE(resolved_at, ?) WHERE id = ?")
		.bind(Date.now(), noteId(c))
		.run();
	if (!meta.changes) throw new HttpError(404, "No such note.");
	return json({ ok: true });
}

export async function deleteNote(c: RouteCtx) {
	mayManage(c);
	const { meta } = await c.env.DB.prepare("DELETE FROM status_notes WHERE id = ?").bind(noteId(c)).run();
	if (!meta.changes) throw new HttpError(404, "No such note.");
	return json({ ok: true });
}

export async function putEmail(c: RouteCtx) {
	mayManage(c);
	const { from } = await body(c.req);
	if (from === null || from === "") await putSetting(c.env.DB, MAIL_FROM, null);
	else if (typeof from === "string" && isAddress(from.trim()))
		await putSetting(c.env.DB, MAIL_FROM, from.trim().toLowerCase());
	else throw new HttpError(400, "Send from as one email address, like maywind@example.com, or null to clear it.");
	return json(await mailStatus(c.env, c.env.DB, c.url.hostname));
}

export async function testEmail(c: RouteCtx) {
	mayManage(c);
	const { to } = await body(c.req);
	let address: string | undefined;
	if (to !== undefined) {
		if (typeof to !== "string" || !isAddress(to.trim()))
			throw new HttpError(400, "Send to as one email address, or leave it out to send to your own.");
		address = to.trim();
	} else if (c.p.kind === "user") {
		const own = await c.env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(c.p.id).first<{ email: string }>();
		address = own?.email;
	}
	if (!address)
		throw new HttpError(400, "Send to: the address to send the test to. The admin token has none of its own.");
	return json(await sendMail(c.env, c.env.DB, [address], testMessage(c)));
}

export async function channels(c: RouteCtx) {
	mayManage(c);
	const { results } = await c.env.DB.prepare(
		"SELECT id, name, kind, target, secret, created_at, last_ok, last_error, last_fix FROM channels ORDER BY created_at, rowid",
	).all<Row>();
	return json({ channels: results.map(listed) });
}

export async function createChannel(c: RouteCtx) {
	mayManage(c);
	const b = await body(c.req);
	const name = typeof b.name === "string" ? b.name.trim() : "";
	if (!name || name.length > 80) throw new HttpError(400, "Send name as text, up to 80 characters.");
	const kind = CHANNEL_KINDS.find((k) => k === b.kind);
	if (!kind) throw new HttpError(400, "kind must be email, slack, discord or webhook.");
	if (typeof b.target !== "string")
		throw new HttpError(400, "Send target: the email addresses, or the https address to post to.");
	const env: MailEnv = c.env;
	if (kind === "email" && !env.EMAIL) throw new HttpError(400, `${NO_BINDING}\n${BINDING_FIX}`);
	const target = checkTarget(kind, b.target);
	const row: Row = {
		id: `ch_${randomHex(8)}`,
		name,
		kind,
		target,
		secret: randomHex(32),
		created_at: Date.now(),
		last_ok: null,
		last_error: null,
		last_fix: null,
	};
	// The limit is checked in the insert itself, so two at once can't both take the last place.
	const { meta } = await c.env.DB.prepare(
		`INSERT INTO channels (id, name, kind, target, secret, created_at) SELECT ?, ?, ?, ?, ?, ?
		WHERE (SELECT COUNT(*) FROM channels) < ?`,
	)
		.bind(row.id, row.name, row.kind, row.target, row.secret, row.created_at, MAX_CHANNELS)
		.run();
	if (!meta.changes)
		throw new HttpError(409, `A deployment has at most ${MAX_CHANNELS} channels. Delete one to add another.`);
	// The secret is in this reply only.
	return json({ id: row.id, secret: row.secret, channel: listed(row) }, { status: 201 });
}

async function channel(c: RouteCtx): Promise<Channel> {
	const found = await c.env.DB.prepare("SELECT id, name, kind, target, secret FROM channels WHERE id = ?")
		.bind(c.params.channel)
		.first<Channel>();
	if (!found) throw new HttpError(404, "No such channel.");
	return found;
}

export async function deleteChannel(c: RouteCtx) {
	mayManage(c);
	const { meta } = await c.env.DB.prepare("DELETE FROM channels WHERE id = ?").bind(c.params.channel).run();
	if (!meta.changes) throw new HttpError(404, "No such channel.");
	return json({ ok: true });
}

export async function testChannel(c: RouteCtx) {
	mayManage(c);
	return json(await deliver(c.env, c.env.DB, await channel(c), testMessage(c)));
}
