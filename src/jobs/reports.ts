// The reports job (src/jobs.ts), every 5 minutes: sends the reports whose schedule slot has started since they were
// last sent, the longest unsent first, as many as its budget and fetches cover. It reads every report at once (20 at
// most, across games); each row's project_id pins the game it renders. A report left over is due on the next run.

import type { MailEnv } from "../notify.ts";
import {
	allReports,
	channelsOf,
	isDue,
	makerOf,
	REPORT_QUERIES,
	recordRefusal,
	refusal,
	scheduleOf,
	sendReport,
} from "../reports.ts";

/** Sends the reports due as of `now` within `budget` D1 queries (a batch is one) and `fetches` deliveries. Each report
 *  reserves its worst case before it is sent: its rendering (REPORT_QUERIES), the batch that records it with its
 *  deliveries, the From address when one of its channels is email, and a fetch per channel. One that can't be sent
 *  (its maker lost access, or it has no channel left) reserves the one write that records why. The first that
 *  doesn't fit ends the run, with `more`. */
export async function runReports(
	env: MailEnv,
	now: number,
	budget: number,
	fetches: number,
): Promise<{ outcome: string; more: boolean }> {
	const rows = await allReports(env.DB);
	let left = budget - 1;
	let fetchesLeft = fetches;
	let sent = 0;
	let unsent = 0;
	let failed = 0;
	let more = false;
	for (const row of rows) {
		if (!isDue(scheduleOf(row), row.last_sent, row.created_at, now)) continue;
		const maker = makerOf(env, row);
		const channels = channelsOf(row);
		const why =
			refusal(row, maker) ??
			(channels.length ? null : "Not sent: none of its channels is left. Edit the report to choose one.");
		const queries = why ? 1 : REPORT_QUERIES + 1 + (channels.some((c) => c.kind === "email") ? 1 : 0);
		const posts = why ? 0 : channels.length;
		if (queries > left || posts > fetchesLeft) {
			more = true;
			break;
		}
		left -= queries;
		fetchesLeft -= posts;
		if (why || !maker) {
			await recordRefusal(env.DB, row.id, now, why ?? "Not sent.");
			unsent++;
			continue;
		}
		try {
			await sendReport(env, row, maker, now);
			sent++;
		} catch (error) {
			// Recorded for its slot, so a report that can't be made isn't tried again every 5 minutes.
			console.error(JSON.stringify({ message: "report failed", report: row.id, error: String(error) }));
			await recordRefusal(env.DB, row.id, now, "Not sent: making the report failed. The Worker log has the details.");
			failed++;
		}
	}
	const parts = [`${sent} sent`, ...(unsent ? [`${unsent} not sent`] : []), ...(failed ? [`${failed} failed`] : [])];
	return { outcome: `${parts.join(", ")}${more ? ", more due" : ""}`, more };
}
