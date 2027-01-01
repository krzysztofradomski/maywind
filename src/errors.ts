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
import {
	addDays,
	type Ctx,
	type ErrorPick,
	errorGroup,
	errorGroups,
	errorSeenSince,
	errorVersionsSeen,
	MAX_ERROR_GROUPS,
	today,
} from "./metrics.ts";

export { type ErrorStatus, STATUSES, type StatusFields, type StatusGroup };

const MAX_NOTE = 500;
// Longer than any note is worth reading: refused before it is cleaned.
const MAX_NOTE_RAW = 10000;
// How far back a resolve looks for the versions the group was seen in, and where a status change looks for the group.
const LOOKBACK_DAYS = 90;
// The most groups with a status a list brings in beside the busiest (the newest resolved first).
const MAX_WITH_STATUS = 500;
const FINGERPRINT = /^[0-9a-f]{16}$/;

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

// Group ids come from game text (a legacy id) or a fingerprint: Maps, never a plain object.
async function stored(db: D1Database, game: string, id?: string): Promise<Map<string, Stored & { fp: string }>> {
	const { results } = await db
		.prepare(
			`SELECT fp, status, resolved_at, resolved_versions, note FROM error_groups WHERE project_id = ?1${id ? " AND fp = ?2" : ""}`,
		)
		.bind(...(id ? [game, id] : [game]))
		.all<Stored & { fp: string }>();
	return new Map(results.map((r) => [r.fp, r]));
}

// The groups that came back: resolved, and since then an event from a version the group had not been seen in when it
// was resolved. Worked out from the group's own events in the period, whatever platform, version or text the page is
// filtered by, so a filter can't hide one. (A legacy "n_" group has no fingerprint to look up: it is judged by the
// versions of the listed group.)
async function regressions(c: Ctx, saved: Map<string, Stored>, groups: ErrorGroup[]): Promise<Set<string>> {
	const out = new Set<string>();
	const resolved = groups.filter((g) => {
		const s = saved.get(g.id);
		return s?.status === "resolved" && s.resolved_at !== null;
	});
	if (!resolved.length) return out;
	const known = new Map(resolved.map((g) => [g.id, versionsOf(saved.get(g.id)?.resolved_versions ?? null)]));
	const at = (id: string) => saved.get(id)?.resolved_at ?? 0;
	const fps = resolved.filter((g) => FINGERPRINT.test(g.id)).map((g) => g.id);
	const since = Math.min(...resolved.map((g) => at(g.id)));
	for (const r of await errorSeenSince(c, fps, since))
		if (r.last_ts > at(r.fp) && !known.get(r.fp)?.has(r.version)) out.add(r.fp);
	for (const g of resolved)
		if (!FINGERPRINT.test(g.id) && g.versions.some((v) => v.last_ts > at(g.id) && !known.get(g.id)?.has(v.version)))
			out.add(g.id);
	return out;
}

function join(g: ErrorGroup, s: Stored | undefined, back: Set<string>): StatusGroup {
	return {
		...g,
		status: s?.status ?? "open",
		regressed: back.has(g.id),
		resolved_at: s?.resolved_at ?? null,
		note: s?.note ?? null,
	};
}

// Which groups a list must hold, beside or instead of the busiest: the ones with a status the list is about. A group
// with no events in the period is not listed, whatever it holds.
function pickFor(saved: Map<string, Stored>, status: ErrorStatus | null, regressedOnly: boolean): ErrorPick {
	const withStatus = (s: ErrorStatus) =>
		[...saved]
			.filter(([id, v]) => v.status === s && FINGERPRINT.test(id))
			.sort((a, b) => (b[1].resolved_at ?? 0) - (a[1].resolved_at ?? 0))
			.slice(0, MAX_WITH_STATUS)
			.map(([id]) => id);
	if (regressedOnly) return { include: withStatus("resolved"), exclude: [], top: 0 };
	if (status === "resolved" || status === "ignored") return { include: withStatus(status), exclude: [], top: 0 };
	if (status === "open")
		return { include: [], exclude: [...withStatus("resolved"), ...withStatus("ignored")], top: MAX_ERROR_GROUPS };
	// everything: a resolved group is brought in, so one that came back is listed first however quiet it is
	return { include: withStatus("resolved"), exclude: [], top: MAX_ERROR_GROUPS };
}

