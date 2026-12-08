// The status job (src/jobs.ts), every 5 minutes: probes each component (src/status.ts) and adds each check to its
// component's row for the day. 3 D1 queries: the probes' SELECT 1 and job_runs write, then one batch of upserts. Old
// days are dropped by the daily housekeeping (src/jobs/prune.ts), not here.

import { beat, checkComponents } from "../status.ts";

export async function runStatus(env: Env, now: number): Promise<string> {
	const checks = await checkComponents(env);
	await env.DB.batch(beat(env.DB, checks, now));
	const down = checks.filter((c) => !c.ok).map((c) => c.component);
	return `${checks.length} components${down.length ? `, down: ${down.join(", ")}` : ""}`;
}
