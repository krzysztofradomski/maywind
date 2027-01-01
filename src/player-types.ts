// What the Players page's routes answer (src/players.ts), shared with the admin.

import type { RawInstall } from "./export-files.ts";

/** One event; `fields` is the stored JSON text. Names, fields and details are text sent by games. */
export type PlayerEvent = {
	ts: number;
	type: string;
	name: string | null;
	status: string | null;
	value: number | null;
	item: string | null;
	currency: string | null;
	fields: string | null;
	detail: string | null;
};
export type PlayerSession = {
	session: string;
	from: number;
	to: number;
	platform: string;
	version: string;
	events: PlayerEvent[];
};
export type OnePlayer = {
	install: RawInstall;
	/** The newest first, each one's events in the order they happened. */
	sessions: PlayerSession[];
	/** Whether the game holds older events of this player than these. */
	more: boolean;
};
export type RecentPlayer = {
	install: string;
	last_ts: number;
	platform: string;
	version: string;
	country: string | null;
	sessions: number;
	errors: number;
};
