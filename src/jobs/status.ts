// The status job (src/jobs.ts), every 5 minutes: probes each component (src/status.ts), records one row per component
// for the slot the tick falls in, and drops rows older than 90 days. 3 D1 queries: the probes' SELECT 1 and job_runs
// write, then one batch.

import { checkComponents, HISTORY_DAYS, slotOf } from "../status.ts";

const DAY = 24 * 60 * 60_000;

export async function runStatus(env: Env, now: number): Promise<string> {
	const checks = await checkComponents(env);
	const slot = slotOf(now);
	// One more day than the page shows, so the oldest day it draws is whole.
	const oldest = now - (HISTORY_DAYS + 1) * DAY;
	await env.DB.batch([
		...checks.map((c) =>
			env.DB.prepare("INSERT OR REPLACE INTO status_checks (ts, component, ok, ms) VALUES (?, ?, ?, ?)").bind(
				slot,
				c.component,
				c.ok ? 1 : 0,
				c.ms,
			),
		),
		env.DB.prepare("DELETE FROM status_checks WHERE ts < ?").bind(oldest),
	]);
	const down = checks.filter((c) => !c.ok).map((c) => c.component);
	return `${checks.length} components${down.length ? `, down: ${down.join(", ")}` : ""}`;
}
