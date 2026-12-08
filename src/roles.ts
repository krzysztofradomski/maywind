export type Role = "owner" | "admin" | "editor" | "viewer";
export type Action = "read" | "analyse" | "tune" | "manage_games" | "manage_team";
export type Principal = {
	kind: "admin_token" | "user" | "api_token" | "share";
	id: string | null;
	name: string;
	role: Role;
	games: "*" | string[];
	write: boolean;
	/** An API token's that a member made: the member's id. What the token spends counts against them. */
	owner_id?: string;
	/** A share link's: the metric ids its dashboard shows. */
	metrics?: string[];
	/** A share link's: the dashboard it shows, and what each of its charts asks the metric route (see shareMayUse). */
	dashboard?: string;
	asks?: ShareAsk[];
};

/** What one chart of a shared dashboard sends to the metric route besides the period and the filter bar: each
 *  parameter as the request carries it, or null when it is not sent. A comparison of segments is one per segment. */
export type ShareAsk = Record<(typeof SHARE_ASKS)[number], string | null> & { metric: string };
export const SHARE_ASKS = ["metric", "dim", "field", "segment", "funnel", "start", "back", "grain", "event"] as const;

export function seesGame(p: Principal, gameId: string): boolean {
	return p.role === "owner" || p.games === "*" || p.games.includes(gameId);
}

export const ROLES: Record<Action, readonly Role[]> = {
	read: ["owner", "admin", "editor", "viewer"],
	analyse: ["owner", "admin", "editor"],
	tune: ["owner", "admin", "editor"],
	manage_games: ["owner", "admin"],
	manage_team: ["owner", "admin"],
};

export function can(p: Principal, action: Action, gameId?: string): boolean {
	return (
		(action === "read" || p.write) && ROLES[action].includes(p.role) && (gameId === undefined || seesGame(p, gameId))
	);
}

export function canAddGames(p: Principal): boolean {
	return can(p, "manage_games") && (p.role === "owner" || p.games === "*");
}

// Dashboard templates belong to every game, so changing one needs "analyse" on every game: an owner, or an admin
// with access to all of them. Editors use them, they don't change them.
export function canEditTemplates(p: Principal): boolean {
	return p.kind !== "share" && can(p, "analyse") && (p.role === "owner" || (p.role === "admin" && p.games === "*"));
}

// What belongs to the whole deployment rather than to games needs manage_team on every game: an owner, or an admin with
// access to all of them. Background jobs work across every game and their errors may name one; Settings (the From
// address) and channels carry every game's alerts and reports.
export function canManageDeployment(p: Principal): boolean {
	return can(p, "manage_team") && (p.role === "owner" || p.games === "*");
}

const rank: Record<Role, number> = { owner: 4, admin: 3, editor: 2, viewer: 1 };

export function contains(caller: Principal, target: { role: Role; games: "*" | string[] }): boolean {
	return (
		caller.kind === "admin_token" ||
		caller.role === "owner" ||
		(rank[target.role] <= rank[caller.role] &&
			(caller.games === "*" || (target.games !== "*" && target.games.every((id) => caller.games.includes(id)))))
	);
}
