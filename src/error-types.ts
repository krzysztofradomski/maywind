// What the error routes answer with. Only types, so the admin app can name them without pulling in the Worker's modules.

export const STATUSES = ["open", "resolved", "ignored"] as const;
export type ErrorStatus = (typeof STATUSES)[number];

export type ErrorVersion = { version: string; events: number; first_ts: number; last_ts: number };
export type ErrorGroup = {
	id: string;
	/** The newest message of the group: messages differ in their numbers and quoted text, the fingerprint doesn't. */
	message: string;
	severity: string | null;
	events: number;
	installs: number;
	sessions: number;
	first_ts: number;
	last_ts: number;
	first_version: string | null;
	last_version: string | null;
	platforms: string[];
	/** Up to MAX_ERROR_VERSIONS versions, the one seen last first. */
	versions: ErrorVersion[];
	/** Events per day for the last 14 days of the period. */
	spark: number[];
};
export type ErrorStack = {
	/** Who hit it; left out for a reader who may not see one player's events. */
	install?: string;
	ts: number;
	version: string;
	platform: string;
	message: string;
	detail: string | null;
	fields: string | null;
};
export type ErrorGroupDetail = ErrorGroup & { stacks: ErrorStack[] };
export type StatusFields = { status: ErrorStatus; regressed: boolean; resolved_at: number | null; note: string | null };
export type StatusGroup = ErrorGroup & StatusFields;
