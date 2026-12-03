// One table names every API route and the action needed before its handler runs.
import * as api from "./api.ts";
import { audit, listAudit } from "./audit.ts";
import { type Action, authenticate, can, type Principal, seesGame } from "./auth.ts";
import { getProject, type Project } from "./db.ts";
import * as team from "./team.ts";

export type PublicCtx = {
	req: Request;
	env: Env;
	url: URL;
	params: Record<string, string>;
};
export type RouteCtx = PublicCtx & {
	p: Principal;
	game: Project | null;
};
type RouteInfo = {
	method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	path: string;
	audit?: string;
	summary: string;
	query?: Record<string, string>;
	body?: Record<string, string>;
};
export type Route = RouteInfo &
	(
		| { need: "public"; handler: (c: PublicCtx) => Promise<Response> }
		| { need: Action; handler: (c: RouteCtx) => Promise<Response> }
	);
export class HttpError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

export const ROUTES: Route[] = [
	{
		method: "GET",
		path: "/audit",
		need: "manage_team",
		summary: "Read the audit log.",
		handler: async (c) =>
			api.json(
				await listAudit(c.env.DB, c.p, {
					game: c.url.searchParams.get("game"),
					actor: c.url.searchParams.get("actor"),
					before: c.url.searchParams.get("before"),
					limit: c.url.searchParams.get("limit"),
				}),
			),
	},
	{ method: "GET", path: "/users", need: "manage_team", summary: "List team members.", handler: team.users },
	{
		method: "POST",
		path: "/users",
		need: "manage_team",
		summary: "Invite a team member.",
		audit: "member.invite",
		handler: team.createUser,
	},
	{
		method: "PATCH",
		path: "/users/:user",
		need: "manage_team",
		summary: "Change a team member.",
		audit: "member.update",
		handler: team.updateUser,
	},
	{
		method: "POST",
		path: "/users/:user/reset",
		need: "manage_team",
		summary: "Create a password reset link.",
		audit: "member.reset",
		handler: team.resetUser,
	},
	{
		method: "POST",
		path: "/invites/:token",
		need: "public",
		summary: "Set a password and sign in.",
		handler: team.acceptInvite,
	},
	{ method: "GET", path: "/tokens", need: "read", summary: "List API tokens.", handler: team.tokens },
	{
		method: "POST",
		path: "/tokens",
		need: "read",
		summary: "Create an API token.",
		audit: "token.create",
		handler: team.createToken,
	},
	{
		method: "DELETE",
		path: "/tokens/:token",
		need: "read",
		summary: "Revoke an API token.",
		audit: "token.revoke",
		handler: team.revokeToken,
	},
	{ method: "POST", path: "/login", need: "public", summary: "Sign in.", handler: (c) => api.login(c) },
	{ method: "POST", path: "/logout", need: "public", summary: "Sign out.", handler: () => api.logout() },
	{ method: "GET", path: "/me", need: "read", summary: "Read the signed-in account.", handler: (c) => api.me(c) },
	{ method: "GET", path: "/games", need: "read", summary: "List visible games.", handler: (c) => api.games(c) },
	{
		method: "POST",
		path: "/games",
		need: "manage_games",
		summary: "Add a game.",
		audit: "game.create",
		handler: (c) => api.createGame(c),
	},
	{
		method: "POST",
		path: "/demo",
		need: "manage_games",
		summary: "Load the demo game.",
		audit: "demo.load",
		handler: (c) => api.demo(c),
	},
	{
		method: "PATCH",
		path: "/games/:game",
		need: "manage_games",
		summary: "Rename a game.",
		audit: "game.rename",
		handler: (c) => api.renameGame(c),
	},
	{
		method: "DELETE",
		path: "/games/:game",
		need: "manage_games",
		summary: "Delete a game.",
		audit: "game.delete",
		handler: (c) => api.deleteGame(c),
	},
	{
		method: "GET",
		path: "/games/:game/summary",
		need: "read",
		summary: "Read game headlines and findings.",
		handler: (c) => api.gameSummary(c),
	},
	{
		method: "POST",
		path: "/games/:game/simulate",
		need: "manage_games",
		summary: "Send simulated demo players.",
		audit: "demo.simulate",
		handler: (c) => api.simulate(c),
	},
	{
		method: "GET",
		path: "/games/:game/dashboards",
		need: "read",
		summary: "List custom dashboards.",
		handler: (c) => api.dashboards(c),
	},
	{
		method: "PUT",
		path: "/games/:game/dashboards/:dashboard",
		need: "analyse",
		summary: "Save a custom dashboard.",
		audit: "dashboard.save",
		handler: (c) => api.saveDashboard(c),
	},
	{
		method: "DELETE",
		path: "/games/:game/dashboards/:dashboard",
		need: "analyse",
		summary: "Delete a custom dashboard.",
		audit: "dashboard.delete",
		handler: (c) => api.deleteDashboard(c),
	},
	{
		method: "PUT",
		path: "/games/:game/config",
		need: "tune",
		summary: "Publish remote config.",
		audit: "config.publish",
		handler: (c) => api.saveConfig(c),
	},
	{
		method: "GET",
		path: "/games/:game/experiments",
		need: "read",
		summary: "List experiments and results.",
		handler: (c) => api.experiments(c),
	},
	{
		method: "DELETE",
		path: "/games/:game/experiments/:experiment",
		need: "tune",
		summary: "Delete an experiment.",
		audit: "experiment.delete",
		handler: (c) => api.deleteGameExperiment(c),
	},
	{
		method: "GET",
		path: "/games/:game",
		need: "read",
		summary: "Read game details and available filters.",
		handler: (c) => api.readGame(c),
	},
	{
		method: "GET",
		path: "/games/:game/metrics/:metric",
		need: "read",
		summary: "Read a metric.",
		handler: (c) => api.metric(c),
	},
	{
		method: "GET",
		path: "/games/:game/live",
		need: "read",
		summary: "Read live events.",
		handler: (c) => api.gameLive(c),
	},
	{
		method: "GET",
		path: "/games/:game/config",
		need: "read",
		summary: "Read remote config.",
		handler: (c) => api.readConfig(c),
	},
	{
		method: "PUT",
		path: "/games/:game/experiments",
		need: "tune",
		summary: "Save an experiment.",
		audit: "experiment.save",
		handler: (c) => api.saveGameExperiment(c),
	},
];

