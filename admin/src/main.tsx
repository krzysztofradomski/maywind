// The admin app: sign-in gate, sidebar, routing and the command palette.
import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import "./styles.css";
import { METRICS } from "../../src/catalogue.ts";
import {
	type App,
	AppCtx,
	api,
	type Dashboard,
	type Filters,
	focusNow,
	type Game,
	type GameListItem,
	showDemoData,
	useApi,
} from "./lib.ts";
import { ConfigPage, ExperimentsPage, GamesPage, Login, SetupPage } from "./manage.tsx";
import { DashboardPage, LivePage, newDashboard, Overview } from "./pages.tsx";
import { PRESETS } from "./presets.ts";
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

function Shell({ viewer }: { viewer: boolean }) {
	const hash = useHash();
	const [, gameId, page = "overview", sub] = hash.match(/^#\/g\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?/) ?? [];
	const games = useApi<{ games: GameListItem[] }>("/games");
	const me = useApi<{ demo_id: string }>("/me");
	const gameApi = useApi<Game>(gameId ? `/games/${gameId}` : null);
	const dash = useApi<{ dashboards: Dashboard[] }>(gameId ? `/games/${gameId}/dashboards` : null);
	const [filters, setF] = useState<Filters>({
		days: 30,
		platform: "",
		runtime: "",
		version: "",
		country: "",
		compare: false,
	});
	const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? "light");
	const [palette, setPalette] = useState(false);
	const [picking, setPicking] = useState(false);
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
	// Filters belong to a game: a version or country from one game means nothing in another.
	useEffect(() => {
		setF((f) => ({ ...f, platform: "", runtime: "", version: "", country: "" }));
		setPicking(false);
	}, [gameId]);
	useEffect(() => {
		document.title = game ? `${game.name} · Maywind` : "Maywind";
	}, [game?.name]);
	// A visitor has one place to be: the demo game.
	const demoId = me.data?.demo_id ?? "demo";
	useEffect(() => {
		if (viewer && gameId !== demoId) go(`#/g/${demoId}/overview`);
	}, [viewer, gameId, demoId]);

	const toggleTheme = () => {
		const next = theme === "dark" ? "light" : "dark";
		document.documentElement.dataset.theme = next;
		localStorage.setItem("mw_theme", next);
		setTheme(next);
	};
	const app: App = {
		games: games.data?.games ?? [],
		reloadGames: games.reload,
		game,
		reloadGame: gameApi.reload,
		filters,
		setFilters: (f) => setF((old) => ({ ...old, ...f })),
		dashboards: dash.data?.dashboards ?? [],
		reloadDashboards: dash.reload,
		demoId,
		viewer,
		go,
		theme,
		toggleTheme,
	};
	const g = (p: string) => `#/g/${gameId}/${p}`;
	const addDashboard = async () => {
		const id = await newDashboard(gameId, app.dashboards.length);
		dash.reload();
		go(g(`d/${id}`));
	};
	const signOut = async () => {
		await api("/logout", { method: "POST" });
		location.reload();
	};

	const commands: Command[] = useMemo(
		() => [
			...(gameId
				? [
						{ label: "Overview", hint: "Page", run: () => go(g("overview")) },
						{ label: "Live", hint: "Page", run: () => go(g("live")) },
						...PRESETS.map((p) => ({ label: p.name, hint: "Dashboard", run: () => go(g(`d/${p.id}`)) })),
						...app.dashboards.map((d) => ({ label: d.name, hint: "Your dashboard", run: () => go(g(`d/${d.id}`)) })),
						...(viewer
							? []
							: [
									{ label: "Remote config", hint: "Tune", run: () => go(g("config")) },
									{ label: "A/B tests", hint: "Tune", run: () => go(g("tests")) },
									{ label: "Set up the SDK", hint: "Game", run: () => go(g("setup")) },
									{ label: "New dashboard", hint: "Action", run: addDashboard },
								]),
						...METRICS.map((m) => ({
							label: m.title,
							hint: `Metric in ${m.group}`,
							run: () => go(g(`d/${PRESETS.find((p) => p.layout.some((w) => w.metric === m.id))?.id ?? "engagement"}`)),
						})),
					]
				: []),
			...(viewer
				? []
				: [
						...app.games.map((x) => ({ label: x.name, hint: "Game", run: () => go(`#/g/${x.id}/overview`) })),
						{ label: "All games", hint: "Page", run: () => go("#/") },
					]),
			{ label: theme === "dark" ? "Switch to light theme" : "Switch to dark theme", hint: "Action", run: toggleTheme },
			...(viewer ? [] : [{ label: "Sign out", hint: "Action", run: signOut }]),
		],
		[gameId, app.games, app.dashboards, theme, viewer],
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
		viewer && gameId !== demoId ? null : !gameId ? (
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
		) : page === "d" && sub ? (
			<DashboardPage id={sub} />
		) : page === "config" && !viewer ? (
			<ConfigPage />
		) : page === "tests" && !viewer ? (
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
								<div class="navgroup">Dashboards</div>
								{PRESETS.map((p) => (
									<Nav key={p.id} to={`d/${p.id}`} icon="chart" match={page === "d" && sub === p.id}>
										{p.name}
									</Nav>
								))}
								{app.dashboards.map((d) => (
									<Nav key={d.id} to={`d/${d.id}`} icon="grid" match={page === "d" && sub === d.id}>
										{d.name}
									</Nav>
								))}
								{!viewer && (
									<>
										<button type="button" class="nav" onClick={addDashboard}>
											<Icon name="plus" />
											New dashboard
										</button>
										<div class="navgroup">Tune</div>
										<Nav to="config" icon="sliders">
											Remote config
										</Nav>
										<Nav to="tests" icon="flask">
											A/B tests
										</Nav>
										<div class="navgroup">Game</div>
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
					<div class="spacer" />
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
						<button type="button" class="nav" onClick={signOut}>
							<Icon name="out" />
							Sign out
						</button>
					)}
				</nav>
				<main class="main" key={`${gameId}/${page}/${sub}`}>
					{viewer && <p class="note">This is a public demo with made-up data. Nothing here can be changed.</p>}
					{body}
				</main>
			</div>
			{palette && <Palette commands={commands} onClose={() => setPalette(false)} />}
		</AppCtx.Provider>
	);
}

function Root() {
	// "viewing" is a visitor on the public demo's address: no sign-in, the demo game only.
	const [state, setState] = useState<"checking" | "in" | "viewing" | "out">("checking");
	const check = () =>
		api<{ viewer?: boolean }>("/me").then(
			(me) => {
				if (me.viewer) showDemoData();
				setState(me.viewer ? "viewing" : "in");
			},
			() => setState("out"),
		);
	useEffect(() => {
		void check();
		const out = () => setState("out");
		addEventListener("mw-signed-out", out);
		return () => removeEventListener("mw-signed-out", out);
	}, []);
	return state === "checking" ? null : state === "out" ? (
		<Login onDone={check} />
	) : (
		<Shell viewer={state === "viewing"} />
	);
}

render(<Root />, document.getElementById("app")!);
