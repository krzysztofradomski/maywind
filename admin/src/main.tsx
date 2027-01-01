// The admin app: sign-in gate, sidebar, routing and the command palette.
import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import "./styles.css";
import { METRICS } from "../../src/catalogue.ts";
import { AgentDrawer } from "./agent.tsx";
import { AlertsPage } from "./alerts.tsx";
import { DataPage } from "./data.tsx";
import { ErrorsPage } from "./errors.tsx";
import { ExplorePage } from "./explore.tsx";
import { FunnelsPage } from "./funnels.tsx";
import {
	type App,
	AppCtx,
	api,
	type Boards,
	can,
	canManageDeployment,
	EVERYONE,
	type Filters,
	focusNow,
	type Game,
	type GameListItem,
	type Me,
	principal,
	readAsShareLink,
	type SavedSegment,
	showDemoData,
	useApi,
} from "./lib.ts";
import { ConfigPage, ExperimentsPage, GamesPage, Login, SetupPage } from "./manage.tsx";
import { ArrangePage, DashboardPage, LivePage, newDashboard, Overview, SharedView } from "./pages.tsx";
import { PlayersPage } from "./players.tsx";
import { arranged, PRESETS } from "./presets.ts";
import { ReportsPage } from "./reports.tsx";
import { SegmentsPage } from "./segments.tsx";
import { DatabaseNotice, SettingsPage } from "./settings.tsx";
import { AuditPage, InvitePage, PasswordPage, TeamPage, TokensPage } from "./team.tsx";
import { Icon } from "./widgets.tsx";

const Mark = () => (
	<svg viewBox="0 0 64 64" aria-hidden="true">
		<rect width="64" height="64" rx="16" fill="var(--ink)" />
		<path
			d="M10 24h30a7 7 0 1 0-7-7M10 34h40a7 7 0 1 1-7 7M10 44h20"
			fill="none"
			stroke="var(--sun)"
			stroke-width="5"
			stroke-linecap="round"
		/>
	</svg>
);

function useHash() {
	const [hash, setHash] = useState(location.hash || "#/");
	useEffect(() => {
		const on = () => setHash(location.hash || "#/");
		addEventListener("hashchange", on);
		// The hash may have changed between the first render and this effect, before anyone was listening.
		on();
		return () => removeEventListener("hashchange", on);
	}, []);
	return hash;
}

type Command = { label: string; hint: string; run: () => void };

function Palette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
	const [q, setQ] = useState("");
	const [at, setAt] = useState(0);
	const found = useMemo(() => {
		const words = q.toLowerCase().split(/\s+/).filter(Boolean);
		return commands.filter((c) => words.every((w) => `${c.label} ${c.hint}`.toLowerCase().includes(w))).slice(0, 40);
	}, [q, commands]);
	useEffect(() => setAt(0), [q]);
	const run = (c?: Command) => {
		if (c) {
			onClose();
			c.run();
		}
	};
	// The input keeps the focus the whole time: arrows move the selection, Enter runs it, Escape closes.
	// The clicks below are the mouse's way to do the same, so they need no key handlers of their own.
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: clicking outside closes; Escape does it from the keyboard
		// biome-ignore lint/a11y/useKeyWithClickEvents: as above
		<div class="scrim" onClick={onClose}>
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: only stops a click inside from closing the palette */}
			<div class="palette" role="dialog" aria-label="Go to anything" onClick={(e) => e.stopPropagation()}>
				<input
					placeholder="Go to a dashboard, a game, a metric…"
					value={q}
					ref={focusNow}
					onInput={(e) => setQ(e.currentTarget.value)}
					onKeyDown={(e) => {
						if (e.key === "ArrowDown") {
							e.preventDefault();
							setAt((a) => Math.min(found.length - 1, a + 1));
						}
						if (e.key === "ArrowUp") {
							e.preventDefault();
							setAt((a) => Math.max(0, a - 1));
						}
						if (e.key === "Enter") run(found[at]);
						if (e.key === "Escape") onClose();
					}}
				/>
				{/* biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: a list of options is what this is */}
				<ul role="listbox">
					{found.map((c, i) => (
						// biome-ignore lint/a11y/useFocusableInteractive: focus stays in the input above
						// biome-ignore lint/a11y/useKeyWithClickEvents: Enter in the input runs the selected option
						<li
							key={`${c.hint}-${c.label}`}
							// biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: an option in that list
							role="option"
							aria-selected={i === at}
							onMouseEnter={() => setAt(i)}
							onClick={() => run(c)}
						>
							{c.label}
							<small>{c.hint}</small>
						</li>
					))}
					{!found.length && <li class="muted">Nothing matches.</li>}
				</ul>
			</div>
		</div>
	);
}