function match(pattern: string, path: string): Record<string, string> | null {
	const parts = path.split("/");
	const template = pattern.split("/");
	const params: Record<string, string> = {};
	for (let i = 0; i < template.length; i++) {
		const segment = template[i];
		if (!segment.startsWith(":")) {
			if (segment !== parts[i]) return null;
			continue;
		}
		const key = segment.slice(1);
		// Experiment ids historically allow slashes; metric suffixes also reach the metric engine unchanged.
		const tail = i === template.length - 1 && (key === "experiment" || key === "metric");
		const value = tail ? parts.slice(i).join("/") : parts[i];
		if (!value) return null;
		if (key === "game" && !/^[A-Za-z0-9_-]{1,64}$/.test(value)) return null;
		if (key === "dashboard" && !/^[A-Za-z0-9_-]{1,40}$/.test(value)) return null;
		if (key === "experiment" && !/^[A-Za-z0-9_.:/-]{1,64}$/.test(value)) return null;
		params[key] = value;
		if (tail) return params;
	}
	return parts.length === template.length ? params : null;
}

export async function dispatch(req: Request, env: Env, url: URL): Promise<Response> {
	const path = url.pathname.slice(4).replace(/\/$/, "");
	const route = ROUTES.find((r) => r.method === req.method && match(r.path, path) !== null);
	if (route?.need === "public") {
		return route.handler({ req, env, url, params: match(route.path, path)! });
	}
	const p = await authenticate(req, env);
	if (!p) throw new HttpError(401, "Sign in, or send an API token as Authorization: Bearer <token>.");
	// Writes reject a foreign Origin; the SameSite=Strict session cookie covers requests with no Origin.
	const origin = req.headers.get("origin");
	if (req.method !== "GET" && origin && URL.parse(origin)?.host !== url.host)
		throw new HttpError(403, "Cross-origin request refused.");
	if (!route) throw new HttpError(404, "Not found.");
	const params = match(route.path, path)!;
	let game: Project | null = null;
	if (params.game) {
		if (!seesGame(p, params.game)) throw new HttpError(404, "No such game.");
		game = await getProject(env.DB, params.game);
		if (!game) throw new HttpError(404, "No such game.");
	}
	if (p.kind === "api_token" && route.need === "manage_team" && req.method !== "GET")
		throw new HttpError(403, "Manage members while signed in.");
	if (!can(p, route.need, params.game)) throw new HttpError(403, "Your role can't do that.");
	// Clone before the handler consumes the body; DELETE and reset requests may have no body.
	const requestCopy = route.audit ? req.clone() : null;
	const response = await route.handler({ req, env, url, p, params, game });
	if (route.audit && response.status >= 200 && response.status < 300) {
		const raw: unknown = await requestCopy?.json().catch(() => null);
		const detail: Record<string, unknown> =
			raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
		if (route.audit === "config.publish") {
			const published: { version?: number } = await response
				.clone()
				.json<{ version?: number }>()
				.catch(() => ({}));
			if (typeof published.version === "number") detail.version = published.version;
		}
		await audit(
			env.DB,
			p,
			route.audit,
			params.game ?? null,
			params.user ?? params.token ?? params.dashboard ?? params.experiment ?? null,
			detail,
		);
	}
	return response;
}
