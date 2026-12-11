// The Settings routes: the From address for email, a test send, the channels notifications go to, the daily export,
// the status page and the reporting currency revenue is converted into (src/fx.ts). Deployment-wide,
// so each needs manage_team on every game (canManageDeployment). Delivery itself is src/notify.ts.
import {
	AI_DAILY_MESSAGES,
	AI_DAILY_PER_MEMBER,
	binding,
	budgetPrincipal,
	DEFAULT_DAILY_MESSAGES,
	DEFAULT_DAILY_PER_MEMBER,
	DEFAULT_MODEL,
	limit,
	providerOrigin,
} from "./agent.ts";
import { body, json } from "./api.ts";
import { randomHex } from "./db.ts";
import { CURRENCY_SETTING, ECB_CURRENCIES, FX_HISTORY, latestRates, refreshRates, reportingCurrency } from "./fx.ts";
import { HttpError } from "./http.ts";
import {
	EXPORT_SETTING,
	EXPORT_TARGETS,
	type ExportEnv,
	type ExportSettings,
	exportBucket,
	exportFix,
	lastExport,
	R2_FIX,
	readExport,
	SECRETS_FIX,
} from "./jobs/export.ts";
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
	privateHost,
	sendMail,
	shownTarget,
} from "./notify.ts";
import { canManageDeployment } from "./roles.ts";
import type { RouteCtx } from "./routes.ts";
import { utf8 } from "./s3.ts";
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
	const [email, visible, notes, currency] = await Promise.all([
		mailStatus(c.env, c.env.DB, c.url.hostname),
		getSetting(c.env.DB, STATUS_SETTING),
		notesQuery(c.env.DB, Date.now()).all<StatusNote>(),
		currencyView(c.env.DB),
	]);
	// The status page: whether the setting makes it public, the hostname that always serves it (if any), and its notes.
	return json({
		email,
		status_page: { public: visible === "public", host: c.env.STATUS_HOST || null, notes: notes.results },
		currency,
	});
}

// --- the reporting currency (src/fx.ts): revenue in one currency, at the ECB's daily rates

/** The reporting currency (null keeps each currency apart), the ones it may be, and the latest day with rates. */
async function currencyView(db: D1Database) {
	const [value, latest] = await Promise.all([reportingCurrency(db), latestRates(db)]);
	return { value, options: [...ECB_CURRENCIES], latest };
}