function Shell({ viewer, me: account }: { viewer: boolean; me: Me | null }) {
	const hash = useHash();
	// The part after "?" is the page's own (Explore keeps its question there), not part of the page's name.
	const [, gameId, page = "overview", sub] = hash.match(/^#\/g\/([^/?]+)(?:\/([^/?]+))?(?:\/([^/?]+))?/) ?? [];
	const games = useApi<{ games: GameListItem[] }>("/games");
	const gameApi = useApi<Game>(gameId ? `/games/${gameId}` : null);
	const dash = useApi<Boards>(gameId ? `/games/${gameId}/dashboards` : null);
	const segs = useApi<{ segments: SavedSegment[] }>(gameId ? `/games/${gameId}/segments` : null);
	const [filters, setF] = useState<Filters>(EVERYONE);
	const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? "light");
	const [palette, setPalette] = useState(false);
	const [picking, setPicking] = useState(false);
	// The agent's drawer. It stays mounted once opened, so an answer on its way isn't lost when it is closed.
	const [agent, setAgent] = useState({ open: false, opened: false, prefill: { text: "", n: 0 } });
	const p = account ? principal(account) : null;
	const team = !viewer && !!p && can(p, "manage_team");
	// Settings belong to the whole deployment: members with access to every game (the Worker checks the same).
	const deployment = !viewer && !!p && canManageDeployment(p);
	// The admin token has no password to change here, and behind Cloudflare Access nobody has.
	const ownPassword = !viewer && account?.kind === "user" && !account.access;
	const tokens = !viewer && !!p && p.kind !== "share";
	const tune = !viewer && !!p && can(p, "tune", gameId);
	const analyse = !viewer && !!p && can(p, "analyse", gameId);
	// The agent is for members looking at a game: not on the public demo, not through a share link.
	const askable = !viewer && !!p && p.kind !== "share" && !!gameId;
	const aiOn = askable && !!account?.features.ai;
	// Without the query: a page keeps its own state there (Explore), and changing it must not remount the page.
	const globalPage = hash.slice(2).split("?")[0];
	const game = gameApi.data && gameApi.data.id === gameId ? gameApi.data : null;
	const go = (h: string) => {
		location.hash = h;
	};

	useEffect(() => {
		const on = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
				e.preventDefault();
				setPalette((p) => !p);
			}
		};
		addEventListener("keydown", on);
		return () => removeEventListener("keydown", on);
	}, []);
	const toggleAgent = () => setAgent((a) => ({ ...a, open: !a.open, opened: true }));
	useEffect(() => {
		if (!askable) return;
		const on = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
				e.preventDefault();
				toggleAgent();
			}
		};
		addEventListener("keydown", on);
		return () => removeEventListener("keydown", on);
	}, [askable]);
	// Filters belong to a game: a version or country from one game means nothing in another.
	useEffect(() => {
		setF((f) => ({
			...f,
			platform: "",
			runtime: "",
			version: "",
			country: "",
			source: "",
			segment: "",
			segments: null,
		}));
		setPicking(false);
	}, [gameId]);
	useEffect(() => {
		document.title = game ? `${game.name} · Maywind` : "Maywind";
	}, [game?.name]);
	// A visitor has one place to be: the demo game. This runs on every hash change, not only when the game
	// changes: two quick changes can arrive as one, and the game may be the same before and after.
	const demoId = account?.demo_id ?? "demo";
	useEffect(() => {
		if (viewer && gameId !== demoId) go(`#/g/${demoId}/overview`);
	}, [viewer, hash, gameId, demoId]);

	const toggleTheme = () => {
		const next = theme === "dark" ? "light" : "dark";
		document.documentElement.dataset.theme = next;
		localStorage.setItem("mw_theme", next);
		setTheme(next);
	};
	const app: App = {
		me: account,
		games: games.data?.games ?? [],
		reloadGames: games.reload,
		game,
		reloadGame: gameApi.reload,
		filters,
		setFilters: (f) => setF((old) => ({ ...old, ...f })),
		dashboards: dash.data?.dashboards ?? [],
		reloadDashboards: dash.reload,
		segments: segs.data?.segments ?? [],
		reloadSegments: segs.reload,
		segmentsLoaded: !!segs.data,
		demoId,
		viewer,
		go,
		theme,
		toggleTheme,
		// Opens the agent with a question to edit and send. Only where the agent can answer.
		ask: aiOn
			? (question) => setAgent((a) => ({ open: true, opened: true, prefill: { text: question, n: a.prefill.n + 1 } }))
			: undefined,
	};
	const g = (p: string) => `#/g/${gameId}/${p}`;
	const boards = arranged(app.dashboards, dash.data ?? {});
	// Nothing until the game's arrangement is known, so a hidden dashboard doesn't flash by.
	const listed = dash.data || dash.error ? boards.filter((d) => !d.hidden) : [];
	const addDashboard = async () => {
		const id = await newDashboard(gameId, app.dashboards.length);
		dash.reload();
		go(g(`d/${id}`));
	};
	const signOut = async () => {
		const out = await api<{ logout?: string }>("/logout", { method: "POST" });
		keepHistoryFor(null);
		// With Cloudflare Access, Access ends its own session there.
		if (out.logout) location.assign(out.logout);
		else location.reload();
	};

	const commands: Command[] = useMemo(
		() => [
			...(gameId
				? [
						{ label: "Overview", hint: "Page", run: () => go(g("overview")) },
						{ label: "Live", hint: "Page", run: () => go(g("live")) },
						...boards.map((d) => ({
							label: d.name,
							hint: d.own ? "Your dashboard" : "Dashboard",
							run: () => go(g(`d/${d.id}`)),
						})),
						{ label: "Explore", hint: "Page", run: () => go(g("explore")) },
						{ label: "Segments", hint: "Page", run: () => go(g("segments")) },
						{ label: "Funnels", hint: "Page", run: () => go(g("funnels")) },
						{ label: "Errors", hint: "Page", run: () => go(g("errors")) },
						...(analyse || viewer ? [{ label: "Players", hint: "Page", run: () => go(g("players")) }] : []),
						...(analyse
							? [
									{ label: "Alerts", hint: "Page", run: () => go(g("alerts")) },
									{ label: "Reports", hint: "Page", run: () => go(g("reports")) },
									{ label: "Data", hint: "Page", run: () => go(g("data")) },
								]
							: []),
						...(!tune
							? []
							: [
									{ label: "Remote config", hint: "Tune", run: () => go(g("config")) },
									{ label: "A/B tests", hint: "Tune", run: () => go(g("tests")) },
								]),
						...(viewer ? [] : [{ label: "Set up the SDK", hint: "Game", run: () => go(g("setup")) }]),
						...(analyse
							? [
									{ label: "New dashboard", hint: "Action", run: addDashboard },
									{ label: "Arrange dashboards", hint: "Page", run: () => go(g("dashboards")) },
								]
							: []),
						...METRICS.map((m) => ({
							label: m.title,
							hint: `Metric in ${m.group}`,
							run: () =>
								go(
									g(
										m.needs === "funnel"
											? "funnels"
											: `d/${PRESETS.find((p) => p.layout.some((w) => w.metric === m.id))?.id ?? "engagement"}`,
									),
								),
						})),
					]
				: []),
			...(viewer
				? []
				: [
						...app.games.map((x) => ({ label: x.name, hint: "Game", run: () => go(`#/g/${x.id}/overview`) })),
						{ label: "All games", hint: "Page", run: () => go("#/") },
					]),
			...(team
				? [
						{ label: "Team", hint: "Page", run: () => go("#/team") },
						{ label: "Audit", hint: "Page", run: () => go("#/audit") },
						...(deployment
							? [
									{ label: "Settings", hint: "Page", run: () => go("#/settings") },
									{ label: "Portfolio reports", hint: "Page", run: () => go("#/reports") },
								]
							: []),
					]
				: []),
			...(askable ? [{ label: "Ask the agent", hint: "Action", run: toggleAgent }] : []),
			...(tokens ? [{ label: "Tokens", hint: "Page", run: () => go("#/tokens") }] : []),
			{ label: theme === "dark" ? "Switch to light theme" : "Switch to dark theme", hint: "Action", run: toggleTheme },
			...(ownPassword ? [{ label: "Password", hint: "Page", run: () => go("#/password") }] : []),
			...(viewer ? [] : [{ label: "Sign out", hint: "Action", run: signOut }]),
		],
		[gameId, app.games, dash.data, theme, viewer, team, deployment, tokens, tune, analyse, askable],
	);

	const Nav = ({
		to,
		icon,
		children,
		match,
	}: {
		to: string;
		icon: string;
		children: preact.ComponentChildren;
		match?: boolean;
	}) => (
		<a class="nav" href={g(to)} aria-current={(match ?? page === to) ? "page" : undefined}>
			<Icon name={icon} />
			{children}
		</a>
	);
	const body =
		viewer && gameId !== demoId ? null : globalPage === "team" && team ? (
			<TeamPage />
		) : globalPage === "tokens" && tokens ? (
			<TokensPage />
		) : globalPage === "audit" && team ? (
			<AuditPage />
		) : globalPage === "password" && ownPassword ? (
			<PasswordPage />
		) : globalPage === "settings" && deployment ? (
			<SettingsPage bytes={account?.database_bytes ?? null} />
		) : globalPage === "reports" && deployment ? (
			<ReportsPage portfolio />
		) : !gameId && ["team", "tokens", "audit", "password", "settings", "reports"].includes(globalPage) ? (
			<div class="panel">
				<h2>Page not found</h2>
			</div>
		) : !gameId ? (
			<GamesPage />
		) : gameApi.error && !game ? (
			<div class="panel">
				<h2>No such game</h2>
				<p>
					{gameApi.error} <a href="#/">See all games</a>.
				</p>
			</div>
		) : !game ? null : page === "overview" ? (
			<Overview />
		) : page === "live" ? (
			<LivePage />
		) : page === "explore" ? (
			<ExplorePage />
		) : page === "d" && sub ? (
			<DashboardPage id={sub} />
		) : page === "dashboards" && analyse ? (
			<ArrangePage boards={boards} />
		) : page === "segments" ? (
			<SegmentsPage />
		) : page === "funnels" ? (
			<FunnelsPage />
		) : page === "errors" ? (
			<ErrorsPage />
		) : page === "players" && (analyse || viewer) ? (
			<PlayersPage id={sub} />
		) : page === "alerts" && analyse ? (
			<AlertsPage />
		) : page === "reports" && analyse ? (
			<ReportsPage />
		) : page === "data" && analyse ? (
			<DataPage />
		) : page === "config" && tune ? (
			<ConfigPage />
		) : page === "tests" && tune ? (
			<ExperimentsPage />
		) : page === "setup" && !viewer ? (
			<SetupPage />
		) : (
			<div class="panel">
				<h2>Page not found</h2>
				<p>
					<a href={g("overview")}>Back to the overview</a>
				</p>
			</div>
		);

	return (
		<AppCtx.Provider value={app}>
			<div class="shell">
				<nav class="side" aria-label="Main">
					<a class="brand" href="#/">
						<Mark />
						Maywind
					</a>
					{gameId ? (
						<>
							{viewer ? (
								<div class="navgroup">
									<b>{game?.name ?? "…"}</b>
								</div>
							) : (
								<div style={{ position: "relative" }}>
									<button type="button" class="gamepick" aria-expanded={picking} onClick={() => setPicking(!picking)}>
										<b>{game?.name ?? "…"}</b>
										<Icon name="right" class="icon" />
									</button>
									{picking && (
										<div class="menu">
											{app.games.map((x) => (
												<a
													key={x.id}
													class="nav"
													href={`#/g/${x.id}/overview`}
													aria-current={x.id === gameId ? "page" : undefined}
												>
													{x.name}
												</a>
											))}
											<a class="nav" href="#/">
												<Icon name="grid" />
												All games
											</a>
										</div>
									)}
								</div>
							)}
							<div class="navs">
								<Nav to="overview" icon="home">
									Overview
								</Nav>
								<Nav to="live" icon="wind">
									Live
								</Nav>
								<Nav to="explore" icon="search">
									Explore
								</Nav>
								<div class="navgroup">Dashboards</div>
								{listed.map((d) => (
									<Nav key={d.id} to={`d/${d.id}`} icon={d.own ? "grid" : "chart"} match={page === "d" && sub === d.id}>
										{d.name}
									</Nav>
								))}
								{analyse && (
									<button type="button" class="nav" onClick={addDashboard}>
										<Icon name="plus" />
										New dashboard
									</button>
								)}
								{analyse && (
									<Nav to="dashboards" icon="sliders">
										Arrange
									</Nav>
								)}
								<Nav to="segments" icon="people">
									Segments
								</Nav>
								<Nav to="funnels" icon="funnel">
									Funnels
								</Nav>
								<Nav to="errors" icon="alert">
									Errors
								</Nav>
								{(analyse || viewer) && (
									<Nav to="players" icon="person">
										Players
									</Nav>
								)}
								{analyse && (
									<>
										<Nav to="alerts" icon="bell">
											Alerts
										</Nav>
										<Nav to="reports" icon="mail">
											Reports
										</Nav>
									</>
								)}
								{!viewer && (
									<>
										{tune && (
											<>
												<div class="navgroup">Tune</div>
												<Nav to="config" icon="sliders">
													Remote config
												</Nav>
												<Nav to="tests" icon="flask">
													A/B tests
												</Nav>
											</>
										)}
										<div class="navgroup">Game</div>
										{analyse && (
											<Nav to="data" icon="download">
												Data
											</Nav>
										)}
										<Nav to="setup" icon="gear">
											Setup
										</Nav>
									</>
								)}
							</div>
						</>
					) : (
						<a class="nav" href="#/" aria-current="page">
							<Icon name="grid" />
							All games
						</a>
					)}
					{team && (
						<a class="nav" href="#/team" aria-current={globalPage === "team" ? "page" : undefined}>
							<Icon name="sliders" />
							Team
						</a>
					)}
					{tokens && (
						<a class="nav" href="#/tokens" aria-current={globalPage === "tokens" ? "page" : undefined}>
							<Icon name="bolt" />
							Tokens
						</a>
					)}
					{team && (
						<a class="nav" href="#/audit" aria-current={globalPage === "audit" ? "page" : undefined}>
							<Icon name="table" />
							Audit
						</a>
					)}
					{deployment && (
						<a class="nav" href="#/settings" aria-current={globalPage === "settings" ? "page" : undefined}>
							<Icon name="gear" />
							Settings
						</a>
					)}
					<div class="spacer" />
					{askable && (
						<button type="button" class="nav" title="Ask the agent" onClick={toggleAgent}>
							<Icon name="chat" />
							Ask the agent
							<span class="count">
								<span class="kbd">⌘J</span>
							</span>
						</button>
					)}
					<button type="button" class="nav" onClick={() => setPalette(true)}>
						<Icon name="search" />
						Go to…
						<span class="count">
							<span class="kbd">⌘K</span>
						</span>
					</button>
					<button type="button" class="nav" onClick={toggleTheme}>
						<Icon name={theme === "dark" ? "sun" : "moon"} />
						{theme === "dark" ? "Light theme" : "Dark theme"}
					</button>
					{!viewer && (
						<div class="account">
							<div class="navgroup">
								<b>{account?.name}</b>
								<span>{account?.role}</span>
							</div>
							{ownPassword && (
								<a class="nav" href="#/password" aria-current={globalPage === "password" ? "page" : undefined}>
									<Icon name="gear" />
									Password
								</a>
							)}
							<button type="button" class="nav" onClick={signOut}>
								<Icon name="out" />
								Sign out
							</button>
						</div>
					)}
				</nav>
				<main class="main" key={`${globalPage}/${gameId}/${page}/${sub}`}>
					{viewer && <p class="note">This is a public demo with made-up data. Nothing here can be changed.</p>}
					{deployment && globalPage !== "settings" && <DatabaseNotice bytes={account?.database_bytes ?? null} />}
					{body}
				</main>
			</div>
			{askable && gameId && agent.opened && (
				<AgentDrawer
					key={gameId}
					game={gameId}
					enabled={aiOn}
					open={agent.open}
					prefill={agent.prefill}
					onClose={() => setAgent((a) => ({ ...a, open: false }))}
				/>
			)}
			{palette && <Palette commands={commands} onClose={() => setPalette(false)} />}
		</AppCtx.Provider>
	);
}

