// Exchange rates: the European Central Bank's daily reference rates, and revenue converted with them into the
// reporting currency (the deployment-wide setting "currency"; unset, revenue stays in each game's main currency, never
// added across currencies). The rates are fetched by the fx job (src/jobs/fx.ts) once a day, and once over 90 days when
// the currency is first set (src/settings.ts). A request to the ECB is a plain GET of its public file: it carries
// nothing of the deployment or its players.
//
// A purchase is converted at the rate of its own day, or the latest one before it (weekends and the ECB's holidays have
// none of their own), never at 0. Before the first stored rate, the first one is used. A currency the ECB doesn't
// publish has no rate at all: its purchases are left out, and the result's note names it (src/metrics.ts).

/** The setting holding the reporting currency, an ISO 4217 code from ECB_CURRENCIES; unset keeps each currency apart. */
export const CURRENCY_SETTING = "currency";
/** Set (to the latest day it held) once the ECB's 90-day history is stored: until then the fx job fetches it. */
export const FX_HISTORY = "fx.history";
export const ECB_DAILY = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
export const ECB_90_DAYS = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml";
/** The currencies a reporting currency may be: the euro, then those the ECB publishes a daily rate for. */
export const ECB_CURRENCIES: readonly string[] = [
	"EUR",
	"AUD",
	"BRL",
	"CAD",
	"CHF",
	"CNY",
	"CZK",
	"DKK",
	"GBP",
	"HKD",
	"HUF",
	"IDR",
	"ILS",
	"INR",
	"ISK",
	"JPY",
	"KRW",
	"MXN",
	"MYR",
	"NOK",
	"NZD",
	"PHP",
	"PLN",
	"RON",
	"SEK",
	"SGD",
	"THB",
	"TRY",
	"USD",
	"ZAR",
];

export type EcbDay = { day: string; rates: Record<string, number> };
/** A stored rate: units of `currency` per euro on `day`. */
export type RateRow = { currency: string; day: string; per_eur: number };

