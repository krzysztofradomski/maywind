// Deployment-wide history deliberately survives erasing a game. Phase 5 prunes it after 400 days.
import type { Principal } from "./auth.ts";
import { HttpError } from "./http.ts";

function clean(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(clean);
	if (value !== null && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value)
				// A channel's target (a Slack, Discord or webhook address) is a credential, like its secret.
				.filter(
					([key]) =>
						!key.endsWith("password") &&
						key !== "token" &&
						key !== "secret" &&
						key !== "target" &&
						!key.endsWith("_token") &&
						!key.endsWith("_hash"),
				)
				.map(([key, value]) => [key, clean(value)]),
		);
	return value;
}

/** "system" is the deployment acting on its own (a scheduled job), with no person or token behind it. */
export async function audit(
	db: D1Database,
	p: Principal | "system",
	action: string,
	game: string | null,
	target: string | null,
	detail?: Record<string, unknown>,
): Promise<void> {
	// ponytail: the audit write isn't in the same transaction as the change; a failed insert leaves a gap.
	try {
		let encoded: string | null = null;
		if (detail !== undefined) {
			let safe = clean(detail) as Record<string, unknown>;
			// Published versions are metadata and must survive even the minimal truncation fallback.
			const version =
				(action === "config.publish" || action === "mcp.update_game_config") && typeof safe.version === "number"
					? safe.version
					: undefined;
			if (version !== undefined) delete safe.version;
			const bytes = (value: Record<string, unknown>) => new TextEncoder().encode(JSON.stringify(value)).length;
			if (bytes(safe) > 2048) {
				const kept: [string, unknown][] = [];
				for (const [key, value] of Object.entries(safe)) {
					if (JSON.stringify(value).length > 200) continue;
					if (bytes(Object.fromEntries([...kept, [key, value]])) > 2048) break;
					kept.push([key, value]);
				}
				safe = { ...Object.fromEntries(kept), truncated: true };
				if (bytes(safe) > 2048) safe = { truncated: true };
			}
			encoded = JSON.stringify(version === undefined ? safe : { ...safe, version });
		}
		await db
			.prepare("INSERT INTO audit (ts, actor, actor_kind, game, action, target, detail) VALUES (?, ?, ?, ?, ?, ?, ?)")
			.bind(
				Date.now(),
				p === "system" ? "system" : p.kind === "admin_token" ? "admin_token" : p.id,
				p === "system" ? "system" : p.kind,
				game,
				action,
				target,
				encoded,
			)
			.run();
	} catch (e) {
		console.error(JSON.stringify({ message: "audit error", action, error: String(e) }));
	}
}

type Filters = { game?: string | null; actor?: string | null; before?: string | null; limit?: string | null };
type Entry = {
	id: number;
	ts: number;
	actor: string;
	actor_kind: string;
	game: string | null;
	action: string;
	target: string | null;
	detail: string | null;
};
export async function listAudit(db: D1Database, p: Principal, filters: Filters) {
	const limit = filters.limit ? Number(filters.limit) : 50;
	const before = filters.before ? Number(filters.before) : null;
	if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new HttpError(400, "limit must be 1 to 200.");
	if (before !== null && (!Number.isSafeInteger(before) || before < 1))
		throw new HttpError(400, "before must be an audit entry id, a positive integer.");
	const clauses: string[] = [];
	const values: (string | number)[] = [];
	if (p.kind !== "admin_token" && p.role !== "owner" && p.games !== "*") {
		if (!p.games.length) return { entries: [], next: null };
		clauses.push(`game IN (${p.games.map(() => "?").join(", ")})`);
		values.push(...p.games);
	}
	for (const key of ["game", "actor"] as const)
		if (filters[key]) {
			clauses.push(`${key} = ?`);
			values.push(filters[key]);
		}
	if (before !== null) {
		clauses.push("id < ?");
		values.push(before);
	}
	const size = limit;
	const { results } = await db
		.prepare(`SELECT id, ts, actor, actor_kind, game, action, target, detail FROM audit
		${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`)
		.bind(...values, size + 1)
		.all<Entry>();
	return {
		entries: results.slice(0, size).map((row) => ({
			...row,
			detail: row.detail === null ? null : (JSON.parse(row.detail) as Record<string, unknown>),
		})),
		next: results.length > size ? results[size - 1].id : null,
	};
}
