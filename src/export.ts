// Raw events out: one game's events a page at a time, its installs by id, and the CSV and NDJSON files a download
// writes. The API serves the pages (src/routes.ts); the admin's Data page loops over them and writes the file in the
// browser, so no single request does much work, whatever the size of the game.
//
// Pages are keyed by rid (ev's rowid), the order events were written in. The range is fixed by day, and rid grows
// (SQLite gives a new row the largest rowid plus one). The first page reads the range's first and last rid, and the
// cursor carries the last on, so paging ends at the range's last event rather than reading through the game's later
// history: an event written for one of the range's days after paging began (a late one from an offline device) comes
// in the next download of that range, not this one. A cursor stays
// right while the event it names is kept: deleting the newest rows lets SQLite hand their rowids out again, and VACUUM
// may renumber a table without an INTEGER PRIMARY KEY. Maywind runs no VACUUM, and deletes events with their game (an
// erasure or a reset), past a game's retention period (the oldest days, never the newest rows) and when one install is
// erased. Only the last can take the newest rows of the whole events table (every game's): when the install erased
// sent the deployment's latest events and nothing has been written since, the next events reuse their rids, and a
// cursor (a download's, or the export job's) already past them skips those next events. That is accepted: it needs an
// erasure to land on the very latest events between two pages, and the fix (AUTOINCREMENT) would mean rebuilding the
// events table.

import { EVENT_TYPES } from "../sdk/wire.ts";
import { projectQuery } from "./db.ts";
import { MAX_PAGE, MAX_RANGE_DAYS, PAGE, type RawEvent } from "./export-files.ts";
import { HttpError } from "./http.ts";
import { isDate } from "./segments.ts";

// The files are made in the browser (the admin's Data page) as well as here: they live in a module of their own.
export { type RawEvent, toCsv, toNdjson } from "./export-files.ts";

export type RawInstall = {
	install: string;
	first_day: string;
	platform: string;
	runtime: string;
	version: string;
	country: string | null;
};

const MAX_INSTALL_ID = 64; // as ingest takes them (ID in src/validate.ts)

// A window's row: its rid as edge, the range's last rid as last, and the event's columns when it is in the range (all
// null when it isn't).
type Row = Omit<RawEvent, "fields"> & { edge: number; last: number; rid: number | null; fields: string | null };

/** An event as stored: with its rid, which only the owner's bucket export carries. The rid counts the whole
 *  deployment's events, every game's, so the API leaves it out of the pages a game's members read. */
export type StoredEvent = RawEvent & { rid: number };

/** Where the next page starts: after the rid the last window ended on, up to the range's last rid when paging began. */
export type Cursor = { after: number; last: number };

// The page's bounds: on the first page the range's first and last rid, read in one statement; after a Cursor its own.
const BOUNDS = {
	first: "SELECT MIN(rid) - 1 AS lo, MAX(rid) AS hi FROM ev WHERE day BETWEEN :from AND :to",
	cursor: "SELECT :after AS lo, :last AS hi",
};

// A page is a window of at most `limit` of the game's events after the cursor, up to the range's last rid (one seek in
// events_in_order), joined to the events that window holds within the range and types. Each request reads at most
// `limit` rows however sparse the range, so a page can hold fewer events than the limit, even none, while next is set.
// The unary + keeps SQLite from reaching for the day or type indexes, which would read the whole range and sort it on
// every page. The first page starts at the range's first event and every page stops at its last, so neither the game's
// older history nor its later one is paged through.
const pageSql = (bounds: keyof typeof BOUNDS, types: boolean) => `WITH bounds AS (${BOUNDS[bounds]}),
win AS (
	SELECT rid FROM ev WHERE rid > (SELECT lo FROM bounds) AND rid <= (SELECT hi FROM bounds) ORDER BY rid LIMIT :limit
)
SELECT w.rid AS edge, (SELECT hi FROM bounds) AS last, e.rid, e.install_id AS install, e.session_id AS session,
	e.platform, e.runtime, e.version, e.country, e.type, e.name, e.status, e.value, e.item, e.currency, e.fields, e.detail,
	e.ts, e.day
FROM win w LEFT JOIN ev e ON e.rid = w.rid AND +e.day BETWEEN :from AND :to${
	types ? " AND +e.type IN (SELECT value FROM json_each(:types))" : ""
}
ORDER BY w.rid`;

/** One page of a game's events within [from, to] (UTC days), after the cursor: 0 for the range's first page, the page
 *  before's next. next is the cursor for the next page, null on the last. */
export async function eventPage(
	db: D1Database,
	projectId: string,
	o: { from: string; to: string; types?: string[]; after: 0 | Cursor; limit: number },
): Promise<{ events: StoredEvent[]; next: Cursor | null }> {
	const types = o.types?.length ? JSON.stringify(o.types) : null;
	const { after, last } = o.after === 0 ? { after: 0, last: null } : o.after;
	const rows = await projectQuery<Row>(db, projectId, pageSql(last === null ? "first" : "cursor", types !== null), {
		from: o.from,
		to: o.to,
		after,
		last,
		limit: o.limit,
		types,
	});
	const events: StoredEvent[] = [];
	for (const { edge: _, last: __, ...r } of rows)
		if (r.rid !== null) events.push({ ...r, rid: r.rid, fields: parseFields(r.fields) });
	// A full window may have more after it, unless it reached the range's last rid; a short one reached it.
	const end = rows.at(-1);
	return {
		events,
		next: !end || rows.length < o.limit || end.edge >= end.last ? null : { after: end.edge, last: end.last },
	};
}