// The agent's history per game (agent.tsx) can quote the game's numbers, so this tab keeps it only while the same member
// is signed in. A session can end without Sign out here, and the member can change in another tab before a reload.
function keepHistoryFor(member: string | null) {
	try {
		if (member && sessionStorage.getItem("mw_member") === member) return;
		sessionStorage.clear();
		if (member) sessionStorage.setItem("mw_member", member);
	} catch {
		// Storage blocked: no history was kept.
	}
}

function Root() {
	const hash = useHash();
	const invite = hash.match(/^#\/invite\/([^/]+)$/)?.[1];
	// "viewing" is a visitor on the public demo's address: no sign-in, the demo game only.
	const [state, setState] = useState<"checking" | "in" | "viewing" | "out">("checking");
	const [me, setMe] = useState<Me | null>(null);
	// A used invite stays on screen until the sign-in check has answered, so sign-in never flashes in between.
	const [finishing, setFinishing] = useState("");
	const check = () =>
		api<Me & { viewer?: boolean }>("/me").then(
			(found) => {
				keepHistoryFor(`${found.kind}:${found.id ?? ""}`);
				if (found.viewer) showDemoData();
				setMe(found);
				setState(found.viewer ? "viewing" : "in");
			},
			() => setState("out"),
		);
	const accepted = async (token: string) => {
		setFinishing(token);
		// Replace, so the used invite address leaves the history.
		location.replace("#/");
		await check();
		setFinishing("");
	};
	useEffect(() => {
		void check();
		const out = () => {
			keepHistoryFor(null);
			setState("out");
		};
		addEventListener("mw-signed-out", out);
		return () => removeEventListener("mw-signed-out", out);
	}, []);
	// A share link opened from inside the app: start afresh as that link (see Shared).
	useEffect(() => {
		if (SHARE_ADDRESS.test(hash)) location.reload();
	}, [hash]);
	const shown = invite ?? finishing;
	return state === "checking" ? null : shown && state !== "viewing" ? (
		<InvitePage key={shown} token={shown} onDone={() => accepted(shown)} />
	) : state === "out" ? (
		<Login onDone={check} />
	) : (
		<Shell viewer={state === "viewing"} me={me} />
	);
}

// A share link (#/s/<token>) opens its dashboard alone, before any sign-in check. The token stays in the hash, which
// browsers never send to a server, and goes out only in the x-maywind-share header.
const SHARE_ADDRESS = /^#\/s\/([^/?#]+)$/;
const shared = location.hash.match(SHARE_ADDRESS)?.[1];

function Shared() {
	const hash = useHash();
	// Leaving the link's address starts the app afresh, without the link's token.
	useEffect(() => {
		if (!SHARE_ADDRESS.test(hash)) location.reload();
	}, [hash]);
	return <SharedView />;
}

if (shared) readAsShareLink(shared);
render(shared ? <Shared /> : <Root />, document.getElementById("app")!);