/** The period's groups with their status, regressed ones first, then the most frequent. */
export async function listErrors(
	c: Ctx,
	{ status = null, regressed: only = false }: { status?: ErrorStatus | null; regressed?: boolean } = {},
): Promise<StatusGroup[]> {
	const saved = await stored(c.db, c.id);
	const groups = await errorGroups(c, pickFor(saved, status, only));
	const back = await regressions(c, saved, groups);
	const all = groups.map((g) => join(g, saved.get(g.id), back));
	const shown = all.filter((g) => (!status || g.status === status) && (!only || g.regressed));
	// Array.sort is stable: the frequency order stays within each half.
	return shown.sort((a, b) => Number(b.regressed) - Number(a.regressed));
}

/** One group with its status and last stacks, or null (not an id, or no events in the period). `installs` leaves each
 *  stack's install id in, for a reader who may see one player's events. */
export async function errorDetail(
	c: Ctx,
	id: string,
	installs = false,
): Promise<(ErrorGroupDetail & StatusFields) | null> {
	const group = await errorGroup(c, id);
	if (!group) return null;
	if (!installs) group.stacks = group.stacks.map(({ install: _, ...stack }) => stack);
	const saved = await stored(c.db, c.id, id);
	return { ...group, ...join(group, saved.get(id), await regressions(c, saved, [group])) };
}

type Change = { status: ErrorStatus; note: string | null | undefined; again: boolean };

/**
 * What a PATCH body means: the new status ("reopen" is "open"), the note (undefined keeps it, "" clears it) and
 * `again`, which only goes with resolved: record the group's versions afresh (after a regression).
 */
export function readChange(body: Record<string, unknown>): Change {
	const raw = body.status === "reopen" ? "open" : body.status;
	if (!isStatus(raw)) throw new HttpError(400, `status must be one of ${STATUSES.join(", ")}, or reopen.`);
	if (body.again !== undefined && typeof body.again !== "boolean")
		throw new HttpError(400, "again must be true or false.");
	if (body.again === true && raw !== "resolved")
		throw new HttpError(400, "again goes with status resolved: it records the versions seen so far afresh.");
	let note: string | null | undefined;
	if (body.note !== undefined && body.note !== null) {
		if (typeof body.note !== "string") throw new HttpError(400, "note must be text.");
		if (body.note.length > MAX_NOTE_RAW) throw new HttpError(400, `note is too long: ${MAX_NOTE} characters at most.`);
		// Control characters other than a line break go; the page shows the note as text, never as markup.
		const plain = Array.from(body.note)
			.filter((ch) => ch === "\n" || (ch >= " " && ch !== "\u007f"))
			.join("")
			.trim();
		// By characters, not UTF-16 units: a cut never leaves half of one.
		note = Array.from(plain).slice(0, MAX_NOTE).join("").trim() || null;
	} else if (body.note === null) note = null;
	return { status: raw, note, again: body.again === true };
}

/**
 * Sets a group's status. Resolving records when and every version the group had been seen in (in the last 90 days),
 * which is what a later event from another version is measured against. Setting the status it already has changes
 * only the note; resolving again to take new versions in (after a regression) is asked for with `again`.
 */
export async function changeStatus(c: Ctx, id: string, { status, note, again }: Change): Promise<StatusGroup> {
	const to = today();
	const year = { ...c, f: { from: addDays(to, -(LOOKBACK_DAYS - 1)), to }, event: null, segment: null };
	const group = await errorGroup(year, id);
	if (!group) throw new HttpError(404, `No such error group in the last ${LOOKBACK_DAYS} days.`);
	const before = (await stored(c.db, c.id, id)).get(id);
	const same = (before?.status ?? "open") === status && !(again && status === "resolved");
	const kept = note === undefined ? (before?.note ?? null) : note;
	if (same && before) {
		await c.db
			.prepare("UPDATE error_groups SET note = ?3 WHERE project_id = ?1 AND fp = ?2")
			.bind(c.id, id, kept)
			.run();
	} else {
		const resolved = status === "resolved";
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
				resolved ? JSON.stringify((await errorVersionsSeen(year, id)) ?? []) : null,
				kept,
			)
			.run();
	}
	const saved = await stored(c.db, c.id, id);
	return join(group, saved.get(id), await regressions(year, saved, [group]));
}