// --- the API's cursor: sealed, so it shows no rid, and bound to its game, so another game's page refuses it

const KEY_SETTING = "raw-events-key";
const keys = new WeakMap<D1Database, Promise<CryptoKey>>();

// The deployment's key for cursors: made the first time one is needed and kept in settings, so every isolate shares it.
function cursorKey(db: D1Database): Promise<CryptoKey> {
	let key = keys.get(db);
	if (!key) {
		key = loadKey(db);
		keys.set(db, key);
		key.catch(() => keys.delete(db));
	}
	return key;
}

async function loadKey(db: D1Database): Promise<CryptoKey> {
	const read = () =>
		db.prepare("SELECT value FROM settings WHERE key = ?").bind(KEY_SETTING).first<{ value: string }>();
	let row = await read();
	if (!row) {
		const fresh = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
		// Two isolates at once: the first insert wins and both read it back.
		await db
			.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING")
			.bind(KEY_SETTING, fresh)
			.run();
		row = await read();
	}
	if (!row) throw new Error("the raw events key was not saved");
	return crypto.subtle.importKey("raw", fromBase64Url(row.value), "AES-GCM", false, ["encrypt", "decrypt"]);
}

const toBase64Url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
const fromBase64Url = (text: string) =>
	Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (ch) => ch.charCodeAt(0));

/** The cursor as the API sends it: opaque, and sealed to the game it pages. */
export async function sealCursor(db: D1Database, game: string, c: Cursor | null): Promise<string | null> {
	if (!c) return null;
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const sealed = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(game) },
		await cursorKey(db),
		new TextEncoder().encode(`${c.after}.${c.last}`),
	);
	return toBase64Url(new Uint8Array([...iv, ...new Uint8Array(sealed)]));
}

/** Where a page asked for with after= starts: 0 (the first page) or a cursor this game's page sealed. */
export async function openCursor(db: D1Database, game: string, text: string): Promise<0 | Cursor> {
	if (text === "0") return 0;
	let plain: string;
	try {
		if (!/^[\w-]{40,200}$/.test(text)) throw new Error("not a cursor");
		const bytes = fromBase64Url(text);
		const opened = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: new TextEncoder().encode(game) },
			await cursorKey(db),
			bytes.slice(12),
		);
		plain = new TextDecoder().decode(opened);
	} catch {
		throw new HttpError(400, BAD_CURSOR);
	}
	const m = /^(\d+)\.(\d+)$/.exec(plain);
	if (!m) throw new HttpError(400, BAD_CURSOR);
	return { after: Number(m[1]), last: Number(m[2]) };
}

// Fields are stored as the JSON object ingest checked. A row that somehow holds anything else exports none rather
// than stopping the download.
function parseFields(text: string | null): Record<string, unknown> | null {
	if (text === null) return null;
	try {
		const v: unknown = JSON.parse(text);
		return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/** One page of a game's installs, by install id after the cursor: the install log as it is now, or with `day` the
 *  installs first seen that day (the daily export's, one seek in installs_by_day). */
export async function installPage(
	db: D1Database,
	projectId: string,
	o: { after: string; limit: number; day?: string },
): Promise<{ installs: RawInstall[]; next: string | null }> {
	const installs = await projectQuery<RawInstall>(
		db,
		projectId,
		`SELECT install_id AS install, first_day, platform, runtime, version, country FROM inst
			WHERE ${o.day === undefined ? "" : "first_day = :day AND "}install_id > :after ORDER BY install_id LIMIT :limit`,
		{ after: o.after, limit: o.limit, day: o.day },
	);
	return { installs, next: installs.length < o.limit ? null : (installs.at(-1)?.install ?? null) };
}

// --- what a request asks for

const BAD_RANGE = "from and to must be YYYY-MM-DD days, from before to: send the same range with every page.";
const BAD_LIMIT = `limit must be a whole number from 1 to ${MAX_PAGE}; it defaults to ${PAGE}.`;

function readLimit(q: URLSearchParams): number {
	const text = q.get("limit");
	if (text === null) return PAGE;
	const n = Number(text);
	if (!/^\d+$/.test(text) || n < 1 || n > MAX_PAGE) throw new HttpError(400, BAD_LIMIT);
	return n;
}

/** A raw events page's query: from and to (required, at most MAX_RANGE_DAYS apart), types, after and limit. */
export function eventQuery(q: URLSearchParams) {
	const from = q.get("from"),
		to = q.get("to");
	if (!isDate(from) || !isDate(to) || from > to) throw new HttpError(400, BAD_RANGE);
	if (Date.parse(to) - Date.parse(from) > MAX_RANGE_DAYS * 86400000)
		throw new HttpError(400, `The range can be at most ${MAX_RANGE_DAYS} days: ask for a longer one range by range.`);
	const types = [...new Set((q.get("types") ?? "").split(",").filter(Boolean))];
	if (!types.every((t) => EVENT_TYPES.includes(t)))
		throw new HttpError(400, `types must be a comma-separated list of ${EVENT_TYPES.join(", ")}.`);
	return { from, to, types, after: q.get("after") ?? "0", limit: readLimit(q) };
}

const BAD_CURSOR = "after must be the previous page's next, or 0 (the default) for the first page.";

/** An installs page's query: after (an install id, default the start) and limit. */
export function installQuery(q: URLSearchParams) {
	const after = q.get("after") ?? "";
	if (after.length > MAX_INSTALL_ID)
		throw new HttpError(400, "after must be the previous page's next, or left out for the first page.");
	return { after, limit: readLimit(q) };
}
