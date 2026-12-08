// The alert jobs (src/jobs.ts): alerts-fast every 5 minutes for the rules that watch the last hour (thresholds over
// 1h, quiet games, refused batches), alerts-daily from 01:00 UTC for the rest. Neither walks the games: each takes the
// alerts due for it across every game, the longest unchecked first, and checks as many as fit its budget. An alert
// left over is due on the next run, ahead of those checked since, so none waits behind the others for long.
// Also notifyExperimentAlerts, the experiment review's notice, which goes to the channels of a game's experiment alerts.

import { checkAlertRule, evaluate, evaluationQueries, transition } from "../alerts.ts";
import { type AlertRule, MAX_ALERT_CHANNELS } from "../catalogue.ts";
import { type Channel, channelRows, channelRowsSql, deliverAll, type MailEnv } from "../notify.ts";
import type { SegmentDef } from "../segments.ts";

type Due = {
	project_id: string;
	id: string;
	name: string;
	rule: string;
	state: string;
	since: number | null;
	last_notified: number | null;
	muted_until: number | null;
	memo: string | null;
	origin: string;
	game_name: string;
	segment_name: string | null;
	segment_def: string | null;
	/** The alert's channels that still exist, as a JSON array, in the alert's order. */
	channel_rows: string;
};

// An alert's channels, as rows: a deleted one is left out. A function, as notify.ts and this module import each other
// (through jobs.ts): nothing of it is used while the modules load.
const channelRowsOf = () => channelRowsSql("a");

const channelsOf = (rows: string) => channelRows(rows, MAX_ALERT_CHANNELS);

/** Checks the `cadence` alerts not checked since `since`, the longest unchecked first, within `budget` D1 queries (a
 *  batch is one) and `fetches` deliveries. Each alert reserves its worst case before it is checked: its evaluation
 *  (evaluationQueries), the write of its state, the batch that records the deliveries, the From address when one of
 *  its channels is email, and a fetch per channel. The first that doesn't fit ends the run, with `more`. */
export async function runAlerts(
	env: MailEnv,
	now: number,
	cadence: "fast" | "daily",
	since: number,
	budget: number,
	fetches: number,
): Promise<{ outcome: string; more: boolean }> {
	// Across games, by alerts_due (cadence, last_checked, created_at, id): the one index on a game's table that doesn't
	// lead with project_id, so this read walks the alerts due in order and stops at the limit, never the whole table.
	// (NULL sorts first, so the never-checked come first.)
	const { results } = await env.DB.prepare(
		`SELECT a.project_id, a.id, a.name, a.rule, a.state, a.since, a.last_notified, a.muted_until, a.memo, a.origin,
			p.name AS game_name, s.name AS segment_name, s.def AS segment_def, ${channelRowsOf()}
		FROM alerts AS a JOIN projects AS p ON p.id = a.project_id
		LEFT JOIN segments AS s ON s.project_id = a.project_id AND s.id = json_extract(a.rule, '$.segment')
		WHERE a.cadence = ?1 AND (a.last_checked IS NULL OR a.last_checked < ?2)
		ORDER BY a.last_checked, a.created_at, a.id LIMIT ?3`,
	)
		.bind(cadence, since, budget)
		.all<Due>();
	let left = budget - 1;
	let fetchesLeft = fetches;
	let checked = 0;
	let notified = 0;
	let more = false;
	for (const row of results) {
		let rule: AlertRule | null = null;
		try {
			rule = checkAlertRule(JSON.parse(row.rule));
		} catch {
			// A rule the catalogue no longer allows: recorded as such below.
		}
		const channels = channelsOf(row.channel_rows);
		const queries = (rule ? evaluationQueries(rule) : 0) + 2 + (channels.some((c) => c.kind === "email") ? 1 : 0);
		if (queries > left || channels.length > fetchesLeft) {
			more = true;
			break;
		}
		left -= queries;
		fetchesLeft -= channels.length;
		checked++;
		if (await checkOne(env, row, rule, channels, now, cadence === "daily" ? since : null)) notified++;
	}
	return { outcome: `${checked} checked, ${notified} notified${more ? ", more due" : ""}`, more };
}

