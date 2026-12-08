// Saved definitions a game keeps for analysis: segments and funnels. Like dashboards they are admin tables,
// always read and written with the game's project_id, so a definition of game A is never found from game B.
// What is stored is the checked copy of a definition (checkSegment, checkFunnel), so reading one back needs no second
// check.

import { NAME } from "../sdk/wire.ts";
import { forgetMembers } from "./db.ts";
import { checkFunnel, checkSegment, type FunnelDef, type SegmentDef } from "./segments.ts";
import { asText } from "./validate.ts";

export type SavedKind = "segment" | "funnel";
type Def = { segment: SegmentDef; funnel: FunnelDef };
export type Saved<K extends SavedKind = SavedKind> = { id: string; name: string; def: Def[K]; updated_at: number };

// The table each kind lives in. Only these strings are written into the SQL.
const TABLE: Record<SavedKind, string> = { segment: "segments", funnel: "funnels" };
const CHECK: { [K in SavedKind]: (def: unknown) => Def[K] } = { segment: checkSegment, funnel: checkFunnel };
const MAX_NAME = 80;

export class SavedError extends Error {}

type Row = { id: string; name: string; def: string; updated_at: number };
const read = <K extends SavedKind>(r: Row): Saved<K> => ({ ...r, def: JSON.parse(r.def) as Def[K] });

export async function listSaved<K extends SavedKind>(db: D1Database, kind: K, projectId: string) {
	const { results } = await db
		.prepare(`SELECT id, name, def, updated_at FROM ${TABLE[kind]} WHERE project_id = ? ORDER BY name, id`)
		.bind(projectId)
		.all<Row>();
	return results.map((r) => read<K>(r));
}

export async function getSaved<K extends SavedKind>(db: D1Database, kind: K, projectId: string, id: string) {
	const row = await db
		.prepare(`SELECT id, name, def, updated_at FROM ${TABLE[kind]} WHERE project_id = ? AND id = ?`)
		.bind(projectId, id)
		.first<Row>();
	return row ? read<K>(row) : null;
}

/** Creates or replaces one definition. Throws SavedError for a bad id or name, and the kind's own error (a
 *  SegmentError or FunnelError) for a definition it can't use, saying how to fix it. */
export async function putSaved<K extends SavedKind>(
	db: D1Database,
	kind: K,
	projectId: string,
	id: string,
	name: unknown,
	def: unknown,
): Promise<Saved<K>> {
	if (!NAME.test(id)) throw new SavedError(`A ${kind} id uses letters, digits and _ . : / - (up to 64 characters).`);
	const title = asText(name).trim();
	if (!title || title.length > MAX_NAME)
		throw new SavedError(`Give the ${kind} a name (up to ${MAX_NAME} characters).`);
	const checked = CHECK[kind](def);
	const saved = { id, name: title, def: checked, updated_at: Date.now() };
	await db
		.prepare(
			`INSERT INTO ${TABLE[kind]} (project_id, id, name, def, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (project_id, id) DO UPDATE SET name = ?3, def = ?4, updated_at = ?5`,
		)
		.bind(projectId, id, title, JSON.stringify(checked), saved.updated_at)
		.run();
	return saved;
}

/** Deletes one definition. A segment's daily membership goes with it, in the same transaction, so a config rule or
 *  experiment that still names it matches nobody from now on, not from the next refresh. */
export async function deleteSaved(db: D1Database, kind: SavedKind, projectId: string, id: string) {
	const del = db.prepare(`DELETE FROM ${TABLE[kind]} WHERE project_id = ? AND id = ?`).bind(projectId, id);
	await db.batch(kind === "segment" ? [del, forgetMembers(db, projectId, id)] : [del]);
}
