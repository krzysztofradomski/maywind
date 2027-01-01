// One table names every API route and the action needed before its handler runs.
import { EVENT_TYPES, NAME } from "../sdk/wire.ts";
import * as agent from "./agent.ts";
import * as alerts from "./alerts.ts";
import * as api from "./api.ts";
import { audit, listAudit } from "./audit.ts";
import {
	type Action,
	authenticate,
	authenticateShare,
	can,
	digest,
	type Principal,
	SHARE_HEADER,
	seesGame,
} from "./auth.ts";
import { getProject, type Project } from "./db.ts";
import { MAX_PAGE, MAX_RANGE_DAYS, PAGE } from "./export-files.ts";
import { ERROR_ID } from "./fingerprint.ts";
import { HttpError } from "./http.ts";
import { JOBS, listJobs, runDue } from "./jobs.ts";
import { allowed, clientAddress, SHARE_REQUESTS } from "./limit.ts";
import { openapi } from "./openapi.ts";
import { MAX_PLAYER_EVENTS } from "./players.ts";
import * as reports from "./reports.ts";
import { canManageDeployment, SHARE_ASKS } from "./roles.ts";
import * as settings from "./settings.ts";
import { MAP_DAYS, MAX_MAP_BYTES } from "./sourcemaps.ts";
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
	/** The body is a file, kept as it is sent: what it holds. The audit log doesn't read it. */
	file?: string;
};
export type Route = RouteInfo &
	(
		| { need: "public"; handler: (c: PublicCtx) => Promise<Response> }
		| { need: Action; handler: (c: RouteCtx) => Promise<Response> }
	);

const segmentQuery = {
	segment: "Narrow to the players a saved segment matches: its id. An id this game has no segment for answers 404.",
	seg: 'Narrow to the players a segment definition matches, sent as JSON of at most 2 KB, like {"match":"all","rules":[...]}. Not with segment.',
};
const metricQuery = {
	from: "First day, YYYY-MM-DD; defaults to 29 days before to.",
	to: "Last day, YYYY-MM-DD; defaults to today. The range is at most a year.",
	platform: "Filter by platform: ios, android, windows, macos, linux, tvos, visionos or other.",
	runtime: "Filter by runtime: browser or app.",
	version: "Filter by game version.",
	country: "Filter by two-letter country code.",
	source: "Filter by where a web player's first visit came from: a utm_source, a site's host, or direct.",
	dim: "Breakdown: platform, runtime, version, country, source, name, status, item or field, where the metric supports it. field splits by the values of one event field and needs field=; the 7 values with the largest total are shown and the rest (and a value named Other) are grouped as Other; events without the field are grouped as none.",
	event: "Event name, exact or a prefix ending in *; up to 200 characters.",
	...segmentQuery,
};

const GAME_CONTENT =
	"What it holds: { summary, findings, experiments, errors } as true or false, at least one true (the headline figures with their change and sparklines, the findings, the running experiments' verdicts, new and regressed errors), and optionally dashboard (a built-in dashboard's id or a saved one's, which its link opens) and segment (a saved segment's id, which narrows the figures and findings).";
const PORTFOLIO_CONTENT =
	"What it holds: { summary, findings } as true or false, at least one true: each game's headline figures, and its top finding. It covers every game the member who set it up can see when it is sent, the first 10 by name.";