export async function putCurrency(c: RouteCtx) {
	mayManage(c);
	const { currency } = await body(c.req);
	if (currency !== null && !(typeof currency === "string" && ECB_CURRENCIES.includes(currency)))
		throw new HttpError(
			400,
			`Send currency as one of the ECB's currencies (${ECB_CURRENCIES.join(", ")}), or null to keep each currency separate.`,
		);
	const db = c.env.DB;
	const before = await reportingCurrency(db);
	await putSetting(db, CURRENCY_SETTING, currency);
	// The first time (from none), the 90 days before today are fetched at once, so charts of the past convert. When that
	// fails the currency is set all the same, and the fx job fetches the 90 days at its next run.
	let rates: { ok: true; outcome: string } | { ok: false; error: string } | undefined;
	if (currency !== null && before === null) {
		await putSetting(db, FX_HISTORY, null);
		try {
			rates = { ok: true, outcome: await refreshRates(db, true) };
		} catch (error) {
			rates = { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	}
	return json({ ...(await currencyView(db)), ...(rates ? { rates } : {}) });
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

// --- the daily export: where it goes (src/jobs/export.ts). The S3 key is two Worker secrets: never stored, never shown.

const MAX_PREFIX = 200;
const MAX_EXPORT_GAMES = 100;
const BUCKET = /^[A-Za-z0-9][A-Za-z0-9._-]{0,221}$/;
const REGION = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PREFIX = /^[A-Za-z0-9._\-/]*$/;

async function exportView(c: RouteCtx, s: ExportSettings) {
	const env: ExportEnv = c.env;
	return {
		...s,
		r2: !!env.EXPORTS,
		s3: !!(env.EXPORT_S3_KEY_ID && env.EXPORT_S3_SECRET),
		last: await lastExport(c.env.DB),
	};
}

export async function readExportSettings(c: RouteCtx) {
	mayManage(c);
	return json(await exportView(c, await readExport(c.env.DB)));
}

// An S3 endpoint: an https origin on a public host, as webhooks are (src/notify.ts): on celld the Worker can reach the
// operator's own network.
function checkEndpoint(value: unknown): string {
	if (typeof value !== "string" || !value.trim())
		throw new HttpError(
			400,
			"Send endpoint: the bucket store's https address, like https://s3.eu-west-1.amazonaws.com.",
		);
	const url = URL.parse(value.trim());
	if (url?.protocol !== "https:") throw new HttpError(400, "The endpoint must start with https://.");
	if (url.username || url.password)
		throw new HttpError(400, "Leave a user name and password out of the endpoint: the key goes in Worker secrets.");
	if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash)
		throw new HttpError(400, "Send the endpoint without a path: the bucket and prefix are set on their own.");
	const host = url.hostname.toLowerCase().replace(/\.$/, "");
	if (privateHost(host))
		throw new HttpError(
			400,
			`${host} is a local, private or reserved address. Maywind doesn't send exports into the network it runs in.`,
		);
	return url.origin;
}

function checkPrefix(value: unknown): string {
	const usage = `Send prefix as a path in the bucket, up to ${MAX_PREFIX} characters of letters, digits, . _ - and /, without a leading slash, an empty part (//) or a part that is "." or "..", or "" for the bucket's root.`;
	if (value === undefined || value === null) return "";
	if (typeof value !== "string") throw new HttpError(400, usage);
	const prefix = value.trim().replace(/\/+$/, "");
	// Each part between slashes is a name: a store may resolve "." and ".." as a file system would, or keep "" as a key.
	const parts = prefix.split("/");
	if (
		prefix.length > MAX_PREFIX ||
		!PREFIX.test(prefix) ||
		(prefix !== "" && parts.some((p) => p === "" || p === "." || p === ".."))
	)
		throw new HttpError(400, usage);
	return prefix;
}

async function checkGames(db: D1Database, value: unknown): Promise<"*" | string[]> {
	if (value === undefined || value === "*") return "*";
	const usage = `Send games as "*" for every game, or a list of up to ${MAX_EXPORT_GAMES} game ids.`;
	if (!Array.isArray(value) || !value.every((id): id is string => typeof id === "string" && id.length <= 64))
		throw new HttpError(400, usage);
	const games = [...new Set(value)];
	if (games.length > MAX_EXPORT_GAMES) throw new HttpError(400, usage);
	const { results } = await db
		.prepare("SELECT id FROM projects WHERE id IN (SELECT value FROM json_each(?))")
		.bind(JSON.stringify(games))
		.all<{ id: string }>();
	const missing = games.find((id) => !results.some((r) => r.id === id));
	if (missing) throw new HttpError(400, `No game ${missing}: GET /api/games lists them.`);
	return games;
}

export async function putExportSettings(c: RouteCtx) {
	mayManage(c);
	const b = await body(c.req);
	const target = EXPORT_TARGETS.find((t) => t === b.target);
	if (!target) throw new HttpError(400, "target must be r2, s3 or off.");
	const env: ExportEnv = c.env;
	const s3 = target === "s3";
	// The S3 fields are checked whenever they are sent (and required for s3), so off keeps them for next time.
	const given = (v: unknown) => v !== undefined && v !== null && v !== "";
	const endpoint = s3 || given(b.endpoint) ? checkEndpoint(b.endpoint) : null;
	if ((s3 || given(b.bucket)) && (typeof b.bucket !== "string" || !BUCKET.test(b.bucket.trim())))
		throw new HttpError(400, "Send bucket: the bucket's name, as the store shows it.");
	if ((s3 || given(b.region)) && (typeof b.region !== "string" || !REGION.test(b.region.trim())))
		throw new HttpError(400, "Send region, like eu-west-1; auto for R2 and Google Cloud Storage.");
	const settings: ExportSettings = {
		target,
		endpoint,
		bucket: typeof b.bucket === "string" && b.bucket.trim() ? b.bucket.trim() : null,
		region: typeof b.region === "string" && b.region.trim() ? b.region.trim() : null,
		prefix: checkPrefix(b.prefix),
		games: await checkGames(c.env.DB, b.games),
	};
	if (target === "r2" && !env.EXPORTS)
		throw new HttpError(400, `This deployment has no EXPORTS (R2) binding.\n${R2_FIX}`);
	if (s3 && !(env.EXPORT_S3_KEY_ID && env.EXPORT_S3_SECRET))
		throw new HttpError(400, `The bucket's key isn't set.\n${SECRETS_FIX}`);
	await putSetting(c.env.DB, EXPORT_SETTING, JSON.stringify(settings));
	// A game taken out of the export loses its queued days (export:<id>:<day>); one added starts with the next day.
	if (settings.games !== "*")
		await c.env.DB.prepare(
			"DELETE FROM settings WHERE key GLOB 'export:*:*' AND substr(key, 8, instr(substr(key, 8), ':') - 1) NOT IN (SELECT value FROM json_each(?))",
		)
			.bind(JSON.stringify(settings.games))
			.run();
	return json(await exportView(c, settings));
}

/** The test file: written, then deleted, at <prefix>/.maywind-test. */
const TEST_KEY = ".maywind-test";

export async function testExport(c: RouteCtx) {
	mayManage(c);
	const s = await readExport(c.env.DB);
	if (s.target === "off") throw new HttpError(400, "Export is off: choose R2 or an S3-compatible bucket, and save.");
	try {
		const bucket = exportBucket(c.env, s);
		await bucket.put(TEST_KEY, utf8("Maywind can write here.\n"), "text/plain");
		await bucket.delete(TEST_KEY);
		return json({ ok: true });
	} catch (error) {
		return json({ ok: false, error: error instanceof Error ? error.message : String(error), fix: exportFix(error) });
	}
}

// The AI card: whether the agent has a model (Workers AI's binding, or the provider at AI_BASE_URL: its origin only),
// the model, the daily message limits (settings rows src/agent.ts enforces) and
// today's usage, the deployment's ('*') and the caller's own.
const MAX_AI_LIMIT = 100_000;
type Usage = { messages: number; input: number; output: number };

async function aiView(c: RouteCtx) {
	const db = c.env.DB;
	const day = new Date().toISOString().slice(0, 10);
	const [all, mine, rows] = await Promise.all([
		limit(db, AI_DAILY_MESSAGES, DEFAULT_DAILY_MESSAGES),
		limit(db, AI_DAILY_PER_MEMBER, DEFAULT_DAILY_PER_MEMBER),
		db
			.prepare("SELECT principal, messages, input, output FROM ai_usage WHERE day = ? AND principal IN ('*', ?)")
			.bind(day, budgetPrincipal(c.p))
			.all<Usage & { principal: string }>(),
	]);
	const used = (own: boolean): Usage => {
		const row = rows.results.find((r) => (r.principal === "*") !== own);
		return { messages: row?.messages ?? 0, input: row?.input ?? 0, output: row?.output ?? 0 };
	};
	return {
		connected: binding(c.env) !== null,
		provider: providerOrigin(c.env),
		model: c.env.AI_MODEL || DEFAULT_MODEL,
		daily_messages: all,
		daily_messages_per_member: mine,
		today: used(false),
		mine: used(true),
	};
}

export async function readAi(c: RouteCtx) {
	mayManage(c);
	return json(await aiView(c));
}

export async function putAi(c: RouteCtx) {
	mayManage(c);
	const sent = await body(c.req);
	const values = [sent.daily_messages, sent.daily_messages_per_member];
	if (!values.every((v) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_AI_LIMIT))
		throw new HttpError(
			400,
			`Send daily_messages and daily_messages_per_member, each a whole number from 0 to ${MAX_AI_LIMIT} (0 turns the agent off).`,
		);
	await putSetting(c.env.DB, AI_DAILY_MESSAGES, String(values[0]));
	await putSetting(c.env.DB, AI_DAILY_PER_MEMBER, String(values[1]));
	return json(await aiView(c));
}