const DAY_CUBE = /<Cube\s+time=(['"])(\d{4}-\d{2}-\d{2})\1\s*>([\s\S]*?)<\/Cube>/g;
const RATE_CUBE = /<Cube\s+currency=(['"])([A-Z]{3})\1\s+rate=(['"])([0-9.]+)\3\s*\/>/g;

/** The days and rates in one of the ECB's files (the daily one, or the 90-day history, newest first), read by regular
 *  expressions over its <Cube> elements. A rate that isn't a positive number is left out; anything else reads as no
 *  days. The euro is the base (1) and isn't listed. */
export function parseEcb(xml: string): EcbDay[] {
	const days: EcbDay[] = [];
	for (const [, , day, inner] of xml.matchAll(DAY_CUBE)) {
		const rates: Record<string, number> = {};
		for (const [, , currency, , rate] of inner.matchAll(RATE_CUBE)) {
			const n = Number(rate);
			if (Number.isFinite(n) && n > 0) rates[currency] = n;
		}
		if (Object.keys(rates).length) days.push({ day, rates });
	}
	return days;
}

const rows = (days: EcbDay[]) => days.flatMap((d) => Object.entries(d.rates).map(([cur, rate]) => [d.day, cur, rate]));

/** One statement writing every rate of `days` (one bound value, however many), replacing a stored one. */
function storeStatement(db: D1Database, days: EcbDay[]): D1PreparedStatement {
	return db
		.prepare(
			`INSERT INTO fx_rates (day, currency, per_eur)
			SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(?1) WHERE true
			ON CONFLICT (currency, day) DO UPDATE SET per_eur = excluded.per_eur`,
		)
		.bind(JSON.stringify(rows(days)));
}

/** Stores the rates of `days` in one statement. Returns how many rates. */
export async function storeRates(db: D1Database, days: EcbDay[]): Promise<number> {
	const n = rows(days).length;
	if (n) await storeStatement(db, days).run();
	return n;
}

/** Fetches the ECB's rates (its 90-day history, or the day's) and stores them, with FX_HISTORY once the history is
 *  stored: one fetch and one batch, the fetch given up after timeoutMs. Says what it stored; throws what went wrong, with
 *  the ECB's status. */
export async function refreshRates(db: D1Database, history: boolean, timeoutMs = 10_000): Promise<string> {
	const url = history ? ECB_90_DAYS : ECB_DAILY;
	const res = await fetch(url, {
		headers: { accept: "application/xml, text/xml" },
		signal: AbortSignal.timeout(timeoutMs),
	}).catch((error: unknown) => {
		if (error instanceof Error && error.name === "TimeoutError")
			throw new Error(
				`The ECB didn't answer within ${timeoutMs / 1000} s for ${url}. The rates are fetched again on the next run.`,
			);
		throw error;
	});
	if (!res.ok)
		throw new Error(`The ECB answered ${res.status} for ${url}. The rates are fetched again on the next run.`);
	const days = parseEcb(await res.text());
	if (!days.length)
		throw new Error(`The ECB's answer from ${url} held no rates. They are fetched again on the next run.`);
	// biome-ignore lint/complexity/useMathMinMax: days are "2026-12-03" strings; Math.max would turn them into NaN
	const latest = days.map((d) => d.day).reduce((a, b) => (a > b ? a : b));
	await db.batch([
		storeStatement(db, days),
		...(history
			? [
					db
						.prepare(
							"INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
						)
						.bind(FX_HISTORY, latest),
				]
			: []),
	]);
	const n = `${days.length} day${days.length === 1 ? "" : "s"}`;
	return `${n} of rates${history ? " from the ECB's 90-day history" : ""}, latest ${latest}`;
}

/** The reporting currency, or null when revenue stays in each currency. */
export async function reportingCurrency(db: D1Database): Promise<string | null> {
	const row = await db
		.prepare("SELECT value FROM settings WHERE key = ?")
		.bind(CURRENCY_SETTING)
		.first<{ value: string }>();
	return row?.value ?? null;
}

/** The latest day with stored rates (the dollar's, which the ECB publishes every day it publishes), or null. */
export async function latestRates(db: D1Database): Promise<string | null> {
	const row = await db
		.prepare("SELECT MAX(day) AS day FROM fx_rates WHERE currency = 'USD'")
		.first<{ day: string | null }>();
	return row?.day ?? null;
}

// Each currency's rates from the latest one on or before `from` (or, with none that old, its earliest, even when that is
// after `to`) to `to`: a seek by (currency, day) for each, never a read of the whole table, which grows by a few dozen
// rows a day.
const RATES_SQL = `WITH b AS (SELECT c.value AS currency, COALESCE(
		(SELECT MAX(p.day) FROM fx_rates AS p WHERE p.currency = c.value AND p.day <= ?2),
		(SELECT MIN(p.day) FROM fx_rates AS p WHERE p.currency = c.value)) AS lo FROM json_each(?1) AS c)
	SELECT r.currency, r.day, r.per_eur FROM b JOIN fx_rates AS r ON r.currency = b.currency
	WHERE r.day >= b.lo AND r.day <= max(?3, b.lo)`;

/** The stored rates a conversion of the days from `from` to `to` needs: every ECB currency's within the range, and
 *  the latest before it, or its earliest when it has none before (so a range before the first stored rate converts at
 *  that rate rather than dropping the currency). */
export async function loadRates(db: D1Database, from: string, to: string): Promise<RateRow[]> {
	const { results } = await db
		.prepare(RATES_SQL)
		.bind(JSON.stringify(ECB_CURRENCIES.filter((c) => c !== "EUR")), from, to)
		.all<RateRow>();
	return results;
}

/** The converter into the reporting currency for the days from `from` to `to`, or null when none is set: the setting
 *  and the rates read in one batch (one query), for a caller with no metric context to remember the setting in. */
export async function loadConversion(db: D1Database, from: string, to: string): Promise<Converter | null> {
	const [setting, rates] = await db.batch<Record<string, unknown>>([
		db.prepare("SELECT value FROM settings WHERE key = ?").bind(CURRENCY_SETTING),
		db.prepare(RATES_SQL).bind(JSON.stringify(ECB_CURRENCIES.filter((c) => c !== "EUR")), from, to),
	]);
	const target = setting.results[0]?.value;
	if (typeof target !== "string") return null;
	const rows = rates.results.map((r) => ({
		currency: String(r.currency),
		day: String(r.day),
		per_eur: Number(r.per_eur),
	}));
	return converter(rows, target);
}

export type Converter = {
	/** The reporting currency. */
	to: string;
	/** The currencies that convert: the reporting currency, and with a rate for it, the euro and every one with a rate. */
	kept: string[];
	/** What an amount in `currency` on `day` is multiplied by; null when there is no rate to convert it with. */
	factor(currency: string, day: string): number | null;
};

/** Converts into `to` with `rows` (loadRates): at each day's rate, or the latest before it, or the first after it. */
export function converter(rows: RateRow[], to: string): Converter {
	const by = new Map<string, RateRow[]>();
	for (const r of rows) by.set(r.currency, [...(by.get(r.currency) ?? []), r]);
	for (const list of by.values()) list.sort((a, b) => (a.day < b.day ? -1 : 1));
	const rate = (currency: string, day: string): number | null => {
		if (currency === "EUR") return 1;
		const list = by.get(currency);
		if (!list?.length) return null;
		let found = list[0];
		for (const r of list) {
			if (r.day > day) break;
			found = r;
		}
		return Number(found.per_eur);
	};
	const factor = (currency: string, day: string) => {
		if (currency === to) return 1;
		const [a, b] = [rate(to, day), rate(currency, day)];
		return a === null || b === null ? null : a / b;
	};
	const reachable = to === "EUR" || by.has(to);
	return { to, kept: reachable ? [...new Set([to, "EUR", ...by.keys()])] : [to], factor };
}

/** For SQL that converts row by row, where a sum can't be split by currency and day (each install's spend, each item's
 *  buyers): a CTE `fx`, one row per day of the period (fx_day, its first and last ms fx_lo and fx_hi, and fx_k, the
 *  factor of each currency that converts, as JSON), read from the bound value :fx that `factors` makes. `from` and `on`
 *  walk the days and, for each, seek that day's events (`f`) by their ts index: every event of the period once (the
 *  days are the period: add no other range on day, or the seek reads the whole period for each day). `factor` is the
 *  event's currency's factor on its day, NULL for a currency without a rate. */
export const convertSql = () => ({
	cte: `, fx AS MATERIALIZED (SELECT key AS fx_day, json_extract(value, '$.lo') AS fx_lo, json_extract(value, '$.hi') AS fx_hi, json_extract(value, '$.k') AS fx_k FROM json_each(:fx))`,
	from: "fx CROSS JOIN f",
	on: "f.day = fx_day AND f.ts >= fx_lo AND f.ts < fx_hi",
	factor: "json_extract(fx_k, '$.' || f.currency)",
});

const DAY_MS = 86_400_000;
/** convertSql's :fx for `days`: one bound value, however many days and currencies. */
export const factors = (conv: Converter, days: string[]) =>
	JSON.stringify(
		Object.fromEntries(
			days.map((day) => [
				day,
				{
					lo: Date.parse(day),
					hi: Date.parse(day) + DAY_MS,
					k: Object.fromEntries(conv.kept.map((cur) => [cur, conv.factor(cur, day)])),
				},
			]),
		),
	);