export const ROUTES: Route[] = [
	{
		method: "GET",
		path: "/openapi.json",
		need: "public",
		summary: "Read the OpenAPI document.",
		handler: async (c) => api.json(openapi(c.url.origin), { headers: { "cache-control": "private, max-age=300" } }),
	},
	{
		method: "GET",
		path: "/audit",
		query: {
			game: "Filter by game id.",
			actor: "Filter by actor.",
			before: "Return entries before this positive audit entry id.",
			limit: "Number of entries, 1 to 200; defaults to 50.",
		},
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
	{
		method: "GET",
		path: "/jobs",
		need: "manage_team",
		summary:
			"List the background jobs: each one's schedule, query budget, last run and last error, and whether it is due. Needs access to every game.",
		handler: async (c) => {
			mayRunJobs(c.p);
			return api.json({ jobs: await listJobs(c.env.DB, Date.now()) });
		},
	},
	{
		method: "POST",
		path: "/jobs/run",
		body: {
			job: "Optional job name from GET /jobs: runs that job now, due or not. Left out, runs the jobs that are due.",
		},
		need: "manage_team",
		summary:
			"Run the background jobs that are due, or one job now. Where no cron trigger runs, call this every 5 minutes. Needs access to every game.",
		// ponytail: an external scheduler writes one entry every 5 minutes; the cron trigger writes none.
		audit: "jobs.run",
		handler: async (c) => {
			mayRunJobs(c.p);
			return api.json({ ran: await runDue(c.env, Date.now(), await jobAsked(c.req)) });
		},
	},
	{
		method: "GET",
		path: "/settings",
		need: "manage_team",
		summary:
			"Read the deployment's settings: whether email can go out (the Email Service binding, the From address, a suggested From and what to do next), the status page, and the reporting currency (value, the currencies it may be, the latest day with exchange rates). Needs access to every game.",
		handler: settings.read,
	},
	{
		method: "PUT",
		path: "/settings/currency",
		body: {
			currency:
				"The reporting currency: an ISO 4217 code the ECB publishes a daily rate for (or EUR). Revenue in every currency is converted into it at the ECB's rate of each purchase's day, or the latest before it; currencies without a rate are left out and named. null keeps each currency separate.",
		},
		need: "manage_team",
		summary:
			"Set the reporting currency. The first time one is set, the ECB's last 90 days of rates are fetched (rates says whether that worked; if not, the daily fx job at 16:30 UTC fetches them). Answers with the currency's value, options and latest day with rates. Needs access to every game.",
		audit: "settings.currency",
		handler: settings.putCurrency,
	},
	{
		method: "GET",
		path: "/settings/ai",
		need: "manage_team",
		summary:
			"Read the AI agent's settings: whether Workers AI is connected, the model in use (the AI_MODEL var), the two daily message limits, and today's messages and tokens for the deployment and for the caller. Needs access to every game.",
		handler: settings.readAi,
	},
	{
		method: "PUT",
		path: "/settings/ai",
		body: {
			daily_messages:
				"Agent messages the whole deployment may use per UTC day: a whole number from 0 to 100000. 0 turns the agent off.",
			daily_messages_per_member:
				"Agent messages each member (or API token) may use per UTC day: a whole number from 0 to 100000. 0 turns the agent off.",
		},
		need: "manage_team",
		summary: "Set the AI agent's daily message limits. Answers like GET /settings/ai. Needs access to every game.",
		audit: "settings.ai",
		handler: settings.putAi,
	},
	{
		method: "PUT",
		path: "/settings/email",
		body: { from: "The address mail comes from, on a domain onboarded in Email Service; null clears it." },
		need: "manage_team",
		summary: "Set the address email comes from. Answers with the mail status. Needs access to every game.",
		audit: "settings.email",
		handler: settings.putEmail,
	},
	{
		method: "POST",
		path: "/settings/email/test",
		body: { to: "Optional address to send the test to; defaults to the signed-in member's own." },
		need: "manage_team",
		summary:
			"Send a test email. Answers { ok: true }, or { ok: false, error, fix } with Email Service's refusal turned into what to do. Needs access to every game.",
		audit: "settings.email_test",
		handler: settings.testEmail,
	},
	{
		method: "GET",
		path: "/settings/export",
		need: "manage_team",
		summary:
			"Read the daily export's settings: target (r2, s3 or off), endpoint, bucket, region, prefix and games; whether the deployment has the EXPORTS (R2) binding (r2) and the S3 key's secrets (s3), never the key itself; and the last run (day, files written, error and fix). Needs access to every game.",
		handler: settings.readExportSettings,
	},
	{
		method: "PUT",
		path: "/settings/export",
		body: {
			target:
				"r2 (the EXPORTS binding), s3 (any S3-compatible bucket: S3, R2's S3 API, Google Cloud Storage's XML API with HMAC keys) or off.",
			endpoint:
				"For s3: the store's https origin, like https://s3.eu-west-1.amazonaws.com, https://<account>.r2.cloudflarestorage.com or https://storage.googleapis.com. Never a local or private host.",
			bucket: "For s3: the bucket's name.",
			region: "For s3: the bucket's region, like eu-west-1; auto for R2 and Google Cloud Storage.",
			prefix: 'Where in the bucket the files go, up to 200 characters, no leading slash or ".."; "" for the root.',
			games: 'The games exported: "*" (the default) for every game, or a list of game ids.',
		},
		need: "manage_team",
		summary:
			"Set where the daily export goes. At 02:00 UTC each game's events of the day before go to <prefix>/<game>/events/<YYYY>/<MM>/<DD>-<part>.ndjson.gz and the installs first seen that day to <prefix>/<game>/installs/<YYYY>/<MM>/<DD>-<part>.ndjson.gz. The S3 key is the Worker secrets EXPORT_S3_KEY_ID and EXPORT_S3_SECRET. Needs access to every game.",
		audit: "settings.export",
		handler: settings.putExportSettings,
	},
	{
		method: "POST",
		path: "/settings/export/test",
		need: "manage_team",
		summary:
			"Check the saved export settings: writes <prefix>/.maywind-test, then deletes it. Answers { ok: true }, or { ok: false, error, fix } with the store's error code and message and what to do. Needs access to every game.",
		audit: "settings.export_test",
		handler: settings.testExport,
	},
	{
		method: "PUT",
		path: "/settings/status_page",
		body: { public: "true to serve the public status page at /status/ and /status.json, false to stop." },
		need: "manage_team",
		summary:
			"Make the public status page (uptime of event collection, remote config, the admin and the jobs over 90 days, and incident notes; nothing about any game) public or not. Needs access to every game.",
		audit: "settings.status_page",
		handler: settings.putStatusPage,
	},
	{
		method: "POST",
		path: "/status/notes",
		body: {
			title: "What happened, up to 120 characters.",
			body: "Details for readers of the status page, up to 2000 characters.",
		},
		need: "manage_team",
		summary:
			"Add an incident note to the status page; it shows there until resolved. At most 100 notes. Needs access to every game.",
		audit: "status.note_create",
		handler: settings.createNote,
	},
	{
		method: "POST",
		path: "/status/notes/:note/resolve",
		need: "manage_team",
		summary: "Mark a status note resolved (it moves to the resolved notes). Needs access to every game.",
		audit: "status.note_resolve",
		handler: settings.resolveNote,
	},
	{
		method: "DELETE",
		path: "/status/notes/:note",
		need: "manage_team",
		summary: "Delete a status note. Needs access to every game.",
		audit: "status.note_delete",
		handler: settings.deleteNote,
	},
	{
		method: "GET",
		path: "/channels",
		need: "manage_team",
		summary:
			"List the channels notifications go to, each with its last success and last error and fix. Never a channel's secret, nor more of a web address than its origin. Needs access to every game.",
		handler: settings.channels,
	},
	{
		method: "POST",
		path: "/channels",
		body: {
			name: "Channel name, up to 80 characters.",
			kind: "email (needs the Email Service binding), slack, discord or webhook.",
			target:
				"For email, up to 20 addresses separated by commas. Otherwise an https address: https://hooks.slack.com/services/… for Slack, https://discord.com/api/webhooks/… for Discord, any public https address on port 443 or 8443 for a webhook (not a local, private or reserved host). At most 2000 characters.",
		},
		need: "manage_team",
		summary:
			"Add a channel; at most 20. The reply's secret is shown once: a webhook's body is signed with it, as x-maywind-signature: sha256=<hex HMAC-SHA256 of <x-maywind-timestamp>.<body>>, the timestamp in unix seconds. Needs access to every game.",
		audit: "channel.create",
		handler: settings.createChannel,
	},
	{
		method: "DELETE",
		path: "/channels/:channel",
		need: "manage_team",
		summary: "Delete a channel. Needs access to every game.",
		audit: "channel.delete",
		handler: settings.deleteChannel,
	},
	{
		method: "POST",
		path: "/channels/:channel/test",
		need: "manage_team",
		summary:
			"Send a test message to a channel. Answers { ok: true }, or { ok: false, error, fix }; either is stored on the channel. Needs access to every game.",
		audit: "channel.test",
		handler: settings.testChannel,
	},
	{
		method: "GET",
		path: "/reports",
		need: "manage_team",
		summary:
			"List the portfolio reports (over every game), as GET /games/:game/reports lists a game's. Needs access to every game.",
		handler: (c) => reports.list(c),
	},
	{
		method: "POST",
		path: "/reports",
		body: {
			name: "Text, up to 80 characters.",
			schedule:
				'When it is sent, at an hour UTC: { every: "day", hour: 0 to 23 }, { every: "week", hour, weekday: 0 (Sunday) to 6 } or { every: "month", hour, monthday: 1 to 28 }. It covers the full days to yesterday: 1, 7 or 30 of them, against as many before.',
			content: PORTFOLIO_CONTENT,
			channels: "Optional list of up to 3 channel ids, from GET /reports.",
		},
		need: "manage_team",
		summary:
			"Add a portfolio report; at most 20 reports in the deployment. It is sent as the member who sets it up. Needs access to every game.",
		audit: "report.create",
		handler: (c) => reports.create(c),
	},
	{
		method: "PUT",
		path: "/reports/:report",
		body: {
			name: "Text, up to 80 characters.",
			schedule:
				'When it is sent, at an hour UTC: { every: "day", hour: 0 to 23 }, { every: "week", hour, weekday: 0 (Sunday) to 6 } or { every: "month", hour, monthday: 1 to 28 }. It covers the full days to yesterday: 1, 7 or 30 of them, against as many before.',
			content: PORTFOLIO_CONTENT,
			channels: "Optional list of up to 3 channel ids, from GET /reports.",
		},
		need: "manage_team",
		summary: "Change a portfolio report. It becomes the editor's. Needs access to every game.",
		audit: "report.update",
		handler: (c) => reports.update(c),
	},
	{
		method: "DELETE",
		path: "/reports/:report",
		need: "manage_team",
		summary: "Delete a portfolio report. Needs access to every game.",
		audit: "report.delete",
		handler: (c) => reports.remove(c),
	},
	{
		method: "POST",
		path: "/reports/:report/send",
		need: "manage_team",
		summary:
			"Send a portfolio report now, as POST /games/:game/reports/:report/send does a game's. Needs access to every game.",
		audit: "report.send",
		handler: (c) => reports.sendNow(c),
	},
	{
		method: "GET",
		path: "/reports/:report/preview",
		need: "manage_team",
		summary: "Show a portfolio report as it would be sent now: { subject, html, text }. Needs access to every game.",
		handler: (c) => reports.preview(c),
	},
	{ method: "GET", path: "/users", need: "manage_team", summary: "List team members.", handler: team.users },
	{
		method: "POST",
		path: "/users",
		body: {
			email: "Email address of the team member.",
			name: "Team member name, up to 200 characters.",
			role: "Access role: owner, admin, editor or viewer.",
			games: 'Game access: "*" or an array of up to 200 existing game ids.',
		},
		need: "manage_team",
		summary: "Invite a team member.",
		audit: "member.invite",
		handler: team.createUser,
	},
	{
		method: "PATCH",
		path: "/users/:user",
		body: {
			role: "New access role: owner, admin, editor or viewer; omitted keeps the current role.",
			games: 'New game access: "*" or an array of up to 200 existing game ids; omitted keeps current access.',
			disabled: "Boolean; true disables the member, false enables them.",
		},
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
		body: {
			password: "New password, at least 12 characters and not a common one.",
			name: "Optional team member name, up to 200 characters.",
		},
		need: "public",
		summary: "Set a password and sign in.",
		handler: team.acceptInvite,
	},
	{ method: "GET", path: "/tokens", need: "read", summary: "List API tokens.", handler: team.tokens },
	{
		method: "POST",
		path: "/tokens",
		body: {
			name: "Token name, up to 200 characters.",
			role: "Access role: owner, admin, editor or viewer; no higher than your own.",
			games: 'Game access: "*" or an array of up to 200 existing game ids.',
			write: "Boolean allowing writes within the chosen role.",
			expires_days: "Optional positive number of days until expiry; omitted means no expiry.",
		},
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
	{
		method: "POST",
		path: "/login",
		body: {
			token: "Admin token; used when email and password are not both supplied.",
			email: "Team member email address, supplied with password.",
			password: "Team member password, supplied with email.",
		},
		need: "public",
		summary: "Sign in.",
		handler: (c) => api.login(c),
	},
	{ method: "POST", path: "/logout", need: "public", summary: "Sign out.", handler: (c) => api.logout(c) },
	{
		method: "GET",
		path: "/sign-in",
		need: "public",
		summary: "Read how this deployment signs in.",
		handler: (c) => api.signInCheck(c),
	},
	{ method: "GET", path: "/me", need: "read", summary: "Read the signed-in account.", handler: (c) => api.me(c) },
	{
		method: "POST",
		path: "/me/password",
		body: {
			current_password: "Your current password.",
			password: "New password, at least 12 characters and not a common one.",
		},
		need: "read",
		summary: "Change your own password. It signs you out on every other device.",
		audit: "member.password",
		handler: team.changePassword,
	},
	{ method: "GET", path: "/games", need: "read", summary: "List visible games.", handler: (c) => api.games(c) },
	{
		method: "POST",
		path: "/games",
		body: {
			name: "Game name, up to 80 characters.",
		},
		need: "manage_games",
		summary: "Add a game.",
		audit: "game.create",
		handler: (c) => api.createGame(c),
	},
	{
		method: "POST",
		path: "/demo",
		body: {
			part: "Demo data part number; defaults to 0.",
		},
		need: "manage_games",
		summary: "Load the demo game.",
		audit: "demo.load",
		handler: (c) => api.demo(c),
	},
	{
		method: "PATCH",
		path: "/games/:game",
		body: {
			name: "Optional: the game's new name, up to 80 characters.",
			retention_days:
				"Optional: how many days of events the game keeps, 7 to 3650; null keeps them until the game is deleted. Each day the events of days before the cut-off are deleted; installs stay.",
		},
		need: "manage_games",
		summary: "Rename a game, or set how long it keeps its events. Send name, retention_days or both.",
		audit: "game.update",
		handler: (c) => api.updateGame(c),
	},
	{
		method: "POST",
		path: "/games/:game/key",
		need: "manage_games",
		summary:
			"Give a game a new key. Answers { public_key, previous_key }: the old key keeps working beside the new one until you turn it off, so builds already out still report. 409 while an earlier old key is still on. In the build that ships the new key, name the old one in the SDK's previous keys option, or native players lose their install id and opt-out.",
		audit: "game.rotate_key",
		handler: (c) => api.rotateGameKey(c),
	},
	{
		method: "DELETE",
		path: "/games/:game/key/previous",
		need: "manage_games",
		summary:
			"Turn off a game's old key. It can't be undone: within about 5 minutes, builds that use it are refused and get no remote config, and the events they send are lost. 409 when there is no old key.",
		audit: "game.retire_key",
		handler: (c) => api.retireGameKey(c),
	},
	{
		method: "GET",
		path: "/games/:game/recent-installs",
		need: "analyse",
		summary:
			"List the players in the game's latest 2,000 events, the last seen first: { players }, at most 50, each with its install id, last event, platform, version, country, and its sessions and errors among those events.",
		handler: (c) => api.recentInstalls(c),
	},
	{
		method: "GET",
		path: "/games/:game/installs/:install",
		need: "analyse",
		summary: `Read what one player did: { install, sessions, more }. sessions holds its latest ${MAX_PLAYER_EVENTS} events by session, the newest session first and each one's events in the order they happened; more is true when the game holds older ones. 404 when the game doesn't know the install.`,
		handler: (c) => api.oneInstall(c),
	},
	{
		method: "POST",
		path: "/games/:game/installs/:install/erase",
		need: "manage_games",
		summary:
			"Erase one install on request: its events, its first-seen record, its A/B assignments and its segment membership. It can't be undone. The install id is the one the game's SDK shows (installId()); 404 when the game holds nothing for it. A later batch from that install is stored as a new install. Answers { events, more }: more is true when a very heavy install has events left, so call again. The audit log keeps the id's SHA-256, not the id.",
		audit: "game.erase_install",
		handler: (c) => api.eraseGameInstall(c),
	},
	{
		method: "DELETE",
		path: "/games/:game",
		body: {
			confirm: "Exact game name to confirm deletion.",
		},
		need: "manage_games",
		summary: "Delete a game.",
		audit: "game.delete",
		handler: (c) => api.deleteGame(c),
	},
	{
		method: "GET",
		path: "/games/:game/summary",
		query: metricQuery,
		need: "read",
		summary: "Read game headlines and findings.",
		handler: (c) => api.gameSummary(c),
	},
	{
		method: "POST",
		path: "/games/:game/agent",
		body: {
			messages:
				"The conversation so far, oldest first, ending with the question: { role: user or assistant, content: text of at most 4000 characters }. The agent reads the last 8.",
		},
		need: "read",
		summary:
			"Ask the agent about this game. It answers from the game's numbers with the steps it took, and may propose a config change, which it never makes: { reply, steps, proposals, model, usage }. 503 without Workers AI or when its free daily allocation is used up, 502 when Workers AI fails, 429 over the daily message limits.",
		handler: (c) => agent.agentRoute(c),
	},
	{
		method: "GET",
		path: "/games/:game/portfolio",
		query: {
			days: "7 (the default) or 30: the period to total, set against the one before it. Anything else answers 400.",
		},
		need: "read",
		summary:
			"Read one game's row of the Portfolio: its headline numbers for the last 7 or 30 days and the period before, and its main currency. Ask once per game from GET /games.",
		handler: (c) => api.portfolioRow(c),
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
		summary:
			"List custom dashboards, and how the game arranges all of its dashboards: order and hidden (empty until someone arranges them).",
		handler: (c) => api.dashboards(c),
	},
	{
		method: "PUT",
		path: "/games/:game/dashboards",
		body: {
			order:
				"Dashboard ids in the order the sidebar lists them, built-in ones (engagement, retention, …) included. One left out comes after these, in the usual order. Up to 500.",
			hidden:
				"Ids of the dashboards the sidebar leaves out. They still open by their address, from findings and from the command palette. Up to 500.",
		},
		need: "analyse",
		summary: "Arrange a game's dashboards for everyone who sees it. Two empty lists go back to the usual order.",
		audit: "dashboard.arrange",
		handler: (c) => api.arrangeDashboards(c),
	},
	{
		method: "PUT",
		path: "/games/:game/dashboards/:dashboard",
		body: {
			name: "Dashboard name, truncated to 60 characters; defaults to Untitled.",
			layout:
				"Array of up to 40 widgets, each with a known metric; at most 32000 serialized characters. A widget may also hold what a metric request takes: dim, event, field, grain (day or hour), funnel (a saved funnel's id; the custom funnel needs one), start and back (event matchers of at most 1 KB; retention from an event needs both), segment (a saved segment's id) and segments (up to 4 saved segments' ids, compared side by side). Ids are letters, digits and _ . : / - (up to 64).",
			position: "Numeric sort position; defaults to 0.",
		},
		need: "analyse",
		summary: "Save a custom dashboard.",
		audit: "dashboard.save",
		handler: (c) => api.saveDashboard(c),
	},
	{
		method: "DELETE",
		path: "/games/:game/dashboards/:dashboard",
		need: "analyse",
		summary: "Delete a custom dashboard. Its share links stop working.",
		audit: "dashboard.delete",
		handler: (c) => api.deleteDashboard(c),
	},
	{
		method: "GET",
		path: "/games/:game/shares",
		need: "analyse",
		summary: "List the game's live share links: id, dashboard, who made it, when, and when it expires. Never the link.",
		handler: (c) => api.shares(c),
	},
	{
		method: "POST",
		path: "/games/:game/shares",
		body: {
			dashboard: "The id of a custom dashboard of this game.",
			expires_days: "Optional whole number of days from 1 to 365 until the link stops working; omitted means never.",
		},
		need: "analyse",
		summary:
			"Share a custom dashboard read-only. The reply's link is shown once; its token, sent as the x-maywind-share header, reads that dashboard and its charts only.",
		audit: "share.create",
		handler: (c) => api.createShare(c),
	},
	{
		method: "DELETE",
		path: "/games/:game/shares/:share",
		need: "analyse",
		summary: "Revoke a share link. It stops working at once.",
		audit: "share.revoke",
		handler: (c) => api.revokeShare(c),
	},
	{
		method: "GET",
		path: "/games/:game/alerts",
		need: "analyse",
		summary:
			"List the game's alerts, each with its rule, channels, state (ok or firing), muted_until and what its last check saw, and the channels an alert can send to: id, name and kind.",
		handler: (c) => alerts.list(c),
	},
	{
		method: "POST",
		path: "/games/:game/alerts",
		body: {
			name: "Text, up to 80 characters.",
			rule: 'The rule, by kind: { kind: "threshold", metric, window: 1h|24h|7d, op: >|<, value } (1h only for a metric counted by the hour); { kind: "change", metric, window: 24h|7d, pct: 1 to 1000 } against the window before, in the direction that is bad news for the metric; { kind: "anomaly", metric, sd: 1 to 10, default 3 } yesterday against the 28 days before; { kind: "quiet", hours: 1 to 168 } with no events; { kind: "refusals", min } refused batches in an hour; { kind: "new_error" } first seen yesterday; { kind: "regressed_error" } a resolved error back; { kind: "experiment" } a running experiment with an answer. metric is a catalogue id with one number a period (dau, d1, errors); a metric rule may add segment, a saved segment\'s id.',
			channels: "Optional list of up to 3 channel ids, from GET /games/:game/alerts.",
		},
		need: "analyse",
		summary:
			"Add an alert; at most 50 a game, 5 of them checked every 5 minutes. It is checked every 5 minutes (thresholds over 1h, quiet, refusals) or daily from 01:00 UTC, and tells its channels when it starts firing, once a day while it fires, and when it is back to normal. Set up while signed in or with the admin token, not an API token; it is checked only while its maker can analyse the game.",
		audit: "alert.create",
		handler: (c) => alerts.create(c),
	},
	{
		method: "PUT",
		path: "/games/:game/alerts/:alert",
		body: {
			name: "Text, up to 80 characters.",
			rule: 'The rule, by kind: { kind: "threshold", metric, window: 1h|24h|7d, op: >|<, value } (1h only for a metric counted by the hour); { kind: "change", metric, window: 24h|7d, pct: 1 to 1000 } against the window before, in the direction that is bad news for the metric; { kind: "anomaly", metric, sd: 1 to 10, default 3 } yesterday against the 28 days before; { kind: "quiet", hours: 1 to 168 } with no events; { kind: "refusals", min } refused batches in an hour; { kind: "new_error" } first seen yesterday; { kind: "regressed_error" } a resolved error back; { kind: "experiment" } a running experiment with an answer. metric is a catalogue id with one number a period (dau, d1, errors); a metric rule may add segment, a saved segment\'s id.',
			channels: "Optional list of up to 3 channel ids, from GET /games/:game/alerts.",
		},
		need: "analyse",
		summary: "Change an alert. A changed rule starts again from ok, unchecked.",
		audit: "alert.update",
		handler: (c) => alerts.update(c),
	},
	{
		method: "DELETE",
		path: "/games/:game/alerts/:alert",
		need: "analyse",
		summary: "Delete an alert.",
		audit: "alert.delete",
		handler: (c) => alerts.remove(c),
	},
	{
		method: "POST",
		path: "/games/:game/alerts/:alert/mute",
		body: { hours: "Whole number of hours from 1 to 168 to mute for, or 0 to unmute." },
		need: "analyse",
		summary: "Mute an alert: it is still checked, and tells no one until the time is up.",
		audit: "alert.mute",
		handler: (c) => alerts.mute(c),
	},
	{
		method: "POST",
		path: "/games/:game/alerts/:alert/check",
		need: "analyse",
		summary:
			"Check an alert now: answers { firing, value, sentence, url }, what it sees. Changes nothing and notifies no one.",
		audit: "alert.check",
		handler: (c) => alerts.check(c),
	},
	{
		method: "GET",
		path: "/games/:game/reports",
		need: "analyse",
		summary:
			"List the game's scheduled reports, each with its schedule, content, channels, maker, when it was last sent and why it wasn't, and the channels a report can send to: id, name and kind.",
		handler: (c) => reports.list(c),
	},
	{
		method: "POST",
		path: "/games/:game/reports",
		body: {
			name: "Text, up to 80 characters.",
			schedule:
				'When it is sent, at an hour UTC: { every: "day", hour: 0 to 23 }, { every: "week", hour, weekday: 0 (Sunday) to 6 } or { every: "month", hour, monthday: 1 to 28 }. It covers the full days to yesterday: 1, 7 or 30 of them, against as many before.',
			content: GAME_CONTENT,
			channels: "Optional list of up to 3 channel ids, from GET /games/:game/reports.",
		},
		need: "analyse",
		summary:
			"Add a scheduled report of the game; at most 20 in the deployment. It is sent as the member who sets it up, with what they can see then; only a signed-in member or the admin token can set one up.",
		audit: "report.create",
		handler: (c) => reports.create(c),
	},
	{
		method: "PUT",
		path: "/games/:game/reports/:report",
		body: {
			name: "Text, up to 80 characters.",
			schedule:
				'When it is sent, at an hour UTC: { every: "day", hour: 0 to 23 }, { every: "week", hour, weekday: 0 (Sunday) to 6 } or { every: "month", hour, monthday: 1 to 28 }. It covers the full days to yesterday: 1, 7 or 30 of them, against as many before.',
			content: GAME_CONTENT,
			channels: "Optional list of up to 3 channel ids, from GET /games/:game/reports.",
		},
		need: "analyse",
		summary: "Change a report. It becomes the editor's: from then on it sends what they can see.",
		audit: "report.update",
		handler: (c) => reports.update(c),
	},
	{
		method: "DELETE",
		path: "/games/:game/reports/:report",
		need: "analyse",
		summary: "Delete a report.",
		audit: "report.delete",
		handler: (c) => reports.remove(c),
	},
	{
		method: "POST",
		path: "/games/:game/reports/:report/send",
		need: "analyse",
		summary:
			"Send a report now to its channels: answers { ok, deliveries }, each delivery { id, ok } or with its error and fix. It counts for the schedule slot it falls in. 409 when its maker can no longer see what it holds.",
		audit: "report.send",
		handler: (c) => reports.sendNow(c),
	},
	{
		method: "GET",
		path: "/games/:game/reports/:report/preview",
		need: "analyse",
		summary:
			"Show a report as it would be sent now: { subject, html, text }. Sends nothing. 409 when its maker can no longer see what it holds.",
		handler: (c) => reports.preview(c),
	},
	{
		method: "GET",
		path: "/templates",
		// analyse, not read: a template carries the event names, fields and ids of the game it was saved in, and only
		// those who make dashboards have a use for it.
		need: "analyse",
		summary:
			"List dashboard templates, which every game can start a dashboard from. Needs a role that makes dashboards.",
		handler: (c) => api.templates(c),
	},
	{
		method: "PUT",
		path: "/templates/:template",
		body: {
			name: "Template name, truncated to 60 characters; defaults to Untitled.",
			layout:
				"Widgets, as a dashboard's layout takes them. A segment or funnel a game doesn't have shows as deleted there.",
		},
		need: "analyse",
		summary: "Save a dashboard template. Templates belong to every game: owners, and admins with every game, only.",
		audit: "template.save",
		handler: (c) => api.saveTemplate(c),
	},
	{
		method: "DELETE",
		path: "/templates/:template",
		need: "analyse",
		summary: "Delete a dashboard template. Dashboards made from it stay.",
		audit: "template.delete",
		handler: (c) => api.deleteTemplate(c),
	},
	{
		method: "GET",
		path: "/games/:game/segments",
		need: "read",
		summary: "List saved segments.",
		handler: (c) => api.savedList(c, "segment"),
	},
	{
		method: "PUT",
		path: "/games/:game/segments/:segment",
		body: {
			name: "Segment name, up to 80 characters.",
			def: 'Definition: { "match": "all" or "any", "rules": [...] } with 1 to 10 rules of kind attr, first_seen, did, did_not, spent, played or field.',
		},
		need: "analyse",
		summary: "Save a segment.",
		audit: "segment.save",
		handler: (c) => api.savedPut(c, "segment"),
	},
	{
		method: "DELETE",
		path: "/games/:game/segments/:segment",
		need: "analyse",
		summary: "Delete a saved segment. Dashboard widgets that use it show all players.",
		audit: "segment.delete",
		handler: (c) => api.savedDelete(c, "segment"),
	},
	{
		method: "GET",
		path: "/games/:game/funnels",
		need: "read",
		summary: "List saved funnels.",
		handler: (c) => api.savedList(c, "funnel"),
	},
	{
		method: "PUT",
		path: "/games/:game/funnels/:funnel",
		body: {
			name: "Funnel name, up to 80 characters.",
			def: 'Definition: { "steps": [...], "window_hours": 1 to 720 } with 2 to 10 steps, each an event like { "type": "design", "name": "shop:open" } (a name ending in * is a prefix; status is optional).',
		},
		need: "analyse",
		summary:
			"Save a funnel. Its window runs from each player's first step-1 event in the period; a later repeat of step 1 doesn't restart it.",
		audit: "funnel.save",
		handler: (c) => api.savedPut(c, "funnel"),
	},
	{
		method: "DELETE",
		path: "/games/:game/funnels/:funnel",
		need: "analyse",
		summary: "Delete a saved funnel.",
		audit: "funnel.delete",
		handler: (c) => api.savedDelete(c, "funnel"),
	},
	{
		method: "GET",
		path: "/games/:game/segment-count",
		query: segmentQuery,
		need: "read",
		summary: "Count the players a segment matches among those who played in the last 30 days.",
		handler: (c) => api.segmentCount(c),
	},
	{
		method: "PUT",
		path: "/games/:game/config",
		body: {
			values: "Object of config key/value pairs, at most 32 KB.",
			note: "Optional publication note, truncated to 200 characters.",
			expected_version: "Optional current version number; refuses publication if it no longer matches.",
			rules:
				"Optional list of up to 20 rules ({ id, name, audience, rollout, values }) applied in order over the values, for an audience or a percentage of players. Left out, the current rules are kept.",
		},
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
		method: "POST",
		path: "/games/:game/experiments/:experiment/rollout",
		body: {
			variant: "The name of the variant to roll out.",
			percent:
				'Whole number 1 to 100. At 100 the variant\'s values join the base values; below, a rule "exp:<experiment id>" gives them to that percentage of players.',
			expected_version:
				"The config version you read. A different current version is refused (400, naming it) unless the rollout is already in the config, when only the stop is left to do.",
		},
		need: "tune",
		summary:
			"Roll an experiment's variant out to everyone or a percentage of players, then stop the experiment. Retrying after a failure publishes no second version.",
		audit: "experiment.rollout",
		handler: (c) => api.rolloutGameExperiment(c),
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
		query: {
			...metricQuery,
			grain:
				"day (the default) or hour: buckets of one UTC hour, for ranges of at most 14 days and the metrics the catalogue marks hourly (retention is not). Anything else answers 400 with the reason.",
			funnel: "For custom_funnel, which needs one: a saved funnel's id. An id this game has no funnel for answers 404.",
			start:
				'For event_retention, which needs it with back: the event players are counted from, as JSON of at most 1 KB, like {"type":"design","name":"tutorial_done"}. Types: session_start, progress, design, business, resource, ad, error; name is exact or a prefix ending in *.',
			back: 'For event_retention, which needs it with start: the event that counts as a return, in the same form, like {"type":"session_start"}. Day N means it happened exactly N days after the install\'s first start event in the period.',
			field:
				"The name of an event field, like score (up to 64 letters, digits or . _ : / -). field_value_dist needs it: events where the field is text or missing are left out. dim=field needs it too, and splits by the field's values (numbers and text alike). Ignored otherwise. Name the events with event.",
		},
		need: "read",
		summary: "Read a metric.",
		handler: (c) => api.metric(c),
	},
	{
		method: "GET",
		path: "/games/:game/live",
		query: {
			since: "Return events after this timestamp in milliseconds; defaults to 0.",
		},
		need: "read",
		summary: "Read live events.",
		handler: (c) => api.gameLive(c),
	},
	{
		method: "GET",
		path: "/games/:game/events",
		query: {
			from: "First day, YYYY-MM-DD (UTC, the day of the event's own time). Required.",
			to: `Last day, YYYY-MM-DD. Required; at most ${MAX_RANGE_DAYS} days after from. Send the same range with every page.`,
			types: `Only these event types, comma-separated: ${EVENT_TYPES.join(", ")}. Left out, every type.`,
			after: "The previous page's next, as it came (an opaque cursor); 0 or left out for the first page.",
			limit: `How many of the game's events one page reads, 1 to ${MAX_PAGE}; defaults to ${PAGE}. A page holds the ones in the range and types, so it can hold fewer, even none, while next is set.`,
		},
		need: "analyse",
		summary:
			"Read a game's raw events, a page at a time in the order they arrived: { events, next }. Ask again with after=next until next is null. Paging ends at the range's last event when it began: events written later for those days come in a later download.",
		handler: (c) => api.rawEvents(c),
	},
	{
		method: "GET",
		path: "/games/:game/installs",
		query: {
			after: "The previous page's next (an install id); left out for the first page.",
			limit: `Installs per page, 1 to ${MAX_PAGE}; defaults to ${PAGE}.`,
		},
		need: "analyse",
		summary:
			"Read a game's installs by install id, a page at a time: { installs, next }, each with its first day, platform, runtime, version, country and source. Ask again with after=next until next is null.",
		handler: (c) => api.rawInstalls(c),
	},
	{
		method: "GET",
		path: "/games/:game/errors",
		query: {
			...metricQuery,
			status: "Only groups with this status: open, resolved or ignored.",
			regressed: "1 for only the resolved groups that came back in a version they were not resolved in.",
			text: "Only errors whose message contains this text (up to 200 characters, case-insensitive).",
		},
		need: "read",
		summary:
			"List error groups (errors with one fingerprint, or one message when sent without) with counts, versions, platforms and status; regressed groups first.",
		handler: (c) => api.errorList(c),
	},
	{
		method: "GET",
		path: "/games/:game/errors/:fp",
		query: metricQuery,
		need: "read",
		summary:
			"Read one error group: its last 5 stacks, versions and status. The id is a 16-digit fingerprint, or n_ and 16 digits for errors sent without one.",
		handler: (c) => api.errorOne(c),
	},
	{
		method: "PATCH",
		path: "/games/:game/errors/:fp",
		body: {
			status:
				"open, resolved or ignored; reopen is open again. Resolving records when, and the versions the group has been seen in; an event after that from another version makes it regressed.",
			note: "Optional note, trimmed and cut to 500 characters; omitted keeps the current note, an empty one clears it.",
			again:
				"Boolean, only with status resolved: record the versions seen so far afresh, which clears a regression. Setting the status a group already has changes only its note.",
		},
		need: "analyse",
		summary: "Set an error group's status and note.",
		audit: "error.status",
		handler: (c) => api.errorChange(c),
	},
	{
		method: "GET",
		path: "/games/:game/maps/:file",
		need: "analyse",
		summary: "Read a source map, as it was sent.",
		handler: (c) => api.mapRead(c),
	},
	{
		method: "PUT",
		path: "/games/:game/maps/:file",
		need: "analyse",
		file: `The source map: JSON, at most ${MAX_MAP_BYTES / 1024 / 1024} MB.`,
		summary: `Keep a build's source map for ${MAP_DAYS} days, so the admin shows where minified errors were written. The address ends in the map's file name, which is the script's with .map after it, such as index-Ks-ZzjNn.js.map. Sending it again replaces it and starts the ${MAP_DAYS} days afresh.`,
		audit: "error.map",
		handler: (c) => api.mapSave(c),
	},
	{
		method: "GET",
		path: "/games/:game/health",
		need: "read",
		summary: "Read integration health: batches by reason, the SDKs seen, the last events.",
		handler: (c) => api.gameHealth(c),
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
		body: {
			id: "Experiment id, up to 64 characters using letters, digits and _ . : / -.",
			name: "Experiment name, truncated to 80 characters; defaults to id.",
			status: "draft, running or stopped; defaults to draft.",
			goal: "Optional custom event name, or a prefix ending in *.",
			variants:
				"Array of 2 to 6 variants, each with a unique name, a weight above 0 and at most 1000, and a values object.",
			audience:
				"Optional { match: all|any, conditions } (1 to 10) of who is in the test; null or left out is everyone. Changes only while the experiment is a draft.",
			traffic:
				"Optional whole number 1 to 100, the percentage of the audience in the test; defaults to 100. Changes only while the experiment is a draft.",
			plan: "Optional { primary, mde, auto } the test is judged by: primary is goal, d1, d7, payers, revenue_per_install or stages_per_install (goal needs a goal); mde the smallest relative change worth finding, above 0 and at most 1; auto off, stop or rollout. Left out keeps the saved plan; with none (null), the test is judged on its goal, else day 1 retention, at 10%. primary and mde change only while the experiment is a draft, auto at any time.",
		},
		need: "tune",
		summary: "Save an experiment.",
		audit: "experiment.save",
		handler: (c) => api.saveGameExperiment(c),
	},
];

function match(pattern: string, path: string): Record<string, string> | null {
	let parts = path.split("/");
	const template = pattern.split("/");
	const params: Record<string, string> = {};
	for (let i = 0; i < template.length; i++) {
		const segment = template[i];
		if (!segment.startsWith(":")) {
			if (segment !== parts[i]) return null;
			continue;
		}
		const key = segment.slice(1);
		// Experiment, segment and funnel ids allow slashes (they are NAMEs); metric suffixes also reach the metric engine
		// unchanged. Such an id takes every part up to the fixed ones the pattern ends with (an experiment's /rollout).
		const spans = key === "experiment" || key === "metric" || key === "segment" || key === "funnel";
		const end = parts.length - (template.length - 1 - i);
		if (spans && end > i) parts = [...parts.slice(0, i), parts.slice(i, end).join("/"), ...parts.slice(end)];
		const value = parts[i];
		if (!value) return null;
		if (key === "game" && !/^[A-Za-z0-9_-]{1,64}$/.test(value)) return null;
		if (
			(key === "dashboard" ||
				key === "share" ||
				key === "template" ||
				key === "channel" ||
				key === "alert" ||
				key === "report") &&
			!/^[A-Za-z0-9_-]{1,40}$/.test(value)
		)
			return null;
		if (key === "experiment" && !/^[A-Za-z0-9_.:/-]{1,64}$/.test(value)) return null;
		if ((key === "segment" || key === "funnel") && !NAME.test(value)) return null;
		// An error group's id is a fingerprint (or n_ and a hash): anything else is not a route.
		if (key === "fp" && !ERROR_ID.test(value)) return null;
		params[key] = value;
	}
	return parts.length === template.length ? params : null;
}

function mayRunJobs(p: Principal) {
	if (!canManageDeployment(p)) throw new HttpError(403, "Only members with access to every game can run jobs.");
}

// The job a POST /jobs/run names, if any: the body is empty, or { job } and nothing else.
async function jobAsked(req: Request): Promise<string | undefined> {
	const text = await req.text();
	if (!text.trim()) return undefined;
	const names = JOBS.map((j) => j.name);
	const usage = `job is one of ${names.join(", ")}, or leave it out to run the jobs that are due.`;
	let sent: unknown;
	try {
		sent = JSON.parse(text);
	} catch {
		throw new HttpError(400, usage);
	}
	if (!sent || typeof sent !== "object" || Array.isArray(sent)) throw new HttpError(400, usage);
	const { job, ...rest } = sent as Record<string, unknown>;
	if (Object.keys(rest).length || (job !== undefined && (typeof job !== "string" || !names.includes(job))))
		throw new HttpError(400, usage);
	return job;
}

// manage_team routes an API token may call though they change something: running the jobs manages no one, and an
// external scheduler (doc/celld.md) calls it with a token rather than the admin password.
const TOKEN_MAY_CALL = new Set(["POST /jobs/run"]);

// False when the principal may not change members or tokens: only members and the admin token do.
export function managesTeamWhileSignedIn(p: Principal, need: Action | "public", method: string): boolean {
	return need !== "manage_team" || method === "GET" || p.kind === "user" || p.kind === "admin_token";
}

const SHARE_CREATE = "POST /games/:game/shares";

// False when the principal may not make a share link: only members and the admin token do (R3-22). A link lives
// while its maker could still make it (see authenticateShare), so one made by a token or a link would outlive it.
function sharesWhileSignedIn(p: Principal, route: Route): boolean {
	return `${route.method} ${route.path}` !== SHARE_CREATE || p.kind === "user" || p.kind === "admin_token";
}

// Routes whose handler refuses API tokens itself: an alert or a report is kept for the member who set it up
// (makerId in src/reports.ts), a token is made for a member (createToken in src/team.ts), and a password is a member's
// own (changePassword there).
const SIGNED_IN_HANDLERS = new Set([
	"POST /me/password",
	"POST /tokens",
	"POST /games/:game/alerts",
	"PUT /games/:game/alerts/:alert",
	"POST /games/:game/reports",
	"PUT /games/:game/reports/:report",
	"POST /reports",
	"PUT /reports/:report",
]);

/** Whether only a signed-in member or the admin token may call this route, so an API token is refused whatever its
 *  role: the guards in dispatch() and the handlers above. The API reference says so, and the permission test holds
 *  the routes to it. */
export function refusesTokens(route: Pick<Route, "method" | "path" | "need">): boolean {
	const name = `${route.method} ${route.path}`;
	return (
		(route.need === "manage_team" && route.method !== "GET" && !TOKEN_MAY_CALL.has(name)) ||
		name === SHARE_CREATE ||
		SIGNED_IN_HANDLERS.has(name)
	);
}

// What belongs to the whole deployment: the jobs (mayRunJobs), settings, channels and the status page (mayManage in
// src/settings.ts), and portfolio reports (scopeOf in src/reports.ts).
const DEPLOYMENT = /^\/(jobs|settings|channels|status|reports)(\/|$)/;

/** Whether the route needs canManageDeployment: an owner, or an admin with access to every game. */
export const needsEveryGame = (route: Pick<Route, "path">): boolean => DEPLOYMENT.test(route.path);

// What a share link may read: its game's name, its own dashboard, and (see shareAsked) what that dashboard's charts ask.
const SHARE_READS = new Set(["GET /me", "GET /games/:game", "GET /games/:game/dashboards"]);
const SHARE_METRIC = "GET /games/:game/metrics/:metric";
// The metric route's parameters a shared chart's viewer may change: the period and the filter bar.
const SHARE_FREE = new Set(["from", "to", "platform", "runtime", "version", "country", "source"]);

// False when a share link may not use this route with these parameters. The one allowlist for share principals:
// everything else (segments, funnels, errors, the audit log, members, tokens, config, experiments, any write) is
// refused here, before the route's own check. Other principals pass.
function shareMayUse(route: Route, params: Record<string, string>, url: URL, p: Principal): boolean {
	if (p.kind !== "share") return true;
	const name = `${route.method} ${route.path}`;
	if (SHARE_READS.has(name)) return true;
	return name === SHARE_METRIC && shareAsked(params.metric, url.searchParams, p);
}

// A metric request is a share link's when it asks exactly what one chart of its dashboard asks (R3-21): the same
// metric, breakdown, field, segment, funnel, start and back events, grain and event name. Only the period and the
// filter bar are free, each parameter comes once, and an inline segment (seg=) is never taken: a link must not
// become a way to ask the game anything.
function shareAsked(metric: string, q: URLSearchParams, p: Principal): boolean {
	const keys = [...q.keys()];
	const known = (k: string) => SHARE_FREE.has(k) || (k !== "metric" && (SHARE_ASKS as readonly string[]).includes(k));
	if (new Set(keys).size !== keys.length || !keys.every(known)) return false;
	const sent = (k: (typeof SHARE_ASKS)[number]) => {
		const v = k === "metric" ? metric : q.get(k) || null;
		// The metric route reads no grain as day.
		return k === "grain" && v === "day" ? null : v;
	};
	return !!p.metrics?.includes(metric) && !!p.asks?.some((a) => SHARE_ASKS.every((k) => a[k] === sent(k)));
}

// Audited actions whose reply names what they made: a game for the first two, a member, token, share link, channel,
// alert or report for the rest.
const CREATIONS = new Set([
	"game.create",
	"demo.load",
	"member.invite",
	"token.create",
	"share.create",
	"channel.create",
	"alert.create",
	"report.create",
	"status.note_create",
]);

export async function dispatch(req: Request, env: Env, url: URL): Promise<Response> {
	const path = url.pathname.slice(4).replace(/\/$/, "");
	const route = ROUTES.find((r) => r.method === req.method && match(r.path, path) !== null);
	// Writes reject a foreign Origin, and any the browser says came from another site, signing in and out included: no
	// other page may sign someone out, or into an account that isn't theirs. The SameSite=Strict session cookie covers
	// requests with neither; Cloudflare Access's own cookie may not be as strict.
	const origin = req.headers.get("origin");
	const site = req.headers.get("sec-fetch-site");
	if (
		req.method !== "GET" &&
		((origin && URL.parse(origin)?.host !== url.host) || site === "cross-site" || site === "same-site")
	)
		throw new HttpError(403, "Cross-origin request refused.");
	if (route?.need === "public") {
		return route.handler({ req, env, url, params: match(route.path, path)! });
	}
	// A request carrying a share link is that link's, whatever else it carries (a member's cookie included). Anyone
	// with the link sends these, so they are limited per address before the token is looked up. The address is only the
	// limiter's short-lived counter key: it is never stored.
	const shared = req.headers.get(SHARE_HEADER);
	if (shared !== null && !(await allowed(env.SHARE_LIMITER, clientAddress(req, !!env.SHARE_LIMITER), SHARE_REQUESTS)))
		throw new HttpError(429, "Too many requests for shared dashboards from this address. Wait a minute and try again.");
	const p = shared === null ? await authenticate(req, env) : await authenticateShare(env, shared);
	if (!p && shared !== null)
		throw new HttpError(404, "This share link was revoked or has expired, or its dashboard was deleted.");
	if (!p) throw new HttpError(401, "Sign in, or send an API token as Authorization: Bearer <token>.");
	if (!route) throw new HttpError(404, "Not found.");
	const params = match(route.path, path)!;
	let game: Project | null = null;
	if (params.game) {
		if (!seesGame(p, params.game)) throw new HttpError(404, "No such game.");
		game = await getProject(env.DB, params.game);
		if (!game) throw new HttpError(404, "No such game.");
	}
	// Only a signed-in member or the admin token manages members: links and accounts would outlive a token or share.
	if (!TOKEN_MAY_CALL.has(`${route.method} ${route.path}`) && !managesTeamWhileSignedIn(p, route.need, req.method))
		throw new HttpError(403, "Manage members while signed in.");
	if (!sharesWhileSignedIn(p, route)) throw new HttpError(403, "Create share links while signed in.");
	if (!shareMayUse(route, params, url, p))
		throw new HttpError(403, "A share link shows its own dashboard's charts only, as they are drawn there.");
	if (!can(p, route.need, params.game)) throw new HttpError(403, "Your role can't do that.");
	// Clone before the handler consumes the body; DELETE and reset requests may have no body.
	const requestCopy = route.audit && !route.file ? req.clone() : null;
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
		let game = params.game ?? null;
		// Besides the game and the install, an audited route's address holds at most one id: what was changed.
		let target = Object.entries(params).find(([name]) => name !== "game" && name !== "install")?.[1] ?? null;
		// An install id is a person's, as far as the audit log goes: it keeps the hash, which still matches a request
		// someone can show again, but names no one.
		if (params.install !== undefined) target = await digest(params.install);
		// A creation has no id in its address: read it from the reply. The token or link itself is never stored.
		if (CREATIONS.has(route.audit)) {
			const made: { id?: unknown } = await response
				.clone()
				.json<{ id?: unknown }>()
				.catch(() => ({}));
			if (typeof made.id === "number") target = String(made.id);
			if (typeof made.id === "string") {
				if (route.audit !== "game.create" && route.audit !== "demo.load") target = made.id;
				else game = made.id;
			}
		}
		await audit(env.DB, p, route.audit, game, target, detail);
	}
	return response;
}
