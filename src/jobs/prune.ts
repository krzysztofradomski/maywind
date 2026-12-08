// The housekeeping job (src/jobs.ts), daily at 03:00 UTC: deletes the rows of the deployment's tables that nothing
// reads any more, so they don't grow for ever. It works across games (deployment housekeeping), straight on the
// database rather than through projectQuery, and every delete is bounded by the row's age.
//
// The status page's days (status_days) go past 91 days, one more than the page shows, by the key's range on day.
// Revoked API tokens stay (a revoked token is refused whether its row is there or not, but the token list shows it);
// expired ones go, which refuses them the same way. Unexpired unused invites stay.
//
// Each delete takes 5000 rows at most, by rowid (or by primary key for ingest_health, which has none), as D1 may not
// support DELETE ... LIMIT. A table whose chunk came back full is visited again, within BUDGET queries and TIME_MS;
// when one is still left, the job says `more` and stays due for the next tick.

const DAY = 24 * 60 * 60_000;
const CHUNK = 5000;
/** D1 queries one run spends: the six tables once, then seven more chunks for whichever are still full. */
export const BUDGET = 13;
const TIME_MS = 10_000;

type Target = {
	table: string;
	/** What identifies a row for the chunk's subselect. */
	key: string;
	/** Which rows are old, and the values the condition binds. */
	old: (now: number) => { where: string; values: (number | string)[] };
};

const TARGETS: Target[] = [
	// audit_by_ts serves the age condition.
	{ table: "audit", key: "rowid", old: (now) => ({ where: "ts < ?", values: [now - 400 * DAY] }) },
	// The primary key (project_id, day, reason) doesn't lead with the day, so this reads the whole table; it holds one
	// row per game, day and refusal reason, which stays small, so no index was added.
	{
		table: "ingest_health",
		key: "project_id, day, reason",
		old: (now) => ({ where: "day < ?", values: [new Date(now - 90 * DAY).toISOString().slice(0, 10)] }),
	},
	{
		table: "shares",
		key: "rowid",
		old: (now) => ({ where: "expires_at < ?1 OR revoked_at < ?1", values: [now - 30 * DAY] }),
	},
	{
		table: "invites",
		key: "rowid",
		old: (now) => ({ where: "used_at IS NOT NULL OR expires_at < ?", values: [now] }),
	},
	{ table: "api_tokens", key: "rowid", old: (now) => ({ where: "expires_at < ?", values: [now] }) },
	{
		table: "status_days",
		key: "day, component",
		old: (now) => ({ where: "day < ?", values: [new Date(now - 91 * DAY).toISOString().slice(0, 10)] }),
	},
];

export async function runPrune(env: Env, now: number): Promise<{ outcome: string; more: boolean }> {
	const started = Date.now();
	const deleted = new Map<string, number>();
	let queries = 0;
	let pending = TARGETS;
	while (pending.length > 0 && queries < BUDGET && Date.now() - started < TIME_MS) {
		const full: Target[] = [];
		for (const t of pending) {
			if (queries >= BUDGET || Date.now() - started >= TIME_MS) {
				full.push(t);
				continue;
			}
			const { where, values } = t.old(now);
			const { meta } = await env.DB.prepare(
				`DELETE FROM ${t.table} WHERE (${t.key}) IN (SELECT ${t.key} FROM ${t.table} WHERE ${where} LIMIT ${CHUNK})`,
			)
				.bind(...values)
				.run();
			queries++;
			deleted.set(t.table, (deleted.get(t.table) ?? 0) + meta.changes);
			if (meta.changes >= CHUNK) full.push(t);
		}
		pending = full;
	}
	const total = [...deleted.values()].reduce((a, b) => a + b, 0);
	const parts = [...deleted].filter(([, n]) => n > 0).map(([table, n]) => `${table} ${n}`);
	return { outcome: `${total} rows deleted${parts.length ? ` (${parts.join(", ")})` : ""}`, more: pending.length > 0 };
}
