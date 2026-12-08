// Daily segment membership: which saved segments each recently active install is in, so a config rule or experiment
// can be for a saved segment (a condition { segment: id }). Working a segment out on each GET /v1/c would read the
// game's events on every launch; instead this job writes the answer once a day and /v1/c reads one install's rows.
// The job runner (src/jobs.ts) runs it daily from 02:00 UTC, one game per tick.
// ponytail: a segment edited or a rule added waits for the next run, as the Config page will say.

import { liveConfig } from "../config.ts";
import { replaceMembers, today } from "../db.ts";
import { addDays } from "../metrics.ts";
import { listSaved } from "../saved.ts";
import { compileSegment, withSegmentValues } from "../segments.ts";
import { readLive, segmentsOf } from "../targeting.ts";

/** The days an install must have played in to be a member, today included: the Segments page counts the same. */
const ACTIVE_DAYS = 30;

/** Rewrites the game's segment membership: for each saved segment a live rule or running experiment names, the
 *  installs it matches that played in the last 30 days. Rows of segments no longer named, or deleted, go: a rule
 *  naming a deleted segment matches nobody. One read of the saved segments and one batch of writes, whatever the
 *  number of installs. Returns the rows written. */
export async function refreshMembers(env: Env, projectId: string): Promise<number> {
	const named = segmentsOf(readLive(await liveConfig(env.KEYS, projectId)));
	const saved = named.length ? await listSaved(env.DB, "segment", projectId) : [];
	const to = today();
	const from = addDays(to, 1 - ACTIVE_DAYS);
	const picks = saved
		.filter((s) => named.includes(s.id))
		.map((s) => {
			const { sql, values } = compileSegment(s.def);
			// The segment's own rules count back from :to (their lookback), so it is judged as of today.
			return {
				segment: s.id,
				select: `SELECT install_id FROM (${sql}) WHERE install_id IN (SELECT install_id FROM ev WHERE day >= :from AND day <= :to)`,
				values: withSegmentValues({ from, to }, values),
			};
		});
	return replaceMembers(env.DB, projectId, picks);
}
