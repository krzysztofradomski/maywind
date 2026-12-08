// The fx job (src/jobs.ts), daily from 16:30 UTC, after the ECB publishes its reference rates (around 16:00 CET): with
// a reporting currency set, one fetch of the ECB's file and one batch storing its rates (src/fx.ts). The 90-day history
// until it has been stored once (setting the currency stores it, and this retries when that failed), then the day's.
// Without a reporting currency nothing is fetched. The request carries no user data: a plain GET of a public file.

import { CURRENCY_SETTING, FX_HISTORY, refreshRates } from "../fx.ts";

/** 16:30 UTC. */
export const FX_AT = 16.5;
/** The read of the two settings, then the batch that stores the rates. */
export const FX_BUDGET = 2;

export async function runFx(env: Env): Promise<string> {
	const { results } = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN (?1, ?2)")
		.bind(CURRENCY_SETTING, FX_HISTORY)
		.all<{ key: string; value: string }>();
	const set = new Map(results.map((r) => [r.key, r.value]));
	if (!set.get(CURRENCY_SETTING)) return "no reporting currency: nothing fetched";
	return refreshRates(env.DB, !set.has(FX_HISTORY));
}
