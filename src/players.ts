// One player's events, session by session, and the players seen last to pick one from: what the admin's Players page
// shows when someone asks what a player did before an error or a question. Read-only, for members who analyse (the raw
// events give them the same rows). The id is the install's random one; nothing here says who it is.

import { projectQuery } from "./db.ts";
import type { OnePlayer, PlayerEvent, PlayerSession, RecentPlayer } from "./player-types.ts";

/** The most events one player's page shows: the latest ones. */
export const MAX_PLAYER_EVENTS = 1000;
/** The players seen last are those in this many of the game's latest events. */
const SAMPLE = 2000;
const MAX_RECENT = 50;

/** One player's latest events by session, or null when the game doesn't know the install. */
export async function onePlayer(db: D1Database, projectId: string, install: string): Promise<OnePlayer | null> {
	const [known] = await projectQuery<OnePlayer["install"]>(
		db,
		projectId,
		"SELECT install_id AS install, first_day, platform, runtime, version, country, source FROM inst WHERE install_id = :install",
		{ install },
	);
	if (!known) return null;
	// By day and then arrival, as events_by_install keeps them: nothing to sort, so only the rows shown are read.
	const rows = await projectQuery<PlayerEvent & { session: string; platform: string; version: string }>(
		db,
		projectId,
		`SELECT session_id AS session, platform, version, ts, type, name, status, value, item, currency, fields, detail
			FROM ev WHERE install_id = :install ORDER BY day DESC, rid DESC LIMIT :limit`,
		{ install, limit: MAX_PLAYER_EVENTS + 1 },
	);
	const sessions = new Map<string, PlayerSession>();
	for (const { session, platform, version, ...e } of rows.slice(0, MAX_PLAYER_EVENTS).reverse()) {
		const s = sessions.get(session) ?? { session, from: e.ts, to: e.ts, platform, version, events: [] };
		s.events.push(e);
		s.from = Math.min(s.from, e.ts);
		s.to = Math.max(s.to, e.ts);
		sessions.set(session, s);
	}
	// An offline device sends late: a session's events are put back in the order they happened (the sort is stable, so
	// those of one millisecond keep the order they arrived in).
	for (const s of sessions.values()) s.events.sort((a, b) => a.ts - b.ts);
	return {
		install: known,
		sessions: [...sessions.values()].sort((a, b) => b.from - a.from),
		more: rows.length > MAX_PLAYER_EVENTS,
	};
}

/** The players in the game's latest events, the last seen first. Sessions and errors count within those events. */
export const recentPlayers = (db: D1Database, projectId: string, now = Date.now()): Promise<RecentPlayer[]> =>
	projectQuery<RecentPlayer>(
		db,
		projectId,
		// With MAX(ts) SQLite takes the other columns from the row that has it: the latest platform and version.
		`SELECT install_id AS install, MAX(ts) AS last_ts, platform, version, country,
				COUNT(DISTINCT session_id) AS sessions, SUM(type = 'error') AS errors
			FROM (SELECT install_id, session_id, ts, platform, version, country, type FROM ev
				WHERE ts <= :now ORDER BY ts DESC LIMIT :sample)
			GROUP BY install_id ORDER BY last_ts DESC LIMIT :limit`,
		{ now, sample: SAMPLE, limit: MAX_RECENT },
	);
