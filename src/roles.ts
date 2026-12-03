export type Role = "owner" | "admin" | "editor" | "viewer";
export type Action = "read" | "analyse" | "tune" | "manage_games" | "manage_team";
export type Principal = {
	kind: "admin_token" | "user" | "api_token" | "share";
	id: string | null;
	name: string;
	role: Role;
	games: "*" | string[];
	write: boolean;
};

export function seesGame(p: Principal, gameId: string): boolean {
	return p.role === "owner" || p.games === "*" || p.games.includes(gameId);
}

const ROLES: Record<Action, readonly Role[]> = {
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

const rank: Record<Role, number> = { owner: 4, admin: 3, editor: 2, viewer: 1 };

export function contains(caller: Principal, target: { role: Role; games: "*" | string[] }): boolean {
	return (
		caller.kind === "admin_token" ||
		caller.role === "owner" ||
		(rank[target.role] <= rank[caller.role] &&
			(caller.games === "*" || (target.games !== "*" && target.games.every((id) => caller.games.includes(id)))))
	);
}
