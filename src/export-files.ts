// The files raw events are downloaded as: CSV and NDJSON, made from the pages the API serves (src/export.ts). The
// admin's Data page makes them in the browser, so this module uses nothing a browser lacks.

export type RawEvent = {
	install: string;
	session: string;
	platform: string;
	runtime: string;
	version: string;
	country: string | null;
	type: string;
	name: string | null;
	status: string | null;
	value: number | null;
	item: string | null;
	currency: string | null;
	fields: Record<string, unknown> | null;
	detail: string | null;
	ts: number;
	day: string;
};

export type RawInstall = {
	install: string;
	first_day: string;
	platform: string;
	runtime: string;
	version: string;
	country: string | null;
	source: string | null;
};

/** The most events (or installs) one page holds. */
export const MAX_PAGE = 10_000;
/** The default page. */
export const PAGE = 1000;
/** The page the admin's download asks for: small enough that making one page's file stays near Workers Free's 10 ms of
 *  CPU a request. Chosen for that, not measured there. */
export const DOWNLOAD_PAGE = 2000;
/** The longest range one paging covers: from and to at most this many days apart. */
export const MAX_RANGE_DAYS = 92;

/** The columns in their order: a CSV's header, and each event's keys. */
const COLUMNS = [
	"install",
	"session",
	"platform",
	"runtime",
	"version",
	"country",
	"type",
	"name",
	"status",
	"value",
	"item",
	"currency",
	"fields",
	"detail",
	"ts",
	"day",
] as const satisfies readonly (keyof RawEvent)[];

// A cell a spreadsheet would run as a formula gets a leading apostrophe. Only text: a number like -5 is a number.
const FORMULA = /^[=+\-@\t\r]/;
function cell(v: RawEvent[keyof RawEvent]): string {
	if (v === null) return "";
	const text = typeof v === "object" ? JSON.stringify(v) : String(v);
	const safe = typeof v === "string" && FORMULA.test(text) ? `'${text}` : text;
	// RFC 4180: a cell with a comma, a quote or a line break is quoted, and its quotes doubled.
	return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** Events as CSV (RFC 4180, CRLF line ends), fields as a JSON column; with the header line when asked. */
export function toCsv(rows: RawEvent[], header: boolean): string {
	const lines = rows.map((r) => COLUMNS.map((c) => cell(r[c])).join(","));
	if (header) lines.unshift(COLUMNS.join(","));
	return lines.length ? `${lines.join("\r\n")}\r\n` : "";
}

/** Events as NDJSON: one JSON object per line, fields nested. */
export function toNdjson(rows: RawEvent[]): string {
	return rows.map((r) => `${JSON.stringify(r)}\n`).join("");
}