// Checks one alert, writes what it saw and tells its channels when that is news. True when it told them. dailyPeriod:
// when the daily alerts' current period started, or null for a fast alert (see transition).
// The new state (and last_notified) is written before anything is sent, then the deliveries go out, then their
// outcomes are recorded: whatever fails after the write, the next check finds the news told and never sends it twice.
async function checkOne(
	env: MailEnv,
	row: Due,
	rule: AlertRule | null,
	channels: Channel[],
	now: number,
	dailyPeriod: number | null,
): Promise<boolean> {
	const db = env.DB;
	const record = (sql: string, ...values: unknown[]) =>
		db
			.prepare(`UPDATE alerts SET ${sql}, last_checked = ? WHERE project_id = ? AND id = ?`)
			.bind(...values, now, row.project_id, row.id);
	if (!rule) {
		await record(
			"last_sentence = ?",
			"This alert's rule can't be checked any more. Edit the alert to choose again.",
		).run();
		return false;
	}
	let seen: Awaited<ReturnType<typeof evaluate>>;
	try {
		seen = await evaluate(env, row.project_id, rule, now, {
			segment: row.segment_def
				? { def: JSON.parse(row.segment_def) as SegmentDef, name: row.segment_name ?? "" }
				: null,
			memo: row.memo,
			origin: row.origin,
		});
	} catch (error) {
		console.error(
			JSON.stringify({ message: "alert check failed", game: row.project_id, alert: row.id, error: String(error) }),
		);
		await record("last_sentence = ?", "The last check failed. The Worker log has the details.").run();
		return false;
	}
	const step = transition(row, seen.firing, now, dailyPeriod);
	const muted = row.muted_until !== null && row.muted_until > now;
	const tell = step !== "none" && !muted;
	// A first firing hidden by a mute leaves last_notified empty, so the first check after the mute is a reminder.
	const lastNotified = tell ? now : step === "notify_fire" ? null : row.last_notified;
	await record(
		"state = ?, since = ?, last_notified = ?, last_value = ?, last_sentence = ?, memo = ?",
		seen.firing ? "firing" : "ok",
		seen.firing ? (row.state === "firing" ? row.since : now) : null,
		lastNotified,
		seen.value,
		seen.sentence,
		seen.memo ?? row.memo,
	).run();
	if (!tell || !channels.length) return tell;
	const [label, event] =
		step === "notify_fire"
			? ["Firing", "alert.firing"]
			: step === "notify_reminder"
				? ["Still firing", "alert.reminder"]
				: ["Back to normal", "alert.resolved"];
	const title = `${row.name} (${row.game_name})`;
	await deliverAll(env, db, channels, {
		subject: step === "notify_fire" ? title : `${label}: ${title}`,
		text: `${seen.sentence}\n${label}: alert “${row.name}” in ${row.game_name}.`,
		url: seen.url,
		event,
		game: row.project_id,
		data: { alert: row.id, kind: rule.kind, value: seen.value },
	});
	return true;
}

/** The experiment review's notice (src/jobs/experiments.ts): sent to the channels of the game's experiment alerts
 *  that aren't muted, each channel once and at most MAX_ALERT_CHANNELS. With none, the audit entry the review writes
 *  is the notice. One D1 query, and deliverAll's two at most; a fetch per channel. */
export async function notifyExperimentAlerts(env: MailEnv, projectId: string, text: string): Promise<void> {
	const { results } = await env.DB.prepare(
		`SELECT a.origin, p.name AS game_name, ${channelRowsOf()}
		FROM alerts AS a JOIN projects AS p ON p.id = a.project_id
		WHERE a.project_id = ? AND json_extract(a.rule, '$.kind') = 'experiment' AND (a.muted_until IS NULL OR a.muted_until <= ?)
		ORDER BY a.created_at, a.id`,
	)
		.bind(projectId, Date.now())
		.all<{ origin: string; game_name: string; channel_rows: string }>();
	const [first] = results;
	if (!first) return;
	const channels = new Map<string, Channel>();
	for (const r of results) for (const ch of channelsOf(r.channel_rows)) channels.set(ch.id, ch);
	await deliverAll(env, env.DB, [...channels.values()].slice(0, MAX_ALERT_CHANNELS), {
		subject: `An experiment needs you (${first.game_name})`,
		text,
		url: `${first.origin}/#/g/${projectId}/tests`,
		event: "experiment.needs_attention",
		game: projectId,
	});
}
