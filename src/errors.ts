// Error groups with a status. metrics.ts groups the events; this adds what a person decided about each group (open,
// resolved or ignored, with a note) and notices when a resolved group comes back. A status is per game: every read and
// write here carries the game's id, and the table is the one place that names error_groups.
import {
	type ErrorGroup,
	type ErrorGroupDetail,
	type ErrorStatus,
	STATUSES,
	type StatusFields,
	type StatusGroup,
} from "./error-types.ts";
import { HttpError } from "./http.ts";
import { addDays, type Ctx, errorGroup, errorGroups, today } from "./metrics.ts";

export { type ErrorStatus, STATUSES, type StatusFields, type StatusGroup };

const MAX_NOTE = 500;
// How far back a resolve looks for the versions the group was seen in, and where a status change looks for the group.
const LOOKBACK_DAYS = 90;

type Stored = {
	status: ErrorStatus;
	resolved_at: number | null;
	resolved_versions: string | null;
	note: string | null;
};

export const isStatus = (v: unknown): v is ErrorStatus => STATUSES.some((s) => s === v);

function versionsOf(raw: string | null): Set<string> {
	try {
		const list: unknown = JSON.parse(raw ?? "[]");
		return new Set(Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : []);
	} catch {
		return new Set();
	}
}

// Resolved, and since then an event from a version the group had not been seen in when it was resolved.
function regressed(s: Stored | undefined, g: ErrorGroup): boolean {
	if (s?.status !== "resolved" || s.resolved_at === null) return false;
	const known = versionsOf(s.resolved_versions);
	const at = s.resolved_at;
	return g.versions.some((v) => v.last_ts > at && !known.has(v.version));
}

function join(g: ErrorGroup, s: Stored | undefined): StatusGroup {
	return {
		...g,
		status: s?.status ?? "open",
		regressed: regressed(s, g),
		resolved_at: s?.resolved_at ?? null,
		note: s?.note ?? null,
	};
}

// Group ids come from game text (a legacy id) or a fingerprint: Maps, never a plain object.
async function stored(db: D1Database, game: string, id?: string): Promise<Map<string, Stored>> {
	const { results } = await db
		.prepare(
			`SELECT fp, status, resolved_at, resolved_versions, note FROM error_groups WHERE project_id = ?1${id ? " AND fp = ?2" : ""}`,
		)
		.bind(...(id ? [game, id] : [game]))
		.all<Stored & { fp: string }>();
	return new Map(results.map((r) => [r.fp, r]));
}

/** The period's groups with their status, regressed ones first, then the most frequent. */
export async function listErrors(
	c: Ctx,
	{ status = null, regressed: only = false }: { status?: ErrorStatus | null; regressed?: boolean } = {},
): Promise<StatusGroup[]> {
	const [groups, saved] = await Promise.all([errorGroups(c), stored(c.db, c.id)]);
	const all = groups.map((g) => join(g, saved.get(g.id)));
	const shown = all.filter((g) => (!status || g.status === status) && (!only || g.regressed));
	// Array.sort is stable: the frequency order stays within each half.
	return shown.sort((a, b) => Number(b.regressed) - Number(a.regressed));
}

/** One group with its status and last stacks, or null (not an id, or no events in the period). */
export async function errorDetail(c: Ctx, id: string): Promise<(ErrorGroupDetail & StatusFields) | null> {
	const group = await errorGroup(c, id);
	if (!group) return null;
	return { ...group, ...join(group, (await stored(c.db, c.id, id)).get(id)) };
}

/** What a PATCH body means: the new status ("reopen" is "open") and the note (undefined keeps it, "" clears it). */
export function readChange(body: Record<string, unknown>): { status: ErrorStatus; note: string | null | undefined } {
	const raw = body.status === "reopen" ? "open" : body.status;
	if (!isStatus(raw)) throw new HttpError(400, `status must be one of ${STATUSES.join(", ")}, or reopen.`);
	let note: string | null | undefined;
	if (body.note !== undefined && body.note !== null) {
		if (typeof body.note !== "string") throw new HttpError(400, "note must be text.");
		// Control characters other than a line break go; the page shows the note as text, never as markup.
		const plain = Array.from(body.note)
			.filter((ch) => ch === "\n" || (ch >= " " && ch !== "\u007f"))
			.join("");
		note = plain.trim().slice(0, MAX_NOTE).trim() || null;
	} else if (body.note === null) note = null;
	return { status: raw, note };
}

/**
 * Sets a group's status. Resolving records when and the versions the group had been seen in, which is what a later
 * event from another version is measured against; resolving again (after a regression) takes the new versions in.
 */
export async function changeStatus(
	c: Ctx,
	id: string,
	{ status, note }: { status: ErrorStatus; note: string | null | undefined },
): Promise<StatusGroup> {
	const to = today();
	const group = await errorGroup({ ...c, f: { from: addDays(to, -(LOOKBACK_DAYS - 1)), to } }, id);
	if (!group) throw new HttpError(404, `No such error group in the last ${LOOKBACK_DAYS} days.`);
	const before = (await stored(c.db, c.id, id)).get(id);
	const resolved = status === "resolved";
	const kept = note === undefined ? (before?.note ?? null) : note;
	await c.db
		.prepare(
			`INSERT INTO error_groups (project_id, fp, status, resolved_at, resolved_versions, note) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (project_id, fp) DO UPDATE SET status = ?3, resolved_at = ?4, resolved_versions = ?5, note = ?6`,
		)
		.bind(
			c.id,
			id,
			status,
			resolved ? Date.now() : null,
			resolved ? JSON.stringify(group.versions.map((v) => v.version)) : null,
			kept,
		)
		.run();
	const [saved] = [...(await stored(c.db, c.id, id)).values()];
	return join(group, saved);
}
